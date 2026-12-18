import { join } from "node:path";
import { getAgentDir, ModelRuntime, type ExtensionAPI, type ProviderConfig, type ProviderModelConfig } from "@earendil-works/pi-coding-agent";

const provider = "radiance";
// Keep the existing API-key path dependency-free until login is requested.
const trustedBase = "https://ai.ramos.codes/v1";
const oauth: NonNullable<ProviderConfig["oauth"]> = {
  name: "Radiance (Authentik)",
  login: async callbacks => (await import("./oauth.js")).login(callbacks),
  refreshToken: async (credentials, signal) =>
    (await import("./oauth.js")).refreshToken(credentials, signal),
  getApiKey: credentials => credentials.access,
};

const explicitSelectionFlags = new Set([
  "--model", "--models", "--provider", "--continue", "-c", "--resume", "-r",
  "--session", "--session-id", "--fork",
]);
const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingLevel = (typeof thinkingLevels)[number];

type PiMetadata = Pick<ProviderModelConfig, "id" | "name" | "reasoning" | "input" | "maxTokens" | "thinkingLevelMap" | "compat"> & {
  preferred?: boolean;
  defaultThinkingLevel?: ThinkingLevel;
};

type ModelCard = {
  id: string;
  max_model_len: number;
  state?: string;
  metadata?: { pi?: Partial<PiMetadata> };
};

type CatalogModel = {
  model: ProviderModelConfig;
  resident: boolean;
  preferred: boolean;
  defaultThinkingLevel?: ThinkingLevel;
};

function catalogModel(card: ModelCard, baseUrl: string): CatalogModel | undefined {
  const pi = card?.metadata?.pi;
  if (!pi || typeof card.id !== "string" || pi.id !== card.id || !Number.isSafeInteger(card.max_model_len) || card.max_model_len < 1) {
    return;
  }
  const maxTokens = pi.maxTokens === undefined ? card.max_model_len : pi.maxTokens;
  if (typeof pi.name !== "string" || typeof pi.reasoning !== "boolean" || !Array.isArray(pi.input)
      || pi.input.length === 0 || !pi.input.every((kind) => kind === "text" || kind === "image")
      || typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens)
      || maxTokens < 1 || maxTokens > card.max_model_len) {
    return;
  }

  const thinkingLevelMap: NonNullable<ProviderModelConfig["thinkingLevelMap"]> = {};
  for (const level of thinkingLevels) {
    const effort = pi.thinkingLevelMap?.[level];
    if (effort === null || (typeof effort === "string" && effort.length > 0)) {
      thinkingLevelMap[level] = effort;
    }
  }

  return {
    model: {
      id: card.id,
      name: pi.name,
      baseUrl,
      reasoning: pi.reasoning,
      input: pi.input,
      contextWindow: card.max_model_len,
      maxTokens,
      thinkingLevelMap,
      compat: pi.compat,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    resident: card.state === "resident",
    preferred: pi.preferred === true,
    defaultThinkingLevel: pi.defaultThinkingLevel,
  };
}

async function fetchCatalog(baseUrl: string | undefined, key: string | undefined, signal?: AbortSignal): Promise<CatalogModel[]> {
  if (!baseUrl || !key) throw new Error("Missing Radiance connection settings");

  const url = baseUrl.replace(/\/+$/, "");
  const timeout = AbortSignal.timeout(3000);
  const response = await fetch(url + "/models", {
    headers: { authorization: "Bearer " + key },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (!response.ok) throw new Error("Radiance catalog request failed");
  const payload = await response.json() as { data?: ModelCard[] };
  if (!Array.isArray(payload.data)) throw new Error("Invalid Radiance catalog");

  return payload.data.flatMap((card) => {
    const entry = catalogModel(card, url);
    return entry ? [entry] : [];
  });
}

export default async function (pi: ExtensionAPI) {
  let catalog: CatalogModel[] = [];
  let baseUrl: string | undefined;
  let unavailable = false;
  let notifyUnavailable: (() => void) | undefined;
  const flags = new Set<string>();
  for (const arg of process.argv.slice(2)) {
    if (arg === "--") break;
    if (arg.startsWith("-")) flags.add(arg.split("=", 1)[0]);
  }
  const offline = flags.has("--offline") || /^(?:1|true|yes)$/i.test(process.env.PI_OFFLINE ?? "");

  // Pi resolves explicit model IDs before session_start and initially restores
  // catalogs without network access. Resolve credentials with Pi's own runtime,
  // then supply a list fetched during this launch.
  if (!offline) {
    try {
      const agentDir = getAgentDir();
      const runtime = await ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: join(agentDir, "models.json"),
        refreshOnCreate: false,
      });
      baseUrl = runtime.getProvider(provider)?.baseUrl;
      // The early catalog lookup also needs Pi's refresh hook for expired sessions.
      if (baseUrl === trustedBase) runtime.registerProvider(provider, { oauth });
      const auth = await runtime.getAuth(provider);
      catalog = await fetchCatalog(baseUrl, auth?.auth.apiKey);
    } catch {
      unavailable = true;
    }
  }

  pi.registerProvider(provider, {
    api: "openai-completions",
    oauth: baseUrl === trustedBase ? oauth : undefined,
    models: catalog.map(({ model }) => model),
    async refreshModels(context) {
      if (offline || !context.allowNetwork) return catalog.map(({ model }) => model);

      const { credential } = context;
      const key = credential?.type === "api_key" ? credential.key
        : credential?.type === "oauth" && baseUrl === trustedBase ? credential.access
        : undefined;
      let models: CatalogModel[];
      try {
        models = await fetchCatalog(baseUrl, key, context.signal);
      } catch {
        await context.publish({
          update: () => {
            catalog = [];
            if (!unavailable) notifyUnavailable?.();
            unavailable = true;
          },
        });
        return [];
      }

      await context.publish({
        update: () => {
          catalog = models;
          unavailable = false;
        },
      });
      return models.map(({ model }) => model);
    },
  });

  pi.on("session_start", async (event, ctx) => {
    if (offline) return;

    notifyUnavailable = () => ctx.ui.notify("Rigby unavailable. No Radiance models loaded.", "warning");
    if (unavailable) notifyUnavailable();

    if (event.reason !== "startup" && event.reason !== "new") return;
    if (ctx.model && ctx.model.provider !== provider) return;
    if (ctx.sessionManager.buildSessionContext().messages.length > 0) return;

    const explicitSelection = Array.from(flags).some((flag) => explicitSelectionFlags.has(flag));
    const current = catalog.find(({ model }) => model.id === ctx.model?.id);
    const choice = explicitSelection
      ? current
      : catalog.find(({ resident }) => resident) ?? catalog.find(({ preferred }) => preferred) ?? current;
    if (!choice) return;

    const selected = ctx.modelRegistry.find(provider, choice.model.id);
    if (!selected) return;
    const thinking = flags.has("--thinking") ? pi.getThinkingLevel() : choice.defaultThinkingLevel;
    if (selected.id !== ctx.model?.id && !(await pi.setModel(selected))) return;
    if (thinking && thinkingLevels.includes(thinking)) pi.setThinkingLevel(thinking);
  });
}
