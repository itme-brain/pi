import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const root = import.meta.dirname;
for (const mode of ["key", "active", "renewed"]) {
  test("Pi inference and MCP share " + mode, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-radiance-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const trace = join(dir, "trace");
    writeFileSync(trace, "");
    const save = (file, obj) => writeFileSync(join(dir, file), JSON.stringify(obj));
    save("models.json", {
      providers: {
        radiance: { baseUrl: "https://ai.ramos.codes/v1", api: "openai-completions", ...(mode === "key" ? { apiKey: "!printf key" } : {}) },
      },
    });
    if (mode !== "key")
      save("auth.json", {
        radiance: {
          type: "oauth",
          access: "active",
          refresh: "dummy",
          expires: mode === "active" ? Date.now() + 900000 : 1,
        },
      });
    copyFileSync(join(root, "../../../mcp.json"), join(dir, "mcp.json"));
    const pi = spawnSync(
      "pi",
      [
        "-e",
        join(root, "mock.js"),
        "-e",
        join(root, "../index.ts"),
        "--no-session",
        "--model",
        "radiance/demo",
        "-p",
        "hello",
      ],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          PI_CODING_AGENT_DIR: dir,
          PI_SKIP_VERSION_CHECK: "1",
          EXPECT: mode,
          TRACE: trace,
        },
      },
    );
    const calls = readFileSync(trace, "utf8");
    assert.equal(pi.status, 0, calls + pi.stderr);
    for (const path of ["/v1/models", "/v1/chat/completions", "/mcp/brave", "/mcp/firecrawl", "/mcp"])
      assert.ok(calls.includes(path + " true"), calls);
    if (mode === "renewed")
      assert.equal(JSON.parse(readFileSync(join(dir, "auth.json"))).radiance.refresh, "rotated");
  });
}
