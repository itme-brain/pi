# pi

Personal config for [Pi](https://github.com/earendil-works/pi), tuned for local models.

## Setup

Enable `modules.user.pi` in Home Manager. The CLI comes from
`pkgs.unstable.pi-coding-agent`; its version is controlled by `flake.lock`.
Update it with `nix flake update nixpkgs-unstable`, then rebuild the system.
The generated settings point Pi's package manager at upstream npm without
adding Node to the user profile.

Activation syncs this directory to `~/.pi/agent`, preserving the runtime files
listed in `.gitignore`. The `pi-extension-dependencies` user service installs
local extension dependencies with upstream Node.js after login. To rerun it:

```bash
systemctl --user restart pi-extension-dependencies.service
```

Use `/login radiance` to sign in through Authentik.

## Layout

```
extensions/   agent tools and safety guards
skills/       tool guidance + compact knowledge cards
mcp.json      Forgejo, Brave and Firecrawl via the Radiance provider
models.json   model-specific provider overrides
settings.json pi settings
```

## Extensions

| | |
|---|---|
| `write-guard` | Requires current file content from Read or a corroborated shell read before Edit/Write |
| `skill-inject` | Loads `skills/tools/*.md` based on intent |
| `knowledge-inject` | Loads `skills/knowledge/*.md` based on relevance |
| `extra-tools` | Bounded file glob with broad-search steering |
| `symbols` | Tree-sitter codebase navigation; `/explore` activates the full toolset |
| `instruct` | Applies the local instruct-mode sampling profile when thinking is off |

## Radiance sign-in

The existing `radiance` extension supports Pi's interactive `/login radiance`
and `/logout`. Pi stores OAuth credentials in the user profile's `auth.json`.
Keep this file private. Forgejo, Brave and Firecrawl use `auth.provider` to read the
same credential on each request. The gateway restricts Forgejo to read access.

The deployed public Authentik client uses ID and
application slug `ramos-pi`, authorization code flow, S256 PKCE, and the exact
redirect URI `http://127.0.0.1:18481/callback`. Allow the `openid`, `profile`
and `offline_access` scopes. The browser must reach Pi's loopback listener.
No OAuth client secret is needed.

The gateway must validate the intended issuer, audience, expiry and route
permissions before accepting access tokens on model discovery, inference,
Forgejo, Brave and Firecrawl. Keep upstream credentials internal. A browser login by
itself does not enable API access. Do not forward this token to other
services unless they are intended recipients.

Start interactive Pi, use `/login radiance`, then
`/model`. Reconnect MCP servers if their initial connection failed before
login. Use Pi's interactive login, since the standalone auth CLI may not
load extension providers. Local logout does not revoke a remote grant.
Use `/mcp` inside Pi to check OAuth-backed connections. Standalone
`pi mcp list` in Pi 1.10.0 does not load the extension OAuth hook.

Run `npm ci && npm test` in `extensions/radiance` with Node 24 and Pi 1.10.0.
Tests use dummy tokens and mock endpoints. No live account is required.
