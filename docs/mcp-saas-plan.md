# ShowSpace MCP — Modern SaaS Plan

> Living implementation plan. Last revised: 2026-12-23 (v0.3)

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

## Phase 0 — Security & baseline hygiene (3/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| P0-1 | `[!]` | Rotate the Supabase secret key that was written into `.env.example`; update Vercel env vars | Old key revoked in Supabase; new key only in Vercel/local env; hosted API still authenticates. **Blocker:** rotation cannot be verified from the repo — confirm the key was rotated in Supabase and Vercel's env updated. |
| P0-2 | `[x]` | Restore `.env.example` placeholders; confirm no secret exists in any commit reachable from `origin`/`upstream` | `git grep sb_secret_ origin/main origin/codex/hosted-publishing` returns nothing; working tree clean — `.env.example` restored to placeholders; the only matches on `origin` are the `sb_secret_` prefix check in `lib/prototype-store.mjs` and docs. |
| P0-3 | `[ ]` | Add a lightweight secret guard (pre-commit or CI grep for `sb_secret_`, `ss_live_` literals in tracked files) | Test commit with a fake secret is rejected |
| P0-4 | `[x]` | Decide fate of local mode (see D-3) and make local API parity with hosted (`DELETE`, auth) or mark it dev-only | Calling `revoke_prototype` against `npm start` no longer 404s; local `server.mjs` now serves `/mcp` and `DELETE /api/prototypes/:id`; local mode documented as optional local/dev (D-3). |
| P0-5 | `[x]` | Document exact Codex connection steps in README and record what is actually configured in `config.toml` | README and Connect panel updated for the remote URL and token config; Codex CLI 0.179 config accepted via `codex mcp get` in a throwaway `CODEX_HOME` (personal `config.toml` not modified yet). |

## Phase 1 — Remote MCP endpoint + auth (4/11)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| R-1 | `[~]` | Add Streamable-HTTP MCP endpoint at `/mcp` on Vercel, reusing the same tool definitions as `mcp-server.mjs` | Implemented in `api/mcp.mjs` + `/mcp` rewrite in `vercel.json`, with shared `lib/mcp-tools.mjs` / `lib/mcp-http.mjs`; tested against a Vercel-style pre-parsed body and official MCP client. Pending: deploy and smoke-check `https://showspace-two.vercel.app/mcp` (live is still 404 at `98eaef9`). |
| R-2a | `[ ]` | Protected-resource metadata (RFC 9728): serve `/.well-known/oauth-protected-resource` (and path-suffixed variant) and return `WWW-Authenticate: Bearer resource_metadata=...` from 401s | Codex discovers resource metadata from the 401 challenge |
| R-2b | `[ ]` | Authorization-server metadata (RFC 8414) backed by Supabase Auth (or a thin bridge), with CORS | `/.well-known/oauth-authorization-server` validates and points at Supabase Auth |
| R-2c | `[ ]` | Client registration (DCR RFC 7591 or CIMD) + authorization code + PKCE flow with Supabase login and consent | `codex mcp login showspace` opens a browser and completes |
| R-2d | `[ ]` | MCP access-token issue/validation (resource/audience binding, expiry, refresh, revocation) mapped to the Supabase user | Issued token accepted by `/mcp`; expired or revoked token returns 401 |
| R-2e | `[ ]` | Replace paste-token UX with "Sign in to connect" in the Connect panel and README; keep personal tokens as an Advanced fallback | A new user connects with only the URL + browser sign-in |
| R-3 | `[x]` | Keep `ss_live_` personal tokens accepted as a bearer fallback for the same endpoint (and for the REST API) | Existing token works against `/mcp` and `/api/prototypes`; revoked/unknown token fails both (tests cover missing, malformed, unknown → 401 and owner scoping). |
| R-4 | `[x]` | Tool calls resolve token → owner → storage via the shared store module (no duplicated fetch logic in MCP layer) | Hosted `/mcp` uses `lib/prototype-store.mjs` via `lib/mcp-http.mjs`; local `/mcp` and local REST share validation/save; stdio is a thin client over the shared REST API; tool definitions live in `lib/mcp-tools.mjs`. |
| R-5 | `[x]` | Replace the Connect Codex panel: show the remote server URL + copy-paste Codex registration command; remove `cd C:\Users\Admin\...` and `npm start` from the hosted dialog; keep manual-token flow as an "Advanced" fallback | Panel contains no machine-specific path; generated config uses `[mcp_servers.showspace]` + `/mcp` + bearer header (or `bearer_token_env_var` on hosted without a token); a second user can connect from the copied text. |
| R-6 | `[x]` | Decide whether stdio `mcp-server.mjs` stays as a thin client/shim for local use | Decision recorded in Decisions log (D-3): keep as optional local stdio + REST bridge; local `server.mjs` also serves `/mcp`. |
| R-7 | `[~]` | Automated MCP smoke test (spawn or HTTP client): initialize, tools/list, publish, list, revoke, 401 case, >300 KB rejection | `npm test` runs 15 tests green locally (hosted handler, official MCP client legacy + auto, Vercel pre-parsed body, local stdio, local `/mcp`, auth/visibility/gallery/expiry). Pending: CI workflow (repo has no `.github/` yet). |

## Phase 2 — Accounts, visibility, sharing (5/7)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| A-1 | `[~]` | Add sign-in to the web app using Supabase Auth (email magic link or OAuth provider) | Implemented browser magic-link + PKCE flow (`/api/config`, `/auth/v1/otp`, `/auth/v1/token?grant_type=pkce` with `auth_code`/`code_verifier`, session refresh, signed-out landing gate, sidebar user/sign-out). Pending live Supabase redirect URL allowlist + `SUPABASE_ANON_KEY` env + smoke check. |
| A-2 | `[x]` | Add `visibility` to prototypes: `private`, `workspace`, `public_link` (default chosen in D-2) + optional `expires_at` | Added migration (`20261223120000_add_visibility_and_rls.sql`), schema constraint/backfill, API/MCP validation, default `private`, future ISO-8601 expiry, and read filtering; covered by mock Supabase tests (pending migration apply on live project). |
| A-3 | `[~]` | Introduce workspace/team membership table (or explicitly single-owner + viewers) and RLS policies for direct Supabase access | D-2 chosen: single owner + signed-in viewers, no membership table. RLS policies added for anon `public_link`, authenticated `workspace`, and owner rows (tokens remain server-only). Pending applying migration to Supabase and verifying PostgREST policies live. |
| A-4 | `[x]` | Gallery loads the signed-in user's + shared prototypes from the session, not from a pasted `sessionStorage` token | `api/gallery.mjs` returns `{mine, shared}` for bearer session/token; app sends session access token and loads real gallery (local mode falls back to `/api/prototypes`); tests cover scoping and shared visibility. |
| A-5 | `[x]` | Replace static "Shared with me" cards with real shared data, or remove the filter until it is real | Removed all four static demo plates, `DEMOS` data/wiring, and `demo-contact.js` loading; gallery renders only real owned/shared prototypes. |
| A-6 | `[x]` | Public `/p/:id` honors visibility: serves `public_link` and `workspace` (for members) only; revoked/expired/private → friendly not-found, not leaked metadata | `getPublicPrototype` enforces owner-only private, signed-in workspace, public_link anyone, active+unexpired; `/p/:id` sends session bearer when signed in, shows sign-in gate for workspace links to signed-out visitors, and 404s/not-found without metadata leaks. |
| A-7 | `[x]` | Let the MCP publish tool set visibility/share options; default must not expose prototypes publicly without consent | `publish_prototype` accepts `visibility` enum + optional `expiresAt`, defaults to `private`, warns to ask before wider sharing, and returns visibility-specific link text; review rail adds visibility/expiry controls defaulting to private. |

## Phase 3 — Tool lifecycle & MCP quality (0/8)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| T-1 | `[ ]` | `update_prototype(id, html?, title?, …)` keeps the same review URL and records versions | Re-publishing from Codex updates the existing link; gallery shows one card, not duplicates |
| T-2 | `[ ]` | Add `get_prototype(id)` (metadata + optionally HTML) | Codex can inspect a prototype before updating it |
| T-3 | `[ ]` | Add tool annotations: `list`/`get` read-only, `revoke` destructive, publish/update non-destructive; add `outputSchema` for every tool's structured content | Live `tools/list` shows annotations + schemas; Codex renders structured results |
| T-4 | `[ ]` | Clean error mapping: validation/size errors return the real reason with `isError: true`; only connection/auth failures mention token/URL config | Oversized HTML reports the 300 KB rule and suggested fix, not "check SHOWSPACE_API_TOKEN" |
| T-5 | `[ ]` | Idempotency: accept a client key or dedupe identical title+html within a short window so retries don't create duplicates | Same payload retried twice yields one prototype |
| T-6 | `[ ]` | Paginate `list_prototypes` (limit/cursor) and cap response size | >100 prototypes list correctly |
| T-7 | `[ ]` | Tighten tool descriptions into an explicit workflow prompt (when to publish, name/description fields, tell the user the link, don't publish sensitive data) | Fresh Codex session publishes correctly without extra user coaching |
| T-8 | `[ ]` | Optional: MCP resource/template for a prototype preview URL or screenshot widget so Codex output references the ShowSpace artifact | Out of critical path — schedule after T-1..T-7 if time allows |

## Phase 4 — Assets, payloads, limits (0/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| S-1 | `[ ]` | Move HTML out of the Postgres row into Supabase Storage (private bucket, served through API or signed URL); DB keeps metadata + storage key | DB rows shrink; viewer still renders identically; revocation deletes/blocks object access |
| S-2 | `[ ]` | Raise or remove the 300 KB single-file limit, or add an asset upload path (extra images/fonts/files via signed upload or multipart in the MCP tool) | A realistic prototype with 2–3 screenshots publishes successfully |
| S-3 | `[ ]` | Generate/serve thumbnails or screenshots for gallery cards instead of placeholder tiles | Gallery card shows real prototype preview |
| S-4 | `[ ]` | Per-user quotas + API rate limits (publish rate, storage bytes) with 429 responses | Burst test gets 429, not unbounded rows |
| S-5 | `[ ]` | Background cleanup for expired/revoked prototypes and orphaned assets | Expired prototype data is removed on schedule; `/p/:id` stays 404 |

## Phase 5 — Polish & operations (0/5)

| ID | Status | Task | Acceptance criteria |
| --- | --- | --- | --- |
| O-1 | `[ ]` | Token management UI: list, label, revoke, last-used timestamp, optional expiry/scopes | Owner can revoke a Codex token from the app; next MCP call gets 401 |
| O-2 | `[ ]` | Audit trail for publish/update/revoke (who, when, prototype id, via OAuth or token) | Rows visible in Supabase; usable for debugging |
| O-3 | `[ ]` | Basic observability: structured error logs for API + MCP routes; health endpoint `/api/health` on hosted build | Failed MCP calls are diagnosable from logs without leaking tokens |
| O-4 | `[ ]` | Consolidate duplicate validation (local `server.mjs`, `lib/prototype-store.mjs`, MCP zod schemas) into one shared module + unit tests | Single source of truth for title/project/description/html rules |
| O-5 | `[ ]` | Rewrite README for the final model (remote MCP, auth, visibility, limits, local dev) and delete stale manual steps | New contributor can follow README end to end |

## Decisions & open questions

| ID | Question | Options | Decision | Date |
| --- | --- | --- | --- | --- |
| D-1 | Auth first vs endpoint first | (a) `/mcp` with personal tokens first, OAuth second; (b) OAuth first | **(a)** — shipped remote `/mcp` with `ss_live_` bearer tokens first (R-1/R-3); OAuth split into R-2a..R-2e. Codex 0.179 accepts remote `url`, `http_headers`, and `codex mcp login` with DCR/CIMD. | 2026-12-23 |
| D-2 | Sharing model | (a) single owner + public link + signed-in viewers; (b) workspaces/teams with roles | **(a)** — single owner + signed-in viewers; no workspace/membership table. `private` = owner only; `workspace` = any signed-in ShowSpace user; `public_link` = anyone with the link. | 2026-12-23 |
| D-3 | Local `npm start` mode | (a) keep with parity; (b) dev-only, hosted is default; (c) drop | **(a)** — keep as optional local/dev mode: local server serves `/mcp` and `DELETE /api/prototypes/:id`; hosted is the documented default; stdio stays as an optional local bridge. | 2026-12-23 |
| D-4 | Prototype payload approach | (a) Storage + larger single file; (b) Storage + asset API; (c) keep 300 KB inline | Pending | — |
| D-5 | Default prototype visibility | (a) private to owner; (b) public link immediately | **(a)** — new prototypes default `private`; migration backfills existing rows to `public_link` so previously shared review links keep working. | 2026-12-23 |
| D-6 | Browser auth mechanism for hosted UI | (a) Supabase Auth magic link PKCE directly from browser using public config; (b) server-side OAuth callback; (c) proxy all auth through Vercel | **(a)** — browser talks to Supabase Auth with URL + anon/publishable key from `/api/config`, exchanges PKCE code (`auth_code` + `code_verifier`), stores session and sends access token as Bearer; server verifies via `/auth/v1/user`. | 2026-12-23 |

## Risks / notes

- **OAuth scope creep:** Supabase Auth can act as the identity provider, but MCP OAuth needs its own protected-resource + authorization-server metadata and dynamic client registration. If that blocks progress, ship R-1 + R-3 first (remote endpoint + personal token) and track OAuth separately as R-2a.
- **Codex client support:** confirm the installed Codex desktop build supports remote Streamable-HTTP MCP and OAuth login before committing to that UX (see D-1).
- **Existing links:** changing `visibility` defaults must not break already-published `/p/:id` links or existing `ss_live_` tokens.
- **Migration safety:** all DB changes go through new timestamped SQL files in `supabase/migrations/`, never edits to the original migration.
- **No regression in preview isolation:** keep prototype rendering in the `sandbox="allow-scripts"` iframe with no same-origin; never serve stored HTML as a top-level document on the ShowSpace origin.

## Progress summary

| Phase | Done | Total |
| --- | --- | --- |
| 0 — Security & hygiene | 3 | 5 |
| 1 — Remote MCP + auth | 4 | 11 |
| 2 — Accounts & sharing | 5 | 7 |
| 3 — Tool lifecycle | 0 | 8 |
| 4 — Assets & limits | 0 | 5 |
| 5 — Polish & ops | 0 | 5 |
| **Total** | **12** | **41** |

Phase 0 notes: P0-1 blocked on confirming key rotation; P0-3 secret guard still open. Phase 1 notes: R-1 pending deploy smoke check of live `/mcp`; R-7 in progress pending CI workflow; R-2a..R-2e open. Phase 2 notes: A-1 pending live Supabase redirect URL allowlist/env; A-3 pending applying visibility/RLS migration to Supabase and verifying PostgREST policies; host env needs `SUPABASE_ANON_KEY`; tests use mock Supabase (15 green).

## Revision log

- **v0.3 — 2026-12-23** — Implemented Phase 2 in the working tree: visibility/expiry migration with backfill + RLS (`20261223120000_add_visibility_and_rls.sql`), `/api/config` and `/api/gallery`, session/token auth in `lib/prototype-store.mjs`, visibility-aware `/p/:id` and MCP publish options defaulting to private, browser magic-link PKCE auth + signed-out gate + real gallery, removal of static demo plates, visibility/expiry UI, mock Supabase session/filter support, and 15 green tests. Recorded D-2, D-5, D-6; marked A-2/A-4/A-5/A-6/A-7 done, A-1/A-3 in progress pending live Supabase configuration/RLS verification.
- **v0.2 — 2026-12-23** — Implemented Phase 1 remote `/mcp` endpoint (`api/mcp.mjs`, `lib/mcp-tools.mjs`, `lib/mcp-http.mjs`, `lib/node-http-adapter.mjs`, `/mcp` rewrite in `vercel.json`), local `/mcp` + `DELETE` parity in `server.mjs`, rewritten Connect dialog/README; added `tests/` suite with mock Supabase (11 tests green, incl. official MCP client legacy + auto negotiation). Split R-2 into R-2a..R-2e; recorded D-1 and D-3; updated Phase 0/1 statuses. P0-1 still unverified (rotation), P0-3 still open; live `/mcp` smoke check pending deploy.
- **v0.1 — 2026-12-23** — Initial plan created from the audit of `codex/hosted-publishing` @ `98eaef9`; baseline verified against local stdio MCP probe and the live Vercel deployment.
