# ShowSpace

A standalone prototype review space. Connect Codex through MCP, publish a self-contained HTML prototype from the current project, and review it in ShowSpace.

The "Contact and Company details" plate is the real Moonbreak mobile design-review prototype (Contact / Company, Centered / Compact, Current vs Prototype, Full page) built in Codex, bundled as a self-contained single-file HTML page.

## Run locally

Use Node.js 20 or later. From PowerShell, run:

    cd C:\Users\Admin\.codex\worktrees\ShowSpace
    npm install
    npm start

Open http://localhost:4173 in a browser. Published prototypes are stored under `data/prototypes/` on this computer.

## Connect Codex

Codex connects to ShowSpace over the remote MCP endpoint at `/mcp` (Streamable HTTP). No local MCP script or `npm install` is needed for the hosted site.

### Hosted ShowSpace (recommended)

1. Create a ShowSpace API token (see "Create a Codex API token" below).
2. Open the hosted ShowSpace site, click **Connect Codex**, paste the token, and copy the generated config.
3. Add the copied entry to `%USERPROFILE%\.codex\config.toml` and restart Codex:

       [mcp_servers.showspace]
       url = "https://showspace-two.vercel.app/mcp"
       http_headers = { Authorization = "Bearer ss_live_…" }

   To keep the token out of the config file, use `bearer_token_env_var = "SHOWSPACE_API_TOKEN"` instead of `http_headers` and set that environment variable before starting Codex. From the Codex CLI you can also register the server with:

       codex mcp add showspace --url https://showspace-two.vercel.app/mcp --bearer-token-env-var SHOWSPACE_API_TOKEN

4. Open the project you want Codex to prototype and ask it to create a self-contained HTML prototype and publish it to ShowSpace.
5. Codex uses `publish_prototype` to save a prototype and return a review URL, `list_prototypes` to see what the connected token already published, and `revoke_prototype` to turn off a review link.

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

Local prototypes are stored in `data/prototypes/` and the server binds only to `127.0.0.1`. The hosted API requires a ShowSpace API token and never accepts the Supabase secret or service role key from the browser or MCP client.

OAuth sign-in for the hosted MCP endpoint is planned; until then it accepts the same `ss_live_` API tokens as the REST API.

## Files

- `api/prototypes/` — hosted Vercel API functions for authenticated publishing and public review links.
- `api/mcp.mjs` — hosted Streamable HTTP MCP endpoint, rewritten from `/mcp`.
- `lib/prototype-store.mjs` — server-only Supabase REST access and validation.
- `lib/mcp-tools.mjs` — shared MCP tool definitions used by the hosted `/mcp` endpoint and the stdio server.
- `lib/mcp-http.mjs` — builds the authenticated, owner-scoped MCP server for each hosted request.
- `lib/node-http-adapter.mjs` — Node request/response bridge for the web-standard MCP handler.
- `tests/` — `node --test` coverage for the hosted `/mcp` endpoint and the local stdio server (`npm test`).
- `supabase/migrations/` — RLS-protected ShowSpace schema.
- `scripts/create-api-token.mjs` — one-time personal MCP token creation.
- `index.html` — ShowSpace workspace shell, prototype grid, review dialog, and sharing sheet.
- `styles.css` — design tokens, light and dark themes, miniature thumbnails, dialog, and responsive layout.
- `app.js` — gallery state, uploads, MCP connection help, published prototype loading, preview dialog, and keyboard/focus handling.
- `server.mjs` — local static app server, prototype storage API, and local `/mcp` endpoint (supports `SHOWSPACE_DATA_DIR` for tests).
- `mcp-server.mjs` — optional stdio MCP bridge for local ShowSpace.
- `package.json` — Node scripts and the official MCP server SDK dependencies.
- `demo-contact.js` — the bundled Contact and Company details prototype HTML (generated from `public/prototypes/contact-company-details` on the `codex/share-contact-company-prototype` branch, with its screenshots re-encoded as AVIF so a share link stays under the URL limit).
- `prototypes/contact-company-details.html` — the same prototype as a standalone file you can send directly or upload through ShowSpace.

## Limits

- Accepts one .html or .htm file up to 300 KB.
- Include CSS and JavaScript inside the HTML file. Multi-file bundles and ZIP uploads are not included yet.
- Prototype HTML is limited to 300 KB. Anyone who receives a published link can view it. Do not publish private source or customer data.
- Local links use `localhost`, so they work only on the computer running ShowSpace. A reviewer on another device needs a public HTTPS deployment.
- The local `npm start` server stores data in files and binds only to `127.0.0.1`. The Vercel API functions use Supabase when deployed with server environment variables.
- The preview iframe is sandboxed (`allow-scripts` only) away from the ShowSpace page.

## Bundled prototype

- `prototypes/contact-company-details.html` opens offline in any modern browser.
- The same Contact and Company details prototype is bundled in the gallery for review.

The browser share-link fragment from the original static prototype remains readable for existing links. New links are backed by the ShowSpace API.

## Supabase-backed hosting

The `codex/hosted-publishing` branch includes the first hosted persistence layer. It keeps the static ShowSpace interface and adds Vercel API functions backed by Supabase Postgres. Prototype HTML is stored in `showspace_prototypes`; private MCP API tokens are stored as SHA-256 hashes in `showspace_api_tokens`. Both tables have RLS enabled and direct `anon`/`authenticated` table grants revoked. Public review pages are served through the API only for active, unexpired prototype IDs.

### Prepare a Supabase project

Use a **separate Supabase project for ShowSpace**. Do not reuse Moonbreak CRM's database. In the Supabase SQL editor, run `supabase/migrations/20261222125400_create_showspace_tables.sql`. Create or invite the creator account in Supabase Auth, then copy that user's UUID from the Auth user list.

Set these server-only environment variables in the Vercel project for Preview and Production:

- `SUPABASE_URL` — the ShowSpace project's URL.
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

The command prints a token once and stores only its hash in Supabase. Add the token to the Codex MCP config as `SHOWSPACE_API_TOKEN`; paste it into ShowSpace's Connect Codex panel to load your prototype list and publish through the page. The browser keeps it in session storage for the current tab. You can revoke an individual prototype link with the MCP `revoke_prototype` tool. To revoke a Codex API token, use its printed ID in Supabase:

```sql
update public.showspace_api_tokens
set revoked_at = now()
where id = '<token-id>' and revoked_at is null;
```

The local `npm start` server continues to use its existing file store and does not connect to Supabase. Hosted persistence can only be exercised after the migration is applied and the three Vercel environment variables are set.
