# ShowSpace

A standalone prototype review space. Upload one self-contained HTML file, preview it inside a sandboxed iframe, and create a portable no-sign-in link that carries the HTML in its URL fragment.

The "Contact and Company details" plate is the real Moonbreak mobile design-review prototype (Contact / Company, Centered / Compact, Current vs Prototype, Full page) built in Codex, bundled as a self-contained single-file HTML page.

## Run locally

From PowerShell, run:

    cd C:\Users\Admin\.codex\worktrees\ShowSpace
    py -m http.server 4173

Open http://localhost:4173 in a browser.

## Files

- `index.html` — ShowSpace workspace shell, prototype grid, review dialog, and sharing sheet.
- `styles.css` — design tokens, light and dark themes, miniature thumbnails, dialog, and responsive layout.
- `app.js` — state, share-link encoding (`#showspace=<gzip + base64url>`), uploads, preview dialog, and keyboard/focus handling.
- `demo-contact.js` — the bundled Contact and Company details prototype HTML (generated from `public/prototypes/contact-company-details` on the `codex/share-contact-company-prototype` branch, with its screenshots re-encoded as AVIF so a share link stays under the URL limit).
- `prototypes/contact-company-details.html` — the same prototype as a standalone file you can send directly or upload through ShowSpace.

## Limits

- Accepts one .html or .htm file up to 300 KB.
- Include CSS and JavaScript inside the HTML file. Multi-file bundles and ZIP uploads are not included yet.
- A share link contains the compressed HTML in its URL fragment and is capped at 65,000 characters. Anyone who receives the link can view the prototype. Avoid private information.
- The prototype is not uploaded to a server and drafts are not saved after closing the tab.
- Share links only work for reviewers after ShowSpace is hosted at a reachable HTTPS address. A local localhost link only works on the creator's device.
- The preview iframe is sandboxed (`allow-scripts` only) away from the ShowSpace page.

## Sending the prototype to a reviewer today

- Send `prototypes/contact-company-details.html` directly. It opens offline in any modern browser with no server.
- Or host this folder on any static HTTPS host (GitHub Pages, Netlify, Vercel, etc.), open it, choose "Contact and Company details", and use "Create share link".

No external packages, APIs, database, environment variables, or hosting configuration are used in this starter.
