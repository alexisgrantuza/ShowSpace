# ShowSpace

A standalone prototype review space. Connect Codex through MCP, publish a self-contained HTML prototype from the current project, and review it in ShowSpace with explicit visibility controls.

The hosted model is the default: a user creates a ShowSpace account or signs in with email and password (open sign-up, with no email link or SMTP sender required), adds the ShowSpace MCP **Server URL** in Codex with **Authentication: OAuth**, approves access in the browser, and asks Codex to publish a prototype. No personal token needs to be copied for the normal path; personal API tokens remain an **Advanced** fallback. New prototypes are private until their owner shares them.

The bundled `prototypes/contact-company-details.html` is a real Moonbreak mobile design-review prototype (Contact / Company, Centered / Compact, Current vs Prototype, Full page) built in Codex as a self-contained single-file HTML page. It is not preloaded into the gallery.

## Connect Codex (hosted ShowSpace)

Hosted ShowSpace is deployed at `https://showspace-two.vercel.app`. Codex talks to the remote MCP endpoint at `/mcp` over Streamable HTTP; no local script or `npm install` is needed for the hosted path.

1. Sign in to ShowSpace with your email and password (or choose **Create account**) and open **Connect Codex**.
2. In Codex, open settings and choose **Add custom MCP server**. Set the **Server URL** to `https://showspace-two.vercel.app/mcp` (use **Copy URL** in the Connect dialog) and keep **Authentication** set to **OAuth**.
3. Codex opens a browser window on ShowSpace. Sign in if needed, check the client name and redirect URI, then choose **Allow access**. ShowSpace returns a one-time authorization code to Codex, which exchanges it (with PKCE) for a revocable MCP access token.
4. Open the project you want Codex to prototype and ask it to create a self-contained HTML prototype and publish it to ShowSpace.
5. Codex uses the ShowSpace MCP tools to publish, update, inspect, list, and revoke prototypes. Tell it the review URL it returns.

Approved OAuth connections appear in the Connect Codex dialog under **Advanced** alongside personal tokens; **Revoke** takes effect immediately, revokes the grant and all its access/refresh tokens, and the next MCP call returns 401. OAuth access tokens last 1 hour and refresh tokens last 30 days (rotated on every refresh, reuse rejected).

#### Advanced fallback: personal API token

Clients that do not support OAuth (or scripts) can still use a personal `ss_live_…` bearer token:

1. Open **Connect Codex → Advanced** and create a token with a label (for example `Codex laptop`) and an optional expiration. The token is shown once; copy it before closing the dialog. ShowSpace stores only its SHA-256 hash.
2. Copy the generated Codex config into `%USERPROFILE%\.codex\config.toml` and restart Codex:

       [mcp_servers.showspace]
       url = "https://showspace-two.vercel.app/mcp"
       http_headers = { Authorization = "Bearer ss_live_…" }

   To keep the token out of the config file, use `bearer_token_env_var = "SHOWSPACE_API_TOKEN"` instead of `http_headers` and set that environment variable before starting Codex. From the Codex CLI you can also register the server with:

       codex mcp add showspace --url https://showspace-two.vercel.app/mcp --bearer-token-env-var SHOWSPACE_API_TOKEN

Tokens and OAuth grants can be listed, labeled, expired, and revoked from the same Connect Codex dialog; **Revoke** takes effect immediately and the next MCP call with that token returns 401. The panel also keeps a manual paste fallback for an existing token in the current browser tab only.

### MCP OAuth endpoints

ShowSpace is its own OAuth 2.1 authorization server for the `/mcp` resource; Supabase Auth stays the sign-in identity and the browser hands the signed-in session to ShowSpace only when you click **Allow access**.

| Endpoint | Purpose |
| --- | --- |
| `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | RFC 9728 protected-resource metadata (`resource`, `authorization_servers`, `scopes_supported: ["mcp:tools"]`). |
| `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` | RFC 8414 authorization-server metadata (`issuer`, authorization/token/registration endpoints, `S256` PKCE, public clients `none`). |
| `POST /api/oauth/register` | Dynamic client registration (RFC 7591) for public clients (`ss_client_…`); HTTPS or loopback-HTTP redirect URIs only, no fragments or userinfo. HTTPS `client_id` metadata documents (CIMD) are also resolved with a 5s timeout and 64 KB cap. Unauthenticated registrations are capped globally per hour (`SHOWSPACE_OAUTH_REGISTRATIONS_PER_HOUR`, default 120) and the endpoint returns `429 temporarily_unavailable` with `retry-after` when the cap is reached. |
| `GET /oauth/authorize` (page) | Consent screen showing client name, redirect URI, and scope, with **Allow access** / **Deny**. |
| `POST /api/oauth/authorize` | Session-only consent decision; issues a one-time 5-minute `ss_code_…` authorization code (hashed at rest) and redirects to the registered `redirect_uri` with `state`. |
| `POST /api/oauth/token` | Form-urlencoded or JSON token endpoint; exchanges an authorization code with PKCE `S256` for `ss_oauth_…` access (1 hour) + `ss_refresh_…` refresh (30 days) tokens, and rotates refresh tokens. |

`/mcp` 401 responses include `WWW-Authenticate: Bearer realm="showspace", resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="mcp:tools"` (plus `error="invalid_token"` when a bad token was supplied), so Codex can discover the flow from the Server URL alone.

### MCP tools

| Tool | What it does |
| --- | --- |
| `publish_prototype` | Publish a complete self-contained HTML prototype and return its stable review URL. Accepts `title`, optional `project`/`description`, `html`, optional `visibility` (default `private`), `expiresAt`, and `idempotencyKey`. |
| `update_prototype` | Update an existing prototype by `id` while keeping the same review URL. Supplying changed `html` creates a new version; metadata-only updates do not bump the version. `expiresAt: null` removes an expiration. |
| `get_prototype` | Read metadata for one owned prototype. Pass `includeHtml: true` to retrieve the current HTML document. |
| `list_prototypes` | List active owned prototypes newest first with `limit` (1–100, default 50) and opaque `cursor`/`nextCursor` pagination. |
| `revoke_prototype` | Revoke an owned prototype immediately; its review link returns 404 and cleanup purges its rows and Storage objects. |

Every tool publishes an output schema for structured results. Tools carry annotations (`list`/`get` read-only, `revoke` destructive, `publish`/`update` non-destructive), and the server exposes an optional resource template `showspace://prototypes/{id}`. Errors from validation, size limits, quotas, rate limits, and not-found are returned with `isError: true` and their real reason; only connection and auth failures mention the MCP URL/token configuration.

The MCP tool sends only the HTML Codex creates to ShowSpace. It does not read or upload project files itself.

### Visibility and links

New prototypes start **private**:

| Visibility | Who can open the review link |
| --- | --- |
| `private` (default) | Only the owner, signed in to ShowSpace |
| `workspace` | Any signed-in ShowSpace user; appears in their "Shared with me" gallery |
| `public_link` | Anyone with the link, without an account |

An optional `expiresAt` timestamp turns off the link after that time. Revoked and expired prototypes return 404. In the review dialog you can choose visibility and expiration before publishing; Codex can pass the same options to `publish_prototype` (private is the default, and wider sharing should be requested by the user).

The gallery shows real previews fetched lazily per signed-in viewer; only cards visible near the viewport load their HTML. Prototype previews always render in an iframe sandboxed with `allow-scripts` only (no `allow-same-origin`) and `referrerpolicy="no-referrer"`. Existing `#showspace=` fragment links continue to open as before, and `/p/:id` remains the review route.

## Limits, quotas, and retries

- One self-contained `.html` or `.htm` file up to **2 MB** (2,097,152 bytes); include CSS and JavaScript inside the file. Multi-file bundles, ZIP uploads, and a separate asset API are not included.
- HTML is stored in a private Supabase Storage bucket (`showspace-prototypes`) under `<owner_id>/<prototype_id>/v<version>.html`; database rows keep metadata, hashes, byte counts, and version numbers. Legacy inline-HTML rows remain readable until migrated.
- Per-user quotas and rate limits return HTTP 429 with a `code` (`quota_exceeded`, `storage_quota_exceeded`, `rate_limited`) and `retry-after` for rate limits:
  - 100 active prototypes per user (`SHOWSPACE_MAX_PROTOTYPES`)
  - 100 MB of active prototype HTML per user, including retained HTML versions (`SHOWSPACE_STORAGE_QUOTA_BYTES`)
  - 20 prototype writes per minute (`SHOWSPACE_RATE_LIMIT_WRITES`)
- Updating a prototype's HTML keeps earlier versions in the private bucket for history, and every retained version counts toward the storage quota. Revoking a prototype frees its quota immediately; the scheduled cleanup later deletes its rows and Storage objects.
- Repeating an identical `title` + `html` + `visibility` within a short window returns the existing active prototype instead of creating a duplicate. Clients can also pass an explicit `idempotencyKey` to make retries safe.
- `list_prototypes` is paginated to keep tool responses bounded (max 100 per page).
- New prototypes default to private; only widen visibility when the content is approved for the intended audience. Do not publish private source, secrets, or customer data.
- Local `npm start` links use `localhost` and work only on the computer running ShowSpace. A reviewer on another device needs a public HTTPS deployment.

## Run locally (optional)

Use Node.js 20 or later. From the repository root in PowerShell:

    npm install
    npm start

Open `http://localhost:4173` in a browser. Local mode needs no sign-in and uses its own file store under `data/prototypes/`; the server binds to `127.0.0.1` only. It is intended for optional local development, with API parity for create/list/get/update/delete, 2 MB validation, visibility/expiry metadata, pagination, and the local `/mcp` endpoint.

To connect Codex to local ShowSpace, open `http://127.0.0.1:4173`, click **Connect Codex**, and copy the generated config. Local ShowSpace needs no token:

    [mcp_servers.showspace]
    url = "http://127.0.0.1:4173/mcp"

Alternatively, use the stdio bridge if you prefer a local process:

    [mcp_servers.showspace]
    command = "node"
    args = ["C:/path/to/ShowSpace/mcp-server.mjs"]
    env = { SHOWSPACE_API_URL = "http://127.0.0.1:4173/api/prototypes" }

The remote endpoint for a local deployment can be pointed at hosted ShowSpace by setting `SHOWSPACE_API_URL` and `SHOWSPACE_API_TOKEN` for the stdio bridge.

## Supabase-backed hosting

ShowSpace stores prototype metadata, versions, hashed API tokens, hashed OAuth clients/codes/tokens/grants, audit events, and usage events in Supabase Postgres, and prototype HTML in a private Supabase Storage bucket. Prototype reads and writes go through the ShowSpace API, which enforces visibility, ownership, expiration, and revocation server-side. Operational and OAuth tables (`showspace_prototype_versions`, `showspace_audit_log`, `showspace_usage_events`, `showspace_oauth_clients`, `showspace_oauth_grants`, `showspace_oauth_codes`, `showspace_oauth_tokens`) are server-only with RLS enabled and no `anon`/`authenticated` grants; the hardening migration also revokes direct `anon`/`authenticated` access to `showspace_prototypes` and removes the old PostgREST read policies, so the public anon key cannot bypass `/p/:id` access rules. `/p/:id` serves active, unexpired prototypes according to `visibility` and the viewer's session.

### Prepare a Supabase project

Use a **separate Supabase project for ShowSpace**. Do not reuse another product's database. In the Supabase SQL editor, run the migrations in order:

1. `supabase/migrations/20261222125400_create_showspace_tables.sql`
2. `supabase/migrations/20261223120000_add_visibility_and_rls.sql`
3. `supabase/migrations/20261223150000_storage_versions_ops.sql` — adds Storage/version/quota columns, operational tables, and creates the private `showspace-prototypes` bucket (2 MB per object, `text/html`).
4. `supabase/migrations/20261224000000_mcp_oauth.sql` — adds the OAuth client, grant, code, and token tables (hashed at rest, server-only) and extends the audit actor type with `oauth`.
5. `supabase/migrations/20261224010000_production_hardening.sql` — revokes direct `anon`/`authenticated` PostgREST access to prototype rows and drops the old read policies (all reads now go through the ShowSpace API); adds OAuth cleanup indexes.

Configure Supabase Auth for production:

- **Site URL:** the hosted HTTPS origin, for example `https://showspace-two.vercel.app`.
- **Redirect URLs:** the hosted origin plus its callback paths (for example `https://showspace-two.vercel.app/**`), and `http://localhost:4173/**` only if you use local mode. Password sign-in does not redirect, but keep these for future OAuth or email flows.
- **Email provider:** enabled, with **Confirm email turned off**, and anonymous sign-ins off. With Confirm email off, Supabase creates the password account and returns a session immediately without sending any email, so **no custom SMTP server, sender domain, or Resend subscription is needed**. If Confirm email stays on, Supabase tries to send a confirmation message through its built-in sender and open sign-up for external users will not complete.
- **Password sign-in:** new users choose their own password when they create an account (at least 8 characters in the ShowSpace form). Existing magic-link accounts have no password until one is set with `set-password` below.

Then decide whether ShowSpace is open to anyone or invite-only:

- **Open signup (default):** anyone can create a ShowSpace account with an email and password. Email addresses are not verified in this mode. **`workspace` visibility means any signed-in ShowSpace account globally**, not a private team, so treat `workspace` as "anyone who can create an account" and use `private` or explicit `public_link` when that is not intended. Consider enabling Supabase CAPTCHA / bot protection if public sign-up attracts abuse.
- **Invite-only:** turn off "Allow new users to sign up" in Supabase Auth (Authentication → Providers → Email). Existing password accounts can still sign in; create or invite accounts yourself or set their passwords.

#### Set a password without email (owner / existing accounts)

Existing magic-link accounts, including the owner, have no password. To set or reset one without sending email, run this from the repository root with the server environment variables in your local shell:

    $env:SUPABASE_URL = "https://your-project-ref.supabase.co"
    $env:SUPABASE_SECRET_KEY = "<server-only sb_secret_ key>"
    npm run set-password -- owner@example.com

The command prompts for the new password (or reads `SHOWSPACE_NEW_PASSWORD` for non-interactive use) and updates the Supabase Auth user directly through the admin API; no email is sent. Self-serve password reset is not available until an email sender is configured, so keep this command handy for forgotten passwords.

### Before other users sign in (production checklist)

1. **Rotate the Supabase secret key** if it was ever placed in `.env.example` or shared outside the server environment. Revoke the old key in Supabase, update `SUPABASE_SECRET_KEY` in Vercel Production and Preview, and redeploy. Confirm `https://showspace-two.vercel.app/api/health` still reports `storageConfigured: true`.
2. **Apply all five migrations above** in order, including `20261224010000_production_hardening.sql`, in the ShowSpace Supabase project.
3. **Turn off Confirm email** in Supabase Auth → Providers → Email so open sign-up needs no email sender; keep Email enabled and anonymous sign-ins off. No custom SMTP or Resend is needed. (Site URL / Redirect URLs are still used by future OAuth/email flows.)
4. **Set Auth Site URL and Redirect URLs** to the hosted HTTPS origin.
5. **Set a password for the owner** (and any other existing magic-link accounts) with `npm run set-password -- <email>`.
6. **Choose open signup or invite-only** and communicate the `workspace` visibility meaning (with open signup, any ShowSpace account can open workspace links).
7. **Set Vercel environment variables** for Production and Preview: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `SHOWSPACE_PUBLIC_URL`, `CRON_SECRET`. Optional overrides: `SHOWSPACE_MAX_PROTOTYPES`, `SHOWSPACE_STORAGE_QUOTA_BYTES`, `SHOWSPACE_RATE_LIMIT_WRITES`, `SHOWSPACE_OAUTH_REGISTRATIONS_PER_HOUR`.
8. **Redeploy** the branch containing the hardening migration, then verify with a second (non-owner) account: create an account with email/password and confirm the session starts immediately with no email sent, sign out and sign back in, confirm a private prototype is not visible/openable, share a `workspace` prototype and confirm it appears under **Shared with me**, connect Codex with OAuth, publish/update/revoke, and confirm the signed-out private `/p/:id` link returns the friendly not-found view.

Set these server environment variables in the Vercel project for Preview and Production (see `.env.example`):

- `SUPABASE_URL` — the ShowSpace project's URL.
- `SUPABASE_ANON_KEY` — the public anon/publishable key, used by `/api/config` for browser Auth and token verification. It is safe for browsers but still comes from server env.
- `SUPABASE_SECRET_KEY` — the server-only `sb_secret_…` key. Never add it to HTML, browser JavaScript, Codex config, or a shared prototype. The legacy `SUPABASE_SERVICE_ROLE_KEY` name is also accepted for older JWT-style keys.
- `SHOWSPACE_PUBLIC_URL` — optional production HTTPS origin. Used for review links and for OAuth issuer/endpoint/resource metadata; when unset, metadata falls back to the deployment request host.
- `CRON_SECRET` — a long random bearer secret for `/api/cleanup` and the Vercel cron in `vercel.json`. If unset, `/api/cleanup` returns 503.
- Optional overrides: `SHOWSPACE_MAX_PROTOTYPES`, `SHOWSPACE_STORAGE_QUOTA_BYTES`, `SHOWSPACE_RATE_LIMIT_WRITES`, `SHOWSPACE_OAUTH_REGISTRATIONS_PER_HOUR` (global OAuth client registrations per hour, default 120).

Connect the repository to Vercel with the project root at the repository root. The static site is served from the root, API functions are under `api/`, and `/mcp` is rewritten to `/api/mcp`. Keep Production tracking `main`; feature branches get Preview deployments. `vercel.json` also schedules `GET /api/cleanup` daily at 03:00 UTC.

### Create and revoke Codex API tokens

The normal path is the **Connect Codex** dialog: OAuth connections appear as `Client name (OAuth)` entries and personal tokens as regular entries. The signed-in session can list tokens/grants, create a labeled token (optionally with an expiry), show the token once, and revoke either kind; revoking an OAuth grant revokes the grant and all its access/refresh tokens. Token endpoints are session-only: an MCP token or OAuth access token cannot create, list, or revoke tokens (it receives 403). Each personal token records `last_used_at` on authentication; OAuth tokens and grants do too (throttled to once per minute).

A CLI fallback remains for bootstrapping or service use:

```powershell
$env:SUPABASE_URL = "https://your-project-ref.supabase.co"
$env:SUPABASE_SECRET_KEY = "<server-only sb_secret_ key>"
npm run create-token -- "<auth-user-uuid>" "Codex desktop"
```

The command prints the token once and stores only its hash. To revoke it manually in Supabase, set `revoked_at` on the `showspace_api_tokens` row, or use the Connect Codex dialog.

### Migrate legacy inline-HTML rows

New prototypes store HTML in the private Storage bucket. Prototypes created before the storage migration stay readable through the inline `html` fallback. To move them into Storage and record version rows:

```powershell
$env:SUPABASE_URL = "https://your-project-ref.supabase.co"
$env:SUPABASE_SECRET_KEY = "<server-only sb_secret_ key>"
npm run migrate-storage
```

The script is idempotent for rows already migrated and prints each migrated prototype ID.

### Operations

- `GET /api/health` — returns `{ ok, name, version, storageConfigured, authConfigured, time }` without secrets.
- `GET /api/cleanup` (or `POST`) with `Authorization: Bearer <CRON_SECRET>` — purges revoked and expired prototypes with their Storage objects and version rows, deletes orphaned Storage objects not referenced by any active prototype/version, removes rate-limit usage events older than 24 hours, and deletes expired/stale OAuth codes, tokens, and grants. It also removes unused OAuth clients older than 7 days that are not referenced by any grant or code (up to 1,000 per run). Vercel Cron invokes it with the `CRON_SECRET` bearer token.
- Audit events for `publish`, `update`, `revoke`, `token.create`, and `token.revoke` are written to `showspace_audit_log` with owner, actor type (`session`/`token`/`oauth`/`system`), actor id (the OAuth grant id for OAuth actors), prototype id, and metadata (OAuth events include `via: "oauth"`, `grantId`, `clientId`, and scope/resource where relevant).
- API and MCP routes emit single-line structured JSON warning/error logs to stderr with status, code, and path/tool only; headers, tokens, request bodies, and prototype HTML are never logged.

## Files

- `api/prototypes/` — hosted Vercel API functions for authenticated publishing, paginated listing, metadata/HTML retrieval, updates, and revocation.
- `api/oauth.mjs` — consolidated OAuth function (all public OAuth paths are rewritten here via `vercel.json` to stay within the 12-function Hobby limit): discovery metadata, dynamic client registration, consent/authorize, and token/refresh.
- `api/tokens/` — session-only API token list/create/revoke handlers (also lists and revokes OAuth grants).
- `api/config.mjs` — public Supabase URL + anon/publishable key for browser Auth (never the secret key).
- `api/gallery.mjs` — authenticated `{ mine, shared }` gallery data.
- `api/mcp.mjs` — hosted Streamable HTTP MCP endpoint, rewritten from `/mcp`, with OAuth bearer challenge metadata.
- `api/health.mjs` — health/configuration summary.
- `api/cleanup.mjs` — `CRON_SECRET`-protected cleanup endpoint used by Vercel Cron.
- `lib/oauth.mjs` — OAuth 2.1 authorization-server logic: metadata, client registration/CIMD, authorization validation, hashed codes, PKCE token exchange, refresh rotation, OAuth access-token authentication, grant listing/revocation, and cleanup.
- `lib/public-url.mjs` — shared public origin resolution (`SHOWSPACE_PUBLIC_URL` or request host).
- `lib/prototype-store.mjs` — server-only Supabase REST/Storage access, session/token/OAuth auth, validation, visibility/expiry, versions, dedupe/idempotency, quotas/rate limits, tokens and OAuth grants, audit, usage events, and cleanup.
- `lib/supabase.mjs` — minimal Supabase PostgREST, Auth, and Storage REST client.
- `lib/validation.mjs` — single source of truth for payload limits, validation, quotas, and rate-limit env overrides.
- `lib/mcp-tools.mjs` — shared MCP tool definitions (schemas, annotations, descriptions, resource template) used by hosted `/mcp` and stdio.
- `lib/mcp-http.mjs` — builds the authenticated, owner-scoped MCP server for each hosted request.
- `lib/observability.mjs` / `lib/api-response.mjs` / `lib/errors.mjs` — structured logging, JSON responses, API errors, and OAuth error serialization (`error`/`error_description`).
- `lib/node-http-adapter.mjs` — Node request/response bridge for the web-standard MCP handler.
- `server.mjs` — local static app server, local prototype API, `/api/config`, `/api/gallery`, `/api/health`, and local `/mcp` endpoint (supports `SHOWSPACE_DATA_DIR` for tests).
- `mcp-server.mjs` — optional stdio MCP bridge over the REST API.
- `app.js` — email/password sign-up and sign-in, session refresh, legacy PKCE callback support, OAuth consent gate with pending-request resume after sign-in, lazy real gallery previews, uploads, OAuth-first Connect dialog / token manager, publishing with visibility/expiry, review dialog, and keyboard/focus handling.
- `index.html` / `styles.css` — ShowSpace workspace shell, sign-in gate, OAuth consent gate, gallery grid, review dialog, sharing options, OAuth-first Connect dialog with Advanced token fallback, and sharing sheet.
- `tests/` — `node --test` coverage for hosted `/mcp`, OAuth discovery/registration/consent/PKCE/refresh/revocation/cleanup (including the DCR hourly cap and stale-client cleanup), auth/visibility/expiry, tokens, quotas/rate limits (including retained Storage versions), versions/updates, pagination, cleanup, validation, secret guard, password bootstrap script, local API, local `/mcp`, and stdio (`npm test` runs the secret guard plus 46 tests).
- `supabase/migrations/` — RLS-protected schema, visibility migration, Storage/version/operations migration, MCP OAuth migration, and production hardening migration (revokes direct prototype access + adds OAuth indexes).
- `scripts/check-secrets.mjs` — pretest/CI secret guard for tracked files.
- `scripts/create-api-token.mjs` — CLI fallback for minting a personal MCP token.
- `scripts/set-password.mjs` — sets or resets a Supabase Auth account password through the admin API without sending email.
- `scripts/migrate-html-to-storage.mjs` — one-time migration of legacy inline-HTML rows into Storage.
- `.github/workflows/ci.yml` — Node 20 CI running `npm ci` and `npm test`.
- `docs/mcp-saas-plan.md` — living implementation plan and decision log.
- `package.json` — Node scripts and the official MCP server SDK dependencies.
- `prototypes/contact-company-details.html` — the bundled standalone prototype file you can upload through ShowSpace.

## Tests and CI

Run all checks locally:

    npm test

`pretest` runs `scripts/check-secrets.mjs`, which fails if a tracked/untracked non-ignored file contains a real-looking `sb_secret_…` or `ss_live_…` literal (placeholders and docs are allowed). The test suite uses an in-memory mock of Supabase REST/Auth/Storage, so no live credentials are needed; OAuth coverage includes protected-resource/authorization-server metadata, CORS, DCR/CIMD validation, the global hourly DCR cap, session-only consent, PKCE code exchange, refresh rotation and reuse rejection, OAuth MCP scoping/audit, token-manager revocation, and cleanup of expired/stale rows plus unused clients. GitHub Actions runs the same command on Node 20 for every push and pull request.

## Bundled prototype

- `prototypes/contact-company-details.html` opens offline in any modern browser and can be uploaded through ShowSpace.
- The browser share-link fragment (`#showspace=...`) remains readable for existing links, while new review links use `/p/:id` backed by the ShowSpace API.
