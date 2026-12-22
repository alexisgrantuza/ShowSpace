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

1. Keep ShowSpace running with `npm start`.
2. Add this server to `%USERPROFILE%\.codex\config.toml`, then restart Codex:

       [mcp_servers.showspace]
       command = "node"
       args = ["C:/Users/Admin/.codex/worktrees/ShowSpace/mcp-server.mjs"]
       env = { SHOWSPACE_API_URL = "http://127.0.0.1:4173/api/prototypes" }

3. Open the project you want Codex to prototype and ask it to create a self-contained HTML prototype and publish it to ShowSpace.
4. Codex can use `publish_prototype` to save a prototype and return a review URL, or `list_prototypes` to see what is already in this ShowSpace instance.

The MCP server sends the HTML Codex creates to the ShowSpace API. It does not read or upload project files itself.

## Files

- `index.html` — ShowSpace workspace shell, prototype grid, review dialog, and sharing sheet.
- `styles.css` — design tokens, light and dark themes, miniature thumbnails, dialog, and responsive layout.
- `app.js` — gallery state, uploads, MCP connection help, published prototype loading, preview dialog, and keyboard/focus handling.
- `server.mjs` — local static app server and prototype storage API.
- `mcp-server.mjs` — Codex MCP tools for publishing and listing prototypes.
- `package.json` — Node scripts and the official MCP server SDK dependencies.
- `demo-contact.js` — the bundled Contact and Company details prototype HTML (generated from `public/prototypes/contact-company-details` on the `codex/share-contact-company-prototype` branch, with its screenshots re-encoded as AVIF so a share link stays under the URL limit).
- `prototypes/contact-company-details.html` — the same prototype as a standalone file you can send directly or upload through ShowSpace.

## Limits

- Accepts one .html or .htm file up to 300 KB.
- Include CSS and JavaScript inside the HTML file. Multi-file bundles and ZIP uploads are not included yet.
- Prototype HTML is limited to 300 KB. Anyone who receives a published link can view it. Do not publish private source or customer data.
- Local links use `localhost`, so they work only on the computer running ShowSpace. A reviewer on another device needs a public HTTPS deployment.
- This local MVP stores data in files and binds only to `127.0.0.1`. It is not configured for public deployment or shared team access. Public hosting needs persistent storage, deployment configuration, and access/rate controls.
- The preview iframe is sandboxed (`allow-scripts` only) away from the ShowSpace page.

## Bundled prototype

- `prototypes/contact-company-details.html` opens offline in any modern browser.
- The same Contact and Company details prototype is bundled in the gallery for review.

The browser share-link fragment from the original static prototype remains readable for existing links. New links are backed by the ShowSpace API.
