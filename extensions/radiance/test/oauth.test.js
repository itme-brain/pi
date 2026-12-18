import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { login, refreshToken } from "../oauth.js";

test("PKCE login rejects wrong state, refresh rotates or retains the refresh token", async (t) => {
  const realFetch = globalThis.fetch;
  let challenge;
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "https://auth.ramos.codes/application/o/token/");
    const form = new URLSearchParams(init.body);
    assert.equal(form.get("client_id"), "ramos-pi");
    assert(!form.has("client_secret"));
    if (!count) {
      assert.equal(form.get("code"), "dummy");
      assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"), challenge);
    } else {
      assert.equal(form.get("refresh_token"), "refresh" + count);
    }
    count++;
    return Response.json({
      token_type: "Bearer",
      expires_in: 300,
      access_token: "token" + count,
      ...(count < 3 && { refresh_token: "refresh" + count }),
    });
  });
  let callback;
  const first = await login({
    onAuth({ url }) {
      const params = new URL(url).searchParams;
      assert.equal(params.get("code_challenge_method"), "S256");
      challenge = params.get("code_challenge");
      const endpoint = params.get("redirect_uri") + "?code=dummy&state=";
      callback = (async () => {
        assert.equal((await realFetch(endpoint + "bad")).status, 400);
        assert.equal((await realFetch(endpoint + params.get("state"))).status, 200);
      })();
    },
  });
  await callback;
  assert.equal(first.access, "token1");
  const second = await refreshToken(first);
  assert.equal(second.refresh, "refresh2");
  assert.equal((await refreshToken(second)).refresh, "refresh2");
});

test("login can be cancelled", async () => {
  const controller = new AbortController();
  await assert.rejects(login({ signal: controller.signal, onAuth: () => controller.abort() }), {
    name: "AbortError",
  });
});

test("a revoked refresh grant fails closed", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
  await assert.rejects(refreshToken({ refresh: "revoked" }), (error) => error.error === "invalid_grant");
});
