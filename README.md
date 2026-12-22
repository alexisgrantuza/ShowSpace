# ShowSpace

A standalone prototype review space. The first MVP lets a creator upload one self-contained HTML file, preview it inside a sandboxed iframe, and create a portable no-sign-in link.

## Run locally

From PowerShell, run:

    cd C:\Users\Admin\.codex\worktrees\ShowSpace
    py -m http.server 4173

Open http://localhost:4173 in a browser.

## First MVP limits

- Accepts one .html or .htm file up to 300 KB.
- Include CSS and JavaScript inside the HTML file. Multi-file bundles and ZIP uploads are not included yet.
- A share link contains the compressed HTML in its URL fragment. Anyone who receives the link can view the prototype. Avoid private information.
- The prototype is not uploaded to a server and drafts are not saved after closing the tab.
- Share links work for reviewers after ShowSpace is hosted at a reachable HTTPS address. A local localhost link only works on the creator's device.
- The preview iframe is sandboxed away from the ShowSpace page.

No external packages, APIs, database, environment variables, or hosting configuration are used in this starter.
