// Preload only in isolated Pi subprocesses. Block all real fetch requests.
if (!process.env.TRACE || !process.env.EXPECT) throw new Error("test profile required");
export default function mock() {}
import { appendFileSync } from "node:fs";
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const path = url.pathname;
  const ok = request.headers.get("authorization") === "Bearer " + process.env.EXPECT;
  appendFileSync(process.env.TRACE, path + " " + ok + "\n");
  if (url.origin === "https://auth.ramos.codes" && path === "/application/o/token/") {
    return Response.json({
      access_token: "renewed",
      refresh_token: "rotated",
      expires_in: 900,
      token_type: "Bearer",
    });
  }
  const forgejo = url.origin === "https://git.ramos.codes" && path === "/mcp";
  if (!ok || (!forgejo && url.origin !== "https://ai.ramos.codes")) return new Response(null, { status: 403 });
  if (path === "/v1/models")
    return Response.json({
      data: [
        {
          id: "demo",
          max_model_len: 8192,
          metadata: { pi: { id: "demo", name: "Demo", reasoning: false, input: ["text"] } },
        },
      ],
    });
  if (path === "/v1/chat/completions")
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    );
  if (forgejo || path.startsWith("/mcp/")) {
    const { method, id } = await request.json();
    if (!id && id !== 0) return new Response(null, { status: 202 });
    const result =
      method === "initialize"
        ? {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "mock", version: "1" },
          }
        : { tools: [] };
    return Response.json({ id, jsonrpc: "2.0", result });
  }
  return new Response(null, { status: 404 });
};
