# ShowSpace MCP — Modern SaaS Plan

> Living implementation plan. Last revised: 2026-12-24 (v0.9)

## Goal

A Codex user connects to ShowSpace with as little setup as a modern SaaS app (one URL + sign-in), asks Codex to build a prototype, and the prototype lands in ShowSpace where teammates and reviewers can see it — instead of only existing in the Codex chat.

### Definition of done (user-level)

1. A new user can connect Codex to ShowSpace from the ShowSpace UI without cloning the repo, installing Node, or minting a token by hand.
2. Codex publishes or updates a prototype with one tool call and gets back a stable link.
3. Other signed-in users see the prototype in their ShowSpace gallery according to its visibility setting; anonymous reviewers can open a public link if the owner allows it.
4. No secret, hardcoded personal path, or local-only dependency is required for the hosted path.

## Status legend

| Mark | Meaning |
| --- | --- |
| `[ ]` | Not started |
| `[~]` | In progress |
| `[x]` | Done |
| `[-]` | Cut or deferred (note why in Decisions log) |
| `[!]` | Blocked (note blocker inline) |

**How to keep this accurate:** tick the box, update the phase counter in the heading, append the date + what changed to the Revision log at the bottom, and never renumber task IDs (add new ones at the end of a phase).

## Baseline — verified 2026-12-23

- Branch: `codex/hosted-publishing` at `98eaef9` (initial audit snapshot; Phase 1 implementation is in the working tree, uncommitted).
- Hosted site `https://showspace-two.vercel.app` is live and serves the branch code; Supabase is configured (fake `ss_live_` token returns 401, not 503); `/p/:id` viewer loads; API returns 404 for unknown IDs.
- `mcp-server.mjs` is a **stdio-only** server (protocol `2025-06-18`, SDK `@modelcontextprotocol/server` 2.6.0) exposing `publish_prototype`, `list_prototypes`, `revoke_prototype`.
- Verified via real stdio handshake and tool calls: publish + list work locally; `revoke_prototype` returns 404 in local `npm start` mode because `server.mjs` has no `DELETE /api/prototypes/:id`.
- Tools have no `annotations` and no `outputSchema`.
- Preview isolation is good: prototype HTML is returned as JSON and rendered via `srcdoc` in an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`.
- Connect panel / generated Codex config hardcodes `C:/Users/Admin/.codex/worktrees/ShowSpace/mcp-server.mjs` and requires manual token creation via `scripts/create-api-token.mjs` using the Supabase secret key + Auth UUID.
- No ShowSpace entry exists in `%USERPROFILE%\.codex\config.toml` yet.
- Web app has no login; the gallery only shows published prototypes after pasting the owner's token into `sessionStorage`; "Shared with me" cards are static demo markup.
- HTML is stored in a Postgres `text` column, max 300 KB, single self-contained file.

## Target architecture

```
Codex (remote MCP client)
   │  Streamable HTTP + OAuth 2.1 (Bearer token)
   ▼
https://showspace-two.vercel.app/mcp   (Vercel function, same codebase)
   │  tools: publish / update / get / list / revoke
   ▼
ShowSpace API (internal auth via MCP access token → owner)
   ▼
Supabase Postgres (metadata, tokens, visibility) + Supabase Storage (HTML/assets)
   ▲
ShowSpace web app (Supabase Auth login, gallery, viewer /p/:id, share links)
```

Principles: one shared validation/store module for local + hosted + MCP; OAuth for connection, personal tokens only as an optional fallback; HTML is content, not code on the ShowSpace origin; every external input validated server-side.

## Phase 0 — Security & baseline hygiene (4/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| P0-1 | `[!]` | Rotate the Supabase secret key that was written into `.env.example`; update Vercel env vars | Old key revoked in Supabase; new key only in Vercel/local env; hosted API still authenticates. **Blocker:** rotation cannot be verified from the repo — confirm the key was rotated in Supabase and Vercel's env updated. |
| P0-2 | `[x]` | Restore `.env.example` placeholders; confirm no secret exists in any commit reachable from `origin`/`upstream` | `git grep sb_secret_ origin/main origin/codex/hosted-publishing` returns nothing; working tree clean — `.env.example` restored to placeholders; the only matches on `origin` are the `sb_secret_` prefix check in `lib/prototype-store.mjs` and docs. |
| P0-3 | `[x]` | Add a lightweight secret guard (pre-commit or CI grep for `sb_secret_`, `ss_live_` literals in tracked files) | `scripts/check-secrets.mjs` scans tracked + untracked non-ignored files for real-looking `sb_secret_…` / `ss_live_…` literals (placeholders allowed), runs in `npm test` `pretest` and GitHub Actions (`.github/workflows/ci.yml`), and is unit-tested with fake secrets. A commit/push carrying a real-looking key fails `npm test`/CI. |
| P0-4 | `[x]` | Decide fate of local mode (see D-3) and make local API parity with hosted (`DELETE`, auth) or mark it dev-only | Calling `revoke_prototype` against `npm start` no longer 404s; local `server.mjs` now serves `/mcp` and `DELETE /api/prototypes/:id`; local mode documented as optional local/dev (D-3). |
| P0-5 | `[x]` | Document exact Codex connection steps in README and record what is actually configured in `config.toml` | README and Connect panel updated for the remote URL and token config; Codex CLI 0.179 config accepted via `codex mcp get` in a throwaway `CODEX_HOME` (personal `config.toml` not modified yet). |

## Phase 1 — Remote MCP endpoint + auth (10/11)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| R-1 | `[x]` | Add Streamable-HTTP MCP endpoint at `/mcp` on Vercel, reusing the same tool definitions as `mcp-server.mjs` | Implemented in `api/mcp.mjs` + `/mcp` rewrite in `vercel.json`, with shared `lib/mcp-tools.mjs` / `lib/mcp-http.mjs`; tested against a Vercel-style pre-parsed body and official MCP client. Live-verified after deploy: Codex "ShowSpace" connector (Server URL `https://showspace-two.vercel.app/mcp`, Authentication OAuth) published the "OAuth smoke test" prototype, which appears in the signed-in gallery as ShowSpace · Private. |
| R-2a | `[x]` | Protected-resource metadata (RFC 9728): serve `/.well-known/oauth-protected-resource` (and path-suffixed variant) and return `WWW-Authenticate: Bearer resource_metadata=...` from 401s | `api/oauth.mjs` + `vercel.json` rewrites serve `{ resource, authorization_servers, scopes_supported, bearer_methods_supported, resource_name }` at both `/.well-known/oauth-protected-resource` and `/mcp` variant with CORS/no-store; `/mcp` 401 includes `resource_metadata` (and `error="invalid_token"` only when a token was supplied); covered by `tests/oauth.test.mjs`. |
| R-2b | `[x]` | Authorization-server metadata (RFC 8414) backed by Supabase Auth (or a thin bridge), with CORS | `api/oauth.mjs` (endpoint `authorization-server`) serves RFC 8414 + OpenID discovery at `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` with `issuer`, authorize/token/registration endpoints, `S256` PKCE, public clients (`none`), and `mcp:tools`; CORS preflight covered by tests. |
| R-2c | `[x]` | Client registration (DCR RFC 7591 or CIMD) + authorization code + PKCE flow with Supabase login and consent | `POST /api/oauth/register` issues public `ss_client_…` clients (HTTPS or loopback-HTTP redirects, no fragment/userinfo); HTTPS CIMD `client_id` documents resolve with 5s timeout/64 KB cap and block localhost/private/IP hosts. `/oauth/authorize` shows client/redirect/scope consent; `POST /api/oauth/authorize` is session-only and returns a one-time 5-minute `ss_code_…` (hashed) or `access_denied` redirect with `state`; browser gate persists the pending authorize request across the magic-link round trip (`tests/oauth.test.mjs`). |
| R-2d | `[x]` | MCP access-token issue/validation (resource/audience binding, expiry, refresh, revocation) mapped to the Supabase user | `POST /api/oauth/token` accepts form or JSON and exchanges codes (PKCE S256, client/redirect/resource checks, atomic consume) for `ss_oauth_…` access (1 h) + `ss_refresh_…` refresh (30 d, rotated, reuse rejected), stored hashed; `authenticateOAuthAccessToken` enforces token/grant expiry, revocation, owner, and `${publicBase}/mcp` resource, and touches `last_used_at`; `/mcp` accepts OAuth bearer and 401s expired/revoked grants. |
| R-2e | `[x]` | Replace paste-token UX with "Sign in to connect" in the Connect panel and README; keep personal tokens as an Advanced fallback | Connect dialog is OAuth-first (Server URL + **Copy URL**, Codex **Add custom MCP server** → **Authentication: OAuth** → browser sign-in/consent); personal token manager + generated config moved into `<details id="connect-advanced">`; OAuth grants appear in the token manager as `Client (OAuth)` and revoke the grant + all tokens; README rewritten for OAuth-first with Advanced fallback. |
| R-3 | `[x]` | Keep `ss_live_` personal tokens accepted as a bearer fallback for the same endpoint (and for the REST API) | Existing token works against `/mcp` and `/api/prototypes`; revoked/unknown token fails both (tests cover missing, malformed, unknown → 401 and owner scoping). |
| R-4 | `[x]` | Tool calls resolve token → owner → storage via the shared store module (no duplicated fetch logic in MCP layer) | Hosted `/mcp` uses `lib/prototype-store.mjs` via `lib/mcp-http.mjs`; local `/mcp` and local REST share validation/save; stdio is a thin client over the shared REST API; tool definitions live in `lib/mcp-tools.mjs`. |
| R-5 | `[x]` | Replace the Connect Codex panel: show the remote server URL + copy-paste Codex registration command; remove `cd C:\Users\Admin\...` and `npm start` from the hosted dialog; keep manual-token flow as an "Advanced" fallback | Panel contains no machine-specific path; generated config uses `[mcp_servers.showspace]` + `/mcp` + bearer header (or `bearer_token_env_var` on hosted without a token); a second user can connect from the copied text. |
| R-6 | `[x]` | Decide whether stdio `mcp-server.mjs` stays as a thin client/shim for local use | Decision recorded in Decisions log (D-3): keep as optional local stdio + REST bridge; local `server.mjs` also serves `/mcp`. |
| R-7 | `[x]` | Automated MCP smoke test (spawn or HTTP client): initialize, tools/list, publish, list, revoke, 401 case, >2 MB rejection | `npm test` runs 43 tests green locally (hosted handler, official MCP client legacy + auto, Vercel pre-parsed body, local stdio, local `/mcp`, auth/visibility/gallery/expiry, update/versions, pagination, quotas/rate limits, token lifecycle, cleanup, validation, secret guard, plus 8 OAuth tests covering discovery/CORS/challenge, DCR/CIMD, consent validation, PKCE token exchange, OAuth MCP scoping/audit/token management, refresh rotation/reuse, grant revocation, and OAuth cleanup); CI workflow `.github/workflows/ci.yml` runs the same `npm test` on Node 20. |

## Phase 2 — Accounts, visibility, sharing (5/7)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| A-1 | `[x]` | Add sign-in to the web app using Supabase Auth (email magic link or OAuth provider) | Implemented browser magic-link + PKCE flow (`/api/config`, `/auth/v1/otp`, `/auth/v1/token?grant_type=pkce` with `auth_code`/`code_verifier`, session refresh, signed-out landing gate, sidebar user/sign-out). Live-verified: magic-link sign-in on `https://showspace-two.vercel.app` establishes the owner session (signed-in gallery and "ShowSpace account" menu visible), including the OAuth consent round trip. |
| A-2 | `[x]` | Add `visibility` to prototypes: `private`, `workspace`, `public_link` (default chosen in D-2) + optional `expires_at` | Added migration (`20261223120000_add_visibility_and_rls.sql`), schema constraint/backfill, API/MCP validation, default `private`, future ISO-8601 expiry, and read filtering; covered by mock Supabase tests (pending migration apply on live project). |
| A-3 | `[x]` | Introduce workspace/team membership table (or explicitly single-owner + viewers) and RLS policies for direct Supabase access | D-2 chosen: single owner + signed-in viewers, no membership table. RLS policies added for anon `public_link`, authenticated `workspace`, and owner rows (tokens remain server-only). Live-verified: `20261223120000_add_visibility_and_rls.sql` applied (publishing works with visibility), and the signed-in gallery shows the new `Private` prototype scoped to its owner. Direct anon/authenticated PostgREST RLS probes were not separately run. |
| A-4 | `[x]` | Gallery loads the signed-in user's + shared prototypes from the session, not from a pasted `sessionStorage` token | `api/gallery.mjs` returns `{mine, shared}` for bearer session/token; app sends session access token and loads real gallery (local mode falls back to `/api/prototypes`); tests cover scoping and shared visibility. |
| A-5 | `[x]` | Replace static "Shared with me" cards with real shared data, or remove the filter until it is real | Removed all four static demo plates, `DEMOS` data/wiring, and `demo-contact.js` loading; gallery renders only real owned/shared prototypes. |
| A-6 | `[x]` | Public `/p/:id` honors visibility: serves `public_link` and `workspace` (for members) only; revoked/expired/private → friendly not-found, not leaked metadata | `getPublicPrototype` enforces owner-only private, signed-in workspace, public_link anyone, active+unexpired; `/p/:id` sends session bearer when signed in, shows sign-in gate for workspace links to signed-out visitors, and 404s/not-found without metadata leaks. |
| A-7 | `[x]` | Let the MCP publish tool set visibility/share options; default must not expose prototypes publicly without consent | `publish_prototype` accepts `visibility` enum + optional `expiresAt`, defaults to `private`, warns to ask before wider sharing, and returns visibility-specific link text; review rail adds visibility/expiry controls defaulting to private. |

## Phase 3 — Tool lifecycle & MCP quality (8/8)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| T-1 | `[x]` | `update_prototype(id, html?, title?, …)` keeps the same review URL and records versions | `update_prototype` updates title/project/description/visibility/expiresAt/html by `id`, keeps the same `reviewUrl` and card, bumps `version` only when HTML changes (same HTML does not bump), and writes a `v<version>.html` object plus a `showspace_prototype_versions` row; also exposed as REST `PATCH /api/prototypes/:id`. |
| T-2 | `[x]` | Add `get_prototype(id)` (metadata + optionally HTML) | `get_prototype` returns owner-scoped metadata by default and includes `html` only when `includeHtml: true`; non-owners get not-found; exposed as REST `GET /api/prototypes/:id`. |
| T-3 | `[x]` | Add tool annotations: `list`/`get` read-only, `revoke` destructive, publish/update non-destructive; add `outputSchema` for every tool's structured content | Live `tools/list` shows `annotations` and `outputSchema` on all 5 tools; results include `structuredContent`; server version `0.4.0`. |
| T-4 | `[x]` | Clean error mapping: validation/size errors return the real reason with `isError: true`; only connection/auth failures mention token/URL config | Oversized HTML reports the 2 MB rule and suggested fix with `isError: true`; validation/size/quota/rate-limit/not-found errors never mention `SHOWSPACE_API_TOKEN`; only transport/auth failures mention URL/token config. |
| T-5 | `[x]` | Idempotency: accept a client key or dedupe identical title+html within a short window so retries don't create duplicates | Same `owner` + `title` + `content_sha256` + `visibility` within 5 minutes returns the existing active prototype; explicit `idempotencyKey` (unique active index per owner) returns the original record even with a changed payload, including concurrent-insert 409 handling. |
| T-6 | `[x]` | Paginate `list_prototypes` (limit/cursor) and cap response size | `list_prototypes` accepts `limit` (1–100, default 50) and opaque base64url `cursor`, returns `nextCursor`; REST `/api/prototypes?limit=&cursor=` returns `{prototypes, nextCursor}` (plain array remains when no pagination params are sent). |
| T-7 | `[x]` | Tighten tool descriptions into an explicit workflow prompt (when to publish, name/description fields, tell the user the link, don't publish sensitive data) | Tool descriptions spell out the publish → tell user link → update flow, when to use `get`/`update`/`revoke`, visibility defaults (private; ask before widening), and not to send secrets or sensitive data. |
| T-8 | `[x]` | Optional: MCP resource/template for a prototype preview URL or screenshot widget so Codex output references the ShowSpace artifact | Added resource template `showspace://prototypes/{id}` plus `resources/read` returning the prototype page/HTML through the authenticated, owner-scoped server. |

## Phase 4 — Assets, payloads, limits (5/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| S-1 | `[x]` | Move HTML out of the Postgres row into Supabase Storage (private bucket, served through API or signed URL); DB keeps metadata + storage key | HTML is stored in private bucket `showspace-prototypes` at `<owner_id>/<prototype_id>/v<version>.html`; DB rows keep metadata, `storage_key`, `content_sha256`, `content_bytes`, `version` (inline `html` is null for new rows); viewer/API still renders identically; revoke/expiry hides access and cleanup deletes the objects; legacy inline rows remain readable via fallback; `scripts/migrate-html-to-storage.mjs` migrates them. |
| S-2 | `[x]` | Raise or remove the 300 KB single-file limit, or add an asset upload path (extra images/fonts/files via signed upload or multipart in the MCP tool) | Single-file limit raised to 2 MB (`2,097,152` bytes) in `lib/validation.mjs`, local server, MCP tool schemas, upload UI, and Storage bucket config; exact 2 MB accepted, one byte over rejected with 2 MB message; no multi-file asset API (D-4). |
| S-3 | `[x]` | Generate/serve thumbnails or screenshots for gallery cards instead of placeholder tiles | Gallery cards fetch real HTML lazily via `IntersectionObserver` near the viewport (`fetchPrototypeRecord`, `previewCache` keyed by `id:version`) and render in the sandboxed iframe; no placeholder demo tiles remain. |
| S-4 | `[x]` | Per-user quotas + API rate limits (publish rate, storage bytes) with 429 responses | Enforced per user: 100 active prototypes, 100 MB storage, 20 writes/min; env-overridable via `SHOWSPACE_MAX_PROTOTYPES`, `SHOWSPACE_STORAGE_QUOTA_BYTES`, `SHOWSPACE_RATE_LIMIT_WRITES`; REST returns 429 with `code` (`quota_exceeded`/`storage_quota_exceeded`/`rate_limited`) and `retry-after` for rate limits; MCP returns `isError: true` with the reason. |
| S-5 | `[x]` | Background cleanup for expired/revoked prototypes and orphaned assets | `GET`/`POST /api/cleanup` protected by `Authorization: Bearer <CRON_SECRET>` purges revoked/expired prototype rows with version rows and Storage objects, deletes orphaned Storage objects, and removes rate-limit usage events older than 24h; scheduled daily at 03:00 UTC in `vercel.json`; returns 503 when `CRON_SECRET` is unset. |

## Phase 5 — Polish & operations (5/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| O-1 | `[x]` | Token management UI: list, label, revoke, last-used timestamp, optional expiry/scopes | Connect Codex dialog lists owned tokens with label, created/last-used/expiry, active/revoked/expired state, and revoke-with-confirm; creates labeled tokens with optional expiry and shows the plaintext once; `/api/tokens` + `/api/tokens/:id` are session-only (MCP tokens get 403), store only SHA-256 hashes, record `last_used_at`, and revoked/expired tokens return 401. |
| O-2 | `[x]` | Audit trail for publish/update/revoke (who, when, prototype id, via OAuth or token) | `showspace_audit_log` rows written for `publish`, `update`, `revoke`, `token.create`, `token.revoke` with owner, actor type (`session`/`token`), actor id, prototype id, metadata, and timestamp; table has RLS enabled with no anon/authenticated grants. |
| O-3 | `[x]` | Basic observability: structured error logs for API + MCP routes; health endpoint `/api/health` on hosted build | `lib/observability.mjs` emits single-line JSON logs with level, scope, status/code/path/tool/tool message only (no headers, tokens, bodies, HTML); `/api/health` returns `{ ok, name, version, storageConfigured, authConfigured, time }` without secrets (also available locally). |
| O-4 | `[x]` | Consolidate duplicate validation (local `server.mjs`, `lib/prototype-store.mjs`, MCP zod schemas) into one shared module + unit tests | `lib/validation.mjs` is the single source for limits, prototype create/patch validation, token validation, quota/rate env overrides, and cursors; `server.mjs`, `lib/prototype-store.mjs`, and MCP schemas import it; `tests/validation.test.mjs` covers the rules and secret guard. |
| O-5 | `[x]` | Rewrite README for the final model (remote MCP, auth, visibility, limits, local dev) and delete stale manual steps | README rewritten end to end: hosted Connect Codex flow with token manager, 5-tool table, visibility, 2 MB/quotas/retries, optional local mode, Supabase migrations/cron/env, token CLI fallback, legacy migration script, operations/health/audit/logs, files, tests/CI. |

## Decisions & open questions

| ID | Question | Options | Decision | Date |
| --- | --- | --- | --- | --- |
| D-1 | Auth first vs endpoint first | (a) `/mcp` with personal tokens first, OAuth second; (b) OAuth first | **(a)** — shipped remote `/mcp` with `ss_live_` bearer tokens first (R-1/R-3); OAuth split into R-2a..R-2e. Codex 0.179 accepts remote `url`, `http_headers`, and `codex mcp login` with DCR/CIMD. | 2026-12-23 |
| D-2 | Sharing model | (a) single owner + public link + signed-in viewers; (b) workspaces/teams with roles | **(a)** — single owner + signed-in viewers; no workspace/membership table. `private` = owner only; `workspace` = any signed-in ShowSpace user; `public_link` = anyone with the link. | 2026-12-23 |
| D-3 | Local `npm start` mode | (a) keep with parity; (b) dev-only, hosted is default; (c) drop | **(a)** — keep as optional local/dev mode: local server serves `/mcp` and `DELETE /api/prototypes/:id`; hosted is the documented default; stdio stays as an optional local bridge. | 2026-12-23 |
| D-4 | Prototype payload approach | (a) Storage + larger single file; (b) Storage + asset API; (c) keep 300 KB inline | **(a)** — HTML moves to the private Supabase Storage bucket `showspace-prototypes` (`<owner_id>/<prototype_id>/v<version>.html`), DB keeps metadata/hash/bytes/version, and the single-file limit is raised to 2 MB; no multi-file asset API for now. | 2026-12-23 |
| D-5 | Default prototype visibility | (a) private to owner; (b) public link immediately | **(a)** — new prototypes default `private`; migration backfills existing rows to `public_link` so previously shared review links keep working. | 2026-12-23 |
| D-6 | Browser auth mechanism for hosted UI | (a) Supabase Auth magic link PKCE directly from browser using public config; (b) server-side OAuth callback; (c) proxy all auth through Vercel | **(a)** — browser talks to Supabase Auth with URL + anon/publishable key from `/api/config`, exchanges PKCE code (`auth_code` + `code_verifier`), stores session and sends access token as Bearer; server verifies via `/auth/v1/user`. | 2026-12-23 |
| D-7 | Quotas and rate limits | (a) fixed per-user limits with env overrides; (b) plan-based billing tiers; (c) no limits | **(a)** — 100 active prototypes/user, 100 MB active HTML/user, 20 writes/min per user. Overrides: `SHOWSPACE_MAX_PROTOTYPES`, `SHOWSPACE_STORAGE_QUOTA_BYTES`, `SHOWSPACE_RATE_LIMIT_WRITES`. HTTP 429 with `retry-after` for rate limits and `code` (`quota_exceeded`, `storage_quota_exceeded`, `rate_limited`); MCP returns `isError: true` with the reason. | 2026-12-23 |
| D-8 | Cleanup and token operations | (a) Vercel Cron + `/api/cleanup` with `CRON_SECRET`, token manager via session-only `/api/tokens`, audit table; (b) manual SQL only; (c) external job runner | **(a)** — `/api/cleanup` (GET/POST) requires `Authorization: Bearer <CRON_SECRET>`, scheduled daily at 03:00 UTC in `vercel.json`; purges revoked/expired prototypes + versions + Storage objects, orphaned Storage objects, and usage events older than 24h; token create/list/revoke lives in the Connect dialog backed by session-only `/api/tokens` (MCP tokens → 403); `showspace_audit_log` records publish/update/revoke/token actions. | 2026-12-23 |
| D-9 | MCP OAuth architecture | (a) ShowSpace is its own OAuth 2.1 authorization server bridging Supabase Auth consent; (b) proxy OAuth to Supabase Auth directly; (c) stay personal-token-only | **(a)** — `lib/oauth.mjs` + single `api/oauth.mjs` function (rewrites set an `endpoint` query param, keeping the deployment at 10 functions under the Hobby 12 limit): RFC 9728 protected-resource metadata (`/.well-known/oauth-protected-resource` + `/mcp` variant) and RFC 8414/OpenID authorization-server metadata; public-client DCR (`/api/oauth/register`, `ss_client_…`) + HTTPS CIMD metadata resolution (5s timeout, 64 KB cap, loopback/private/IP hosts blocked); `/oauth/authorize` consent page is session-only on POST and issues one-time 5-minute hashed `ss_code_…` (PKCE S256 required); `/api/oauth/token` accepts form or JSON, issues hashed `ss_oauth_…` access (1 h) + `ss_refresh_…` refresh (30 d, rotated with reuse rejection) bound to `${publicBase}/mcp`; grants listed/revoked via `/api/tokens` (revoke cascades tokens, audit actor_type `oauth`); migration `20261224000000_mcp_oauth.sql` adds server-only RLS tables; cleanup purges expired/stale OAuth rows. Live migration/deploy/Codex consent smoke test pending. | 2026-12-23 |

## Risks / notes

- **OAuth scope creep (resolved in D-9):** Supabase Auth acts as the identity provider; ShowSpace serves its own RFC 9728/8414 metadata, DCR/CIMD, consent, and PKCE token endpoints as a thin OAuth 2.1 authorization-server bridge backed by Supabase login sessions. Live Codex OAuth connection and prototype publish verified after `20261224000000_mcp_oauth.sql` was applied and `98d4f2d` deployed.
- **Codex client support:** confirm the installed Codex desktop build supports remote Streamable-HTTP MCP and OAuth login before committing to that UX (see D-1).
- **Existing links:** changing `visibility` defaults must not break already-published `/p/:id` links or existing `ss_live_` tokens.
- **Migration safety:** all DB changes go through new timestamped SQL files in `supabase/migrations/`, never edits to the original migration.
- **No regression in preview isolation:** keep prototype rendering in the `sandbox="allow-scripts"` iframe with no same-origin; never serve stored HTML as a top-level document on the ShowSpace origin.

## Progress summary

| Phase | Done | Total |
| --- | --- | --- |
| 0 — Security & hygiene | 4 | 5 |
| 1 — Remote MCP + auth | 11 | 11 |
| 2 — Accounts & sharing | 7 | 7 |
| 3 — Tool lifecycle | 8 | 8 |
| 4 — Assets & limits | 5 | 5 |
| 5 — Polish & ops | 5 | 5 |
| **Total** | **40** | **41** |

Phase 0 notes: P0-1 blocked on confirming key rotation; P0-3 secret guard now done (pretest + CI). Phase 1 notes: R-1..R-7 all done; live Codex OAuth connection/publish verified against `https://showspace-two.vercel.app/mcp` with `20261224000000_mcp_oauth.sql` applied and commits `f90b5c7` + `98d4f2d` deployed. Phase 2 notes: A-1..A-7 all done; live magic-link sign-in, owner-scoped gallery, and `Private` default verified. Hosted env confirmed in Vercel Production (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `SHOWSPACE_PUBLIC_URL`, `CRON_SECRET`); optional quota/rate overrides not needed. Phases 3–5 implemented with mock Supabase tests (43 green). Remaining live spot-checks (not blocking tasks): signed-out private `/p/:id` denial, token manager OAuth grant `Last used`/revoke path, cleanup cron, Storage version objects.

## Revision log

- **v0.9 — 2026-12-24** — Premium UI/UX redesign (no task status changes; still 40/41 with P0-1 blocked): rewrote `styles.css` as a monochrome design system with one indigo accent, a single 40px control height (36px icon buttons, 44px auth/consent controls, 30–34px dense token/overlay controls), 4/8/12/16/20/24/32/44/64 spacing scale, semantic light/dark tokens with `prefers-contrast` / `prefers-reduced-motion` / `prefers-reduced-transparency` support, thin scrollbars, and removal of unused demo CSS (`.mini`, `.m1`–`.m4`). Restructured the Connect Codex dialog in `index.html` into one vertical OAuth flow (full-width Server URL + Copy URL, neutral security note, collapsible Advanced token manager with aligned token form and rows, dark `#codex-config`), preserving every element ID and existing JS behavior. Polished dashboard cards/toolbar, review modal rail, and auth/consent gates; fixed `.app.auth-locked` scoping so the signed-out gate no longer leaves the app rendered beneath it, and fixed mobile URL-input flex collapse and search-bar overflow. Verified light/dark desktop and 390×844 mobile via local `npm start` with seeded prototypes (`npm test` 43/43 green, `node --check app.js` clean).
- **v0.8 — 2026-12-23** — Live Codex OAuth verification complete: with `20261224000000_mcp_oauth.sql` applied and `98d4f2d` deployed, the Codex ShowSpace connector authorized via browser consent and `publish_prototype` created "OAuth smoke test", visible in the signed-in ShowSpace gallery as ShowSpace · Private. Marked R-1, A-1, A-3 done (Phase 1 11/11, Phase 2 7/7, total 40/41); P0-1 still blocked on key-rotation confirmation. Remaining optional live spot-checks: signed-out private `/p/:id` denial, OAuth grant `Last used`/revoke in token manager, cleanup cron, Storage version objects.
- **v0.7 — 2026-12-23** — Fixed the live OAuth consent failure ("Unknown OAuth endpoint", 404): the consent UI built `/api/oauth?endpoint=authorize` + `location.search`, producing a second `?` inside the `endpoint` value (`authorize?response_type=...`) that the dispatcher rejected. Added `oauthAuthorizeApiUrl()` in `app.js` (merges `location.search` params with `endpoint=authorize`); GET and POST consent calls now use a single valid query string. Added a regression test for the direct `/api/oauth?endpoint=authorize&...` URL (plus the malformed-form 404) in `tests/oauth.test.mjs`; 43/43 tests green. No phase/task status changes.
- **v0.6 — 2026-12-23** — Fixed the Vercel Hobby deploy failure (14 serverless functions exceeded the 12-function limit): consolidated the five `api/oauth/*` handlers into one `api/oauth.mjs` dispatcher (`endpoint` query from `vercel.json` rewrites), bringing the deployment to 10 functions. Consent UI now calls `/api/oauth?endpoint=authorize` directly so authorize query params never depend on rewrite query merging; updated tests (43 green), README, and plan references. No phase/task status changes.
- **v0.5 — 2026-12-23** — Implemented deferred MCP OAuth (R-2a..R-2e) in the working tree: `lib/oauth.mjs` + `lib/public-url.mjs` + `api/oauth/` (protected-resource + authorization-server metadata, DCR + CIMD, session-only consent/authorize, PKCE S256 code exchange, hashed access/refresh token issuance + rotation, OAuth bearer auth with resource binding, grant listing/revocation, cleanup), `lib/errors.mjs` (`OAuthError`), `lib/observability.mjs` (`error`/`error_description`), `lib/prototype-store.mjs` integration (`actorType: "oauth"`, merged token manager entries, revoke cascade, cleanup counts), `api/mcp.mjs` `WWW-Authenticate` challenge with `resource_metadata`, `vercel.json` rewrites for `/.well-known/*` and `/oauth/authorize`, migration `20261224000000_mcp_oauth.sql` (server-only RLS tables + audit actor_type `oauth`), OAuth-first Connect dialog + Advanced personal-token fallback + `#oauth-gate` consent UI with pending-authorize resume across magic-link sign-in, README rewritten for OAuth-first, mock Supabase OAuth tables, and `tests/oauth.test.mjs` (8 tests; `npm test` 43/43 green). Recorded D-9; marked R-2a..R-2e done (Phase 1 10/11, total 37/41). Pending live steps: apply `20261224000000_mcp_oauth.sql` to Supabase, redeploy, and verify the Codex "Add custom MCP server" OAuth flow against `https://showspace-two.vercel.app/mcp`.
- **v0.4 — 2026-12-23** — Implemented Phases 3–5 in the working tree: `update_prototype`/`get_prototype` + versioned Storage objects, 5 tools with annotations/output schemas/resource template/server `0.4.0`, clean error mapping, visibility-scoped dedupe + `idempotencyKey`, cursor pagination, prompt-style tool descriptions; private Supabase Storage bucket + 2 MB single-file limit, lazy real gallery previews, quotas/rate limits with 429 + `retry-after`, `/api/cleanup` + Vercel cron; Connect dialog token manager, session-only `/api/tokens`, audit log, structured logs, `/api/health`, shared `lib/validation.mjs`, rewritten README, secret guard in pretest + CI, and 35 green mock-Supabase tests. Recorded D-4, D-7, D-8; marked P0-3, R-7, T-1..T-8, S-1..S-5, O-1..O-5 done (32/41). Live Supabase/Vercel setup and migration/Storage smoke checks remain pending.
- **v0.3 — 2026-12-23** — Implemented Phase 2 in the working tree: visibility/expiry migration with backfill + RLS (`20261223120000_add_visibility_and_rls.sql`), `/api/config` and `/api/gallery`, session/token auth in `lib/prototype-store.mjs`, visibility-aware `/p/:id` and MCP publish options defaulting to private, browser magic-link PKCE auth + signed-out gate + real gallery, removal of static demo plates, visibility/expiry UI, mock Supabase session/filter support, and 15 green tests. Recorded D-2, D-5, D-6; marked A-2/A-4/A-5/A-6/A-7 done, A-1/A-3 in progress pending live Supabase configuration/RLS verification.
- **v0.2 — 2026-12-23** — Implemented Phase 1 remote `/mcp` endpoint (`api/mcp.mjs`, `lib/mcp-tools.mjs`, `lib/mcp-http.mjs`, `lib/node-http-adapter.mjs`, `/mcp` rewrite in `vercel.json`), local `/mcp` + `DELETE` parity in `server.mjs`, rewritten Connect dialog/README; added `tests/` suite with mock Supabase (11 tests green, incl. official MCP client legacy + auto negotiation). Split R-2 into R-2a..R-2e; recorded D-1 and D-3; updated Phase 0/1 statuses. P0-1 still unverified (rotation), P0-3 still open; live `/mcp` smoke check pending deploy.
- **v0.1 — 2026-12-23** — Initial plan created from the audit of `codex/hosted-publishing` @ `98eaef9`; baseline verified against local stdio MCP probe and the live Vercel deployment.
