import { createServer } from "node:http";
import { once } from "node:events";
import * as oauth from "oauth4webapi";

// Public client. Never take token destinations from a repository or login response.
const issuer = "https://auth.ramos.codes/application/o/ramos-pi/";
const server = {
  issuer,
  authorization_endpoint: "https://auth.ramos.codes/application/o/authorize/",
  token_endpoint: "https://auth.ramos.codes/application/o/token/",
};
const client = { client_id: "ramos-pi" };
const redirect = new URL("http://127.0.0.1:18481/callback");

function deadline(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function credentials(tokens, previous) {
  const refresh = tokens.refresh_token ?? previous;
  if (
    !refresh ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 0 ||
    tokens.token_type.toLowerCase() !== "bearer"
  ) {
    throw new Error("Expected expiring Bearer credentials and offline_access from Authentik");
  }
  return {
    access: tokens.access_token,
    refresh,
    expires: Date.now() + 1000 * tokens.expires_in - Math.min(30000, tokens.expires_in * 100),
  };
}

async function authorize(callbacks, challenge, signal) {
  const state = oauth.generateRandomState();
  const url = new URL(server.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: redirect.href,
    response_type: "code",
    scope: "openid profile offline_access",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const listener = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "text/plain");
    const u = new URL(redirect.origin + req.url);
    if (
      req.method !== "GET" ||
      req.headers.host !== redirect.host ||
      u.pathname !== redirect.pathname ||
      u.searchParams.get("state") !== state
    ) {
      res.writeHead(400).end("Invalid callback");
      return;
    }
    res.end("Return to Pi to check sign-in.");
    listener.emit("callback", u);
  });
  try {
    listener.listen(Number(redirect.port), redirect.hostname);
    await once(listener, "listening", { signal });
    callbacks.onAuth({ url: url.href, instructions: "Sign in with Authentik on this machine." });
    const [result] = await once(listener, "callback", { signal });
    return oauth.validateAuthResponse(server, client, result, state);
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
}

export async function login(callbacks) {
  const verifier = oauth.generateRandomCodeVerifier();
  const challenge = await oauth.calculatePKCECodeChallenge(verifier);
  const params = await authorize(callbacks, challenge, deadline(callbacks.signal, 180000));
  const response = await oauth.authorizationCodeGrantRequest(
    server,
    client,
    oauth.None(),
    params,
    redirect.href,
    verifier,
    { signal: deadline(callbacks.signal, 15000) },
  );
  return credentials(await oauth.processAuthorizationCodeResponse(server, client, response));
}

export async function refreshToken(current, signal) {
  const response = await oauth.refreshTokenGrantRequest(server, client, oauth.None(), current.refresh, {
    signal: deadline(signal, 15000),
  });
  return credentials(await oauth.processRefreshTokenResponse(server, client, response), current.refresh);
}
