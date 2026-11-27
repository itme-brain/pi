import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const provider = "radiance";
const fallbackModel = "Inkling-2-Mini";
const explicitSelectionFlags = new Set([
  "--model",
  "--models",
  "--provider",
  "--continue",
  "-c",
  "--resume",
  "-r",
  "--session",
  "--session-id",
  "--fork",
]);

export default function (pi: ExtensionAPI) {
  const flags = new Set<string>();
  for (const arg of process.argv.slice(2)) {
    if (arg === "--") break;
    if (arg.startsWith("-")) flags.add(arg.split("=", 1)[0]);
  }

  pi.on("session_start", async (event, ctx) => {
    if (event.reason !== "startup" && event.reason !== "new") return;
    if (Array.from(flags).some((flag) => explicitSelectionFlags.has(flag))) return;
    if (flags.has("--offline") || process.env.PI_OFFLINE === "1") return;
    if (ctx.model?.provider !== provider) return;
    if (ctx.sessionManager.buildSessionContext().messages.length > 0) return;

    let selected = ctx.modelRegistry.find(provider, fallbackModel);
    try {
      const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
      if (auth.ok) {
        const headers = new Headers(auth.headers);
        if (auth.apiKey && !headers.has("authorization")) {
          headers.set("authorization", `Bearer ${auth.apiKey}`);
        }
        const baseUrl = auth.baseUrl ?? ctx.model.baseUrl;
        const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
          headers,
          signal: AbortSignal.timeout(1500),
          redirect: "error",
        });
        if (response.ok) {
          const catalog = await response.json();
          if (Array.isArray(catalog?.data)) {
            for (const entry of catalog.data) {
              if (entry?.state !== "resident" || typeof entry.id !== "string") continue;
              const resident = ctx.modelRegistry.find(provider, entry.id);
              if (resident) {
                selected = resident;
                break;
              }
            }
          }
        }
      }
    } catch {
      // Use the fallback if the catalog is unavailable.
    }

    if (!selected || selected.id === ctx.model.id) return;
    const explicitThinking = flags.has("--thinking") ? pi.getThinkingLevel() : undefined;
    if (await pi.setModel(selected) && explicitThinking !== undefined) {
      pi.setThinkingLevel(explicitThinking);
    }
  });
}
