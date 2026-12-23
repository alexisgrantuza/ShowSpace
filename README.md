# ShowSpace

A standalone prototype review space. Connect Codex through MCP, publish a self-contained HTML prototype from the current project, and review it in ShowSpace.

The bundled `prototypes/contact-company-details.html` is a real Moonbreak mobile design-review prototype (Contact / Company, Centered / Compact, Current vs Prototype, Full page) built in Codex as a self-contained single-file HTML page. It is not preloaded into the gallery.

## Run locally

Use Node.js 20 or later. From PowerShell, run:

    cd C:\Users\Admin\.codex\worktrees\ShowSpace
    npm install
    npm start

Open http://localhost:4173 in a browser. Published prototypes are stored under `data/prototypes/` on this computer. Local mode needs no sign-in and uses its own file store; it is intended for optional local development.

## Sign in and visibility

Hosted ShowSpace uses Supabase Auth email magic links (PKCE). A signed-out visitor sees the landing/sign-in screen or a shared review link; a signed-in user sees their gallery, containing their own prototypes and workspace prototypes shared by other signed-in ShowSpace users.

New prototypes start **private**:

| Visibility | Who can open the review link |
| --- | --- |
| `private` (default) | Only the owner, signed in to ShowSpace |
| `workspace` | Any signed-in ShowSpace user |
| `public_link` | Anyone with the link, without an account |

An optional `expiresAt` timestamp turns off the link after that time. Revoked and expired prototypes return 404. In the review dialog you can choose visibility and expiration before publishing; Codex can pass the same options to `publish_prototype` (private is the default, and wider sharing should be requested by the user).

## Connect Codex

Codex connects to ShowSpace over the remote MCP endpoint at `/mcp` (Streamable HTTP). No local MCP script or `npm install` is needed for the hosted site.

### Hosted ShowSpace

1. Sign in to the hosted ShowSpace site with your email magic link and open **Connect Codex**. Until MCP OAuth is available, create a personal ShowSpace API token (see "Create a Codex API token" below), paste it into the Connect panel, and copy the generated config. (The panel can save the token for the current browser tab only to generate the config.)
2. Add the copied entry to `%USERPROFILE%\.codex\config.toml` and restart Codex:

       [mcp_servers.showspace]
       url = "https://showspace-two.vercel.app/mcp"
       http_headers = { Authorization = "Bearer ss_live_…" }

   To keep the token out of the config file, use `bearer_token_env_var = "SHOWSPACE_API_TOKEN"` instead of `http_headers` and set that environment variable before starting Codex. From the Codex CLI you can also register the server with:

       codex mcp add showspace --url https://showspace-two.vercel.app/mcp --bearer-token-env-var SHOWSPACE_API_TOKEN

3. Open the project you want Codex to prototype and ask it to create a self-contained HTML prototype and publish it to ShowSpace.
4. Codex uses `publish_prototype` to save a prototype and return a review URL, `list_prototypes` to see what the connected token already published, and `revoke_prototype` to turn off a review link. `publish_prototype` accepts optional `visibility` (`private`, `workspace`, or `public_link`, default `private`) and `expiresAt` (ISO-8601 future timestamp).

The MCP tool sends the HTML Codex creates to ShowSpace. It does not read or upload project files itself.

### Local ShowSpace (optional)

1. Keep ShowSpace running with `npm start`.
2. Open `http://127.0.0.1:4173`, click **Connect Codex**, and copy the generated config. Local ShowSpace needs no token and exposes the same `/mcp` Streamable HTTP endpoint:

       [mcp_servers.showspace]
       url = "http://127.0.0.1:4173/mcp"

3. Alternatively, use the stdio bridge if you prefer a local process:

       [mcp_servers.showspace]
       command = "node"
       args = ["C:/path/to/ShowSpace/mcp-server.mjs"]
       env = { SHOWSPACE_API_URL = "http://127.0.0.1:4173/api/prototypes" }

Local prototypes are stored in `data/prototypes/` and the server binds only to `127.0.0.1`. The hosted API accepts either a signed-in Supabase session token or a ShowSpace API token and never accepts the Supabase secret or service role key from the browser or MCP client.

## Files

- `api/prototypes/` — hosted Vercel API functions for authenticated publishing, gallery listing, and visibility-aware review links.
- `api/config.mjs` — public Supabase URL + anon/publishable key for browser Auth (never the secret key).
- `api/gallery.mjs` — authenticated `{ mine, shared }` gallery data.
- `api/mcp.mjs` — hosted Streamable HTTP MCP endpoint, rewritten from `/mcp`.
- `lib/prototype-store.mjs` — server-only Supabase REST access, session/token auth, validation, visibility, and expiry filtering.
- `lib/mcp-tools.mjs` — shared MCP tool definitions used by the hosted `/mcp` endpoint and the stdio server.
- `lib/mcp-http.mjs` — builds the authenticated, owner-scoped MCP server for each hosted request.
- `lib/node-http-adapter.mjs` — Node request/response bridge for the web-standard MCP handler.
- `tests/` — `node --test` coverage for hosted `/mcp`, auth, visibility, expiry, gallery, config, and the local server (`npm test`, 15 tests).
- `supabase/migrations/` — RLS-protected ShowSpace schema plus the Phase 2 visibility migration.
- `scripts/create-api-token.mjs` — one-time personal MCP token creation.
- `index.html` — ShowSpace workspace shell, sign-in gate, real gallery grid, review dialog, sharing options, and sharing sheet.
- `styles.css` — design tokens, light and dark themes, live thumbnails, dialogs, auth gate, visibility controls, and responsive layout.
- `app.js` — magic-link PKCE sign-in, session refresh, gallery loading, uploads, MCP connection help, publishing with visibility/expiry, preview dialog, and keyboard/focus handling.
- `server.mjs` — local static app server, local prototype API, `/api/config`, `/api/gallery`, and local `/mcp` endpoint (supports `SHOWSPACE_DATA_DIR` for tests).
- `mcp-server.mjs` — optional stdio MCP bridge for local ShowSpace.
- `package.json` — Node scripts and the official MCP server SDK dependencies.
- `prototypes/contact-company-details.html` — the bundled standalone prototype file you can upload through ShowSpace.

## Limits

- Accepts one .html or .htm file up to 300 KB.
- Include CSS and JavaScript inside the HTML file. Multi-file bundles and ZIP uploads are not included yet.
- Prototype HTML is limited to 300 KB. New prototypes are private by default; only widen visibility when the content is approved for the intended audience. Do not publish private source or customer data.
- Local links use `localhost`, so they work only on the computer running ShowSpace. A reviewer on another device needs a public HTTPS deployment.
- The local `npm start` server stores data in files and binds only to `127.0.0.1`. The Vercel API functions use Supabase when deployed with server environment variables.
- The preview iframe is sandboxed (`allow-scripts` only) away from the ShowSpace page.

## Bundled prototype

- `prototypes/contact-company-details.html` opens offline in any modern browser and can be uploaded through ShowSpace.
- The browser share-link fragment from the original static prototype remains readable for existing links (`#showspace=...`), while new review links use `/p/:id` backed by the ShowSpace API.

## Supabase-backed hosting

ShowSpace stores prototypes in `showspace_prototypes` and hashed personal MCP API tokens in `showspace_api_tokens`. Both tables have RLS enabled. `/p/:id` serves active, unexpired prototypes according to `visibility` and the viewer's session: `public_link` for anyone, `workspace` for signed-in users, and `private` only for the owner. The migration from Phase 2 adds the visibility column, backfills existing prototypes to `public_link` so already-shared links keep working, and adds read policies. Direct `anon`/`authenticated` grants on API tokens remain revoked.

### Prepare a Supabase project

Use a **separate Supabase project for ShowSpace**. Do not reuse Moonbreak CRM's database. In the Supabase SQL editor, run the migrations in order:

1. `supabase/migrations/20261222125400_create_showspace_tables.sql`
2. `supabase/migrations/20261223120000_add_visibility_and_rls.sql`

Create or invite the owner account in Supabase Auth (email magic links) and copy that user's UUID from the Auth user list. In Supabase Auth URL configuration, set the Site URL to the hosted origin and add redirect URLs for the hosted site (for example `https://showspace-two.vercel.app/**`) and, if desired, `http://localhost:4173/**`. Enable the Email provider for magic links.

Set these server environment variables in the Vercel project for Preview and Production:

- `SUPABASE_URL` — the ShowSpace project's URL.
- `SUPABASE_ANON_KEY` — the public anon/publishable key, used by `/api/config` for browser Auth and token verification. It is safe for browsers but must still come from server env.
- `SUPABASE_SECRET_KEY` — the server-only `sb_secret_…` key. Never add it to HTML, browser JavaScript, Codex config, or a shared prototype. The legacy `SUPABASE_SERVICE_ROLE_KEY` name is also accepted for older JWT-style keys.
- `SHOWSPACE_PUBLIC_URL` — optional production HTTPS origin. Preview links use the deployment request host.

Connect the `appquant/ShowSpace` repository to Vercel with the project root at the repository root. The static site is served from the root and API functions are under `api/`. Keep Production tracking `main`; feature branches should get Preview deployments.

### Create a Codex API token

In PowerShell, set the Supabase URL and secret key in the current shell, then mint a token for the creator's Auth UUID:

```powershell
$env:SUPABASE_URL = "https://your-project-ref.supabase.co"
$env:SUPABASE_SECRET_KEY = "<server-only sb_secret_ key>"
npm run create-token -- "<auth-user-uuid>" "Codex desktop"
```

The command prints a token once and stores only its hash in Supabase. Add the token to the Codex MCP config as `SHOWSPACE_API_TOKEN`; paste it into ShowSpace's Connect Codex panel to generate the config. You can revoke an individual prototype link with the MCP `revoke_prototype` tool. To revoke a Codex API token, use its printed ID in Supabase:

```sql
update public.showspace_api_tokens
set revoked_at = now()
where id = '<token-id>' and revoked_at is null;
```

The local `npm start` server continues to use its file store and does not connect to Supabase. Hosted persistence and sign-in can only be exercised after both migrations are applied and the Vercel environment variables are set.
