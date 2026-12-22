/* ============================================================
   ShowSpace — prototype review space
   Vanilla JS, no dependencies. Uploads never leave the tab
   until a share link is created.
   ============================================================ */

(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const app = $("#app");
  const overlay = $("#overlay");
  const sheetWrap = $("#sheet-wrap");
  const frame = $("#frame");
  const preview = $("#preview");
  const modalTitle = $("#modal-title");
  const statusEl = $("#status");
  const linkInput = $("#link");
  const toast = $("#toast");
  const toastText = $("#toast-text");
  const searchInput = $("#search");
  const grid = $("#grid");
  const empty = $("#empty");
  const shareBtn = $("#share");
  const openTabBtn = $("#open-tab");
  const connectWrap = $("#connect-wrap");
  const codexConfig = $("#codex-config");
  const apiTokenInput = $("#api-token");
  const API_TOKEN_KEY = "showspaceApiToken";

  const MAX_BYTES = 300 * 1024;

  let current = null;        // { name, html, plate }
  let filter = "all";
  let device = "desktop";
  let lastFocus = null;
  let toastTimer;

  function getApiToken() {
    try {
      return sessionStorage.getItem(API_TOKEN_KEY) || "";
    } catch {
      return "";
    }
  }

  function apiHeaders(json = false) {
    const headers = {};
    if (json) headers["content-type"] = "application/json";
    const token = getApiToken();
    if (token) headers.authorization = "Bearer " + token;
    return headers;
  }

  function updateCodexConfig(token = getApiToken()) {
    const mcpUrl = location.origin + "/mcp";
    const escapedUrl = mcpUrl.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const lines = [
      "[mcp_servers.showspace]",
      `url = "${escapedUrl}"`
    ];
    if (token) {
      const escapedToken = token.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      lines.push(`http_headers = { Authorization = "Bearer ${escapedToken}" }`);
    } else if (!isLocal) {
      lines.push('bearer_token_env_var = "SHOWSPACE_API_TOKEN"');
    }
    codexConfig.value = lines.join("\n");
  }

  /* ----------------------------------------------------------
     Demo prototypes (self-contained, previewed in the sandbox)
     ---------------------------------------------------------- */

  // Real prototype built in Codex (see demo-contact.js and prototypes/contact-company-details.html).
  const CONTACT_DEMO =
    window.SHOWSPACE_CONTACT_PROTOTYPE ||
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Contact details</title></head><body><main><h1>Anika Santos</h1><p>Sales Director · Vertex Solutions</p></main></body></html>`;

  const DASHBOARD_DEMO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sales overview</title><style>
  *{box-sizing:border-box}
  body{margin:0;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0f2b24;background:#f6faf8}
  .wrap{display:flex;min-height:100vh}
  .rail{width:212px;flex:none;padding:22px 16px;background:#fff;border-right:1px solid #e6f0ec}
  .logo{width:34px;height:34px;border-radius:10px;background:#0e9f6e;margin:0 0 26px 6px}
  .rail a{display:block;padding:9px 12px;border-radius:9px;color:#5d7a72;text-decoration:none;margin-bottom:3px;font-size:13px;font-weight:500}
  .rail a.on{background:#eaf7f2;color:#0b6b4f;font-weight:600}
  main{flex:1;min-width:0;padding:30px}
  h1{font-size:23px;margin:0 0 4px;letter-spacing:-.025em}
  .sub{color:#6b8b82;margin:0 0 24px;font-size:13px}
  .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:18px}
  .tile{padding:16px;border:1px solid #e2efe9;border-radius:14px;background:#fff}
  .tile small{color:#6b8b82;font-size:12px}
  .tile b{display:block;font-size:26px;margin-top:6px;letter-spacing:-.03em}
  .chart{display:flex;align-items:flex-end;gap:10px;height:190px;padding:18px;border:1px solid #e2efe9;border-radius:14px;background:#fff}
  .chart span{flex:1;border-radius:6px 6px 2px 2px;background:#0e9f6e;opacity:.85}
  @media(max-width:720px){.rail{display:none}.tiles{grid-template-columns:1fr}main{padding:20px}}
  </style></head><body><div class="wrap">
  <aside class="rail"><div class="logo"></div><a class="on">Overview</a><a>Orders</a><a>Customers</a><a>Reports</a><a>Settings</a></aside>
  <main><h1>Sales overview</h1><p class="sub">Last 30 days · updated 2 minutes ago</p>
  <div class="tiles"><div class="tile"><small>Revenue</small><b>$48.2k</b></div><div class="tile"><small>Orders</small><b>1,204</b></div><div class="tile"><small>Churn</small><b>1.8%</b></div></div>
  <div class="chart"><span style="height:36%"></span><span style="height:52%"></span><span style="height:44%"></span><span style="height:68%"></span><span style="height:58%"></span><span style="height:82%"></span><span style="height:72%"></span><span style="height:94%"></span></div>
  </main></div></body></html>`;

  const ONBOARDING_DEMO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Onboarding</title><style>
  *{box-sizing:border-box}
  body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1b1a19;background:#faf7f4}
  .phone{max-width:440px;min-height:100vh;margin:auto;display:flex;flex-direction:column;padding:26px;background:#fff}
  .prog{display:flex;gap:6px}
  .prog i{height:4px;flex:1;border-radius:3px;background:#f1ece7}
  .prog i:first-child{background:#e8703a}
  h1{margin:38px 0 0;font-size:30px;line-height:1.15;letter-spacing:-.035em}
  p.sub{margin:10px 0 0;color:#8a857f;font-size:15px}
  label{display:block;margin:26px 0 7px;font-size:13px;font-weight:600;color:#5d5852}
  input{width:100%;height:48px;padding:0 14px;border:1px solid #efeae4;border-radius:13px;background:#faf8f6;font:inherit;font-size:15px;color:#1b1a19}
  input::placeholder{color:#a29b94}
  button{width:100%;height:52px;margin-top:auto;border:0;border-radius:15px;background:#1f1d1b;color:#fff;font:inherit;font-size:15px;font-weight:600;cursor:pointer}
  .skip{display:block;margin-top:16px;color:#a29b94;font-size:13px;text-align:center;text-decoration:none}
  </style></head><body><main class="phone">
  <div class="prog"><i></i><i></i><i></i></div>
  <h1>Let's set up your workspace</h1>
  <p class="sub">Two quick details and you're in.</p>
  <label for="co">Company name</label><input id="co" placeholder="Vertex Solutions">
  <label for="sz">Team size</label><input id="sz" placeholder="2–10 people">
  <button type="button">Continue</button>
  <a class="skip" href="#">Skip for now</a>
  </main></body></html>`;

  const WORKSPACE_DEMO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team workspace</title><style>
  *{box-sizing:border-box}
  body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1e2637;background:#f7f8fc}
  .wrap{display:flex;min-height:100vh}
  .rail{width:68px;flex:none;display:flex;flex-direction:column;align-items:center;gap:12px;padding:20px 0;background:#fff;border-right:1px solid #eceef4}
  .rail i{width:36px;height:36px;border-radius:11px;background:#e3e8f5}
  .rail i:nth-child(1){background:#2563eb}
  .rail i:nth-child(2){background:#c7b6a6}
  .rail i:nth-child(3){background:#a7c9b6}
  .board{flex:1;display:flex;gap:16px;padding:26px;min-width:0}
  .col{flex:1;min-width:0}
  .col h2{display:flex;justify-content:space-between;align-items:center;margin:0 0 12px;font-size:13px;font-weight:600;color:#3b4356}
  .col em{padding:1px 8px;border-radius:8px;background:#f0f2f7;color:#7d869c;font-size:11px;font-style:normal}
  .card{padding:14px;margin-bottom:10px;border:1px solid #e9ecf3;border-radius:13px;background:#fff;box-shadow:0 1px 2px rgba(20,30,60,.04)}
  .card b{display:block;font-size:13px;margin-bottom:8px}
  .bar{height:7px;border-radius:4px;background:#eef1f7;margin-bottom:6px}
  .bar.short{width:55%}
  .card.hi{border-color:#c9d6fb;background:#f6f9ff}
  .card.hi .bar{background:#dde6fb}
  @media(max-width:720px){.rail{display:none}.board{flex-direction:column;padding:16px}}
  </style></head><body><div class="wrap">
  <aside class="rail"><i></i><i></i><i></i><i></i></aside>
  <div class="board">
    <div class="col"><h2>Backlog <em>3</em></h2><div class="card"><b>Review permissions</b><div class="bar"></div><div class="bar short"></div></div><div class="card"><b>Empty states</b><div class="bar"></div><div class="bar short"></div></div></div>
    <div class="col"><h2>In review <em>2</em></h2><div class="card hi"><b>Share link flow</b><div class="bar"></div><div class="bar short"></div></div><div class="card"><b>Navigation shell</b><div class="bar"></div><div class="bar short"></div></div></div>
    <div class="col"><h2>Shipped <em>4</em></h2><div class="card"><b>Design tokens</b><div class="bar"></div><div class="bar short"></div></div></div>
  </div></div></body></html>`;

  const DEMOS = {
    "Contact and Company details": CONTACT_DEMO,
    "Sales overview dashboard": DASHBOARD_DEMO,
    "New customer onboarding": ONBOARDING_DEMO,
    "Team workspace concept": WORKSPACE_DEMO
  };

  /* ----------------------------------------------------------
     Toast
     ---------------------------------------------------------- */

  function say(message) {
    clearTimeout(toastTimer);
    toastText.textContent = message;
    toast.classList.add("on");
    toastTimer = setTimeout(() => toast.classList.remove("on"), 2800);
  }

  /* ----------------------------------------------------------
     Share link encoding
     ---------------------------------------------------------- */

  function toUrlSafe(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromUrlSafe(value) {
    const raw = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = raw + "=".repeat((4 - (raw.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
  }

  async function pack(data) {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    if ("CompressionStream" in window) {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
      return "g." + toUrlSafe(new Uint8Array(await new Response(stream).arrayBuffer()));
    }
    return "r." + toUrlSafe(bytes);
  }

  async function unpack(value) {
    const dot = value.indexOf(".");
    if (dot < 0) throw new Error("This share link is not valid.");
    const kind = value.slice(0, dot);
    const bytes = fromUrlSafe(value.slice(dot + 1));
    if (kind === "g") {
      if (!("DecompressionStream" in window)) throw new Error("This browser cannot open compressed links.");
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      return JSON.parse(await new Response(stream).text());
    }
    if (kind === "r") return JSON.parse(new TextDecoder().decode(bytes));
    throw new Error("This share link version is not supported.");
  }

  async function buildLink(name, html) {
    if (location.protocol === "file:") {
      throw new Error("Host ShowSpace on HTTPS first — a local file address can't be shared.");
    }
    const data = await pack({ version: 1, name, html });
    const url = location.origin + location.pathname + location.search + "#showspace=" + data;
    if (url.length > 65000) {
      throw new Error("This file makes a very long link. Remove embedded media or reduce the HTML size.");
    }
    return url;
  }

  /* ----------------------------------------------------------
     Counts
     ---------------------------------------------------------- */

  function plates() {
    return $$(".plate", grid);
  }

  function updateCounts() {
    const all = plates();
    const mine = all.filter((p) => p.dataset.owner === "mine").length;
    const shared = all.filter((p) => p.dataset.owner === "shared").length;
    const ready = all.filter((p) => !p.querySelector(".pill.draft")).length;
    const links = all.filter((p) => p.querySelector(".pill.ok")).length;

    const set = (sel, value) => {
      const el = $(sel);
      if (el) el.textContent = String(value);
    };
    set("[data-count-all]", all.length);
    set("[data-count-mine]", mine);
    set("[data-count-shared]", shared);

    $("#sec-sub").innerHTML =
      ready + " ready to review<span class=\"d\" aria-hidden=\"true\">·</span>" + links + " shared links";
  }

  /* ----------------------------------------------------------
     Filtering
     ---------------------------------------------------------- */

  const HEADINGS = {
    all: {
      crumb: "Overview",
      heading: "Prototypes, ready to share.",
      lead: "Bring your latest concepts together, preview them safely, and share one link for feedback.",
      title: "Prototypes"
    },
    mine: {
      crumb: "My prototypes",
      heading: "Your ideas, in one space.",
      lead: "Everything you have uploaded, ready to preview or hand to a reviewer.",
      title: "My prototypes"
    },
    shared: {
      crumb: "Shared with me",
      heading: "Ideas worth a closer look.",
      lead: "Prototypes other people sent you. Open one, leave it, come back — no account needed.",
      title: "Shared with me"
    },
    recent: {
      crumb: "Recent",
      heading: "Pick up where you left off.",
      lead: "The prototypes you opened or edited most recently, newest first.",
      title: "Recent"
    }
  };

  function applyFilter() {
    const query = searchInput.value.trim().toLowerCase();
    let visible = 0;

    plates().forEach((card) => {
      const title = (card.dataset.title || "").toLowerCase();
      const owner = card.dataset.owner;
      const matchText = title.includes(query);
      const matchSection =
        filter === "all" || filter === "recent"
          ? true
          : filter === "mine"
          ? owner === "mine"
          : owner === "shared";

      const show = matchText && matchSection;
      card.hidden = !show;
      if (show) visible += 1;
    });

    $("#count").textContent = String(visible);
    grid.style.display = visible ? "grid" : "none";
    empty.classList.toggle("on", visible === 0);

    if (visible === 0) {
      const hasQuery = Boolean(query);
      $("#empty-title").textContent = hasQuery ? "Nothing matches that search" : "No prototypes here yet";
      $("#empty-copy").textContent = hasQuery
        ? "Try a different word, or clear the search to see everything in this workspace."
        : "Upload a self-contained HTML file and it will appear here, ready to preview and share.";
      $("#empty-reset").textContent = hasQuery ? "Clear search" : "Upload prototype";
    }
  }

  /* ----------------------------------------------------------
     Live thumbnails for uploaded prototypes
     ---------------------------------------------------------- */

  function fitThumb(wrap) {
    const iframe = wrap.querySelector("iframe");
    if (!iframe) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    if (!w || !h) return;
    const scale = Math.max(w / 1440, h / 900);
    iframe.style.transform = "translate(-50%, -50%) scale(" + scale + ")";
  }

  function watchThumb(wrap) {
    fitThumb(wrap);
    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(() => fitThumb(wrap));
      ro.observe(wrap);
    }
    const iframe = wrap.querySelector("iframe");
    if (iframe) iframe.addEventListener("load", () => fitThumb(wrap));
  }

  /* ----------------------------------------------------------
     Building a plate for an upload
     ---------------------------------------------------------- */

  function addPlate(name, html, details = {}) {
    const article = document.createElement("article");
    article.className = "plate";
    article.dataset.owner = "mine";
    article.dataset.title = name;
    article.dataset.live = "true";
    if (details.id) article.dataset.prototypeId = details.id;
    if (details.reviewUrl) article.dataset.link = details.reviewUrl;

    article.innerHTML = [
      '<div class="view">',
      '  <iframe title="" aria-hidden="true" tabindex="-1" sandbox="allow-scripts" referrerpolicy="no-referrer" style="width:1440px;height:900px"></iframe>',
      '  <button class="hit" type="button" data-open aria-label="Preview ' + escapeAttr(name) + '"></button>',
      '  <div class="acts">',
      '    <button class="icon-btn" type="button" data-copy aria-label="Copy share link for ' + escapeAttr(name) + '">',
      '      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5.5 15.5A2.5 2.5 0 0 1 3 13V5.5A2.5 2.5 0 0 1 5.5 3H13a2.5 2.5 0 0 1 2.5 2.5"/></svg>',
      '    </button>',
      '    <button class="icon-btn" type="button" data-open aria-label="Open ' + escapeAttr(name) + '">',
      '      <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>',
      '    </button>',
      '  </div>',
      '  <span class="peek">Open preview <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg></span>',
      '</div>',
      '<div class="meta">',
      '  <button class="title" type="button" data-open>' + escapeHtml(name) + '</button>',
      '  <p class="sub">Uploaded HTML<span class="dot" aria-hidden="true"></span>Just now</p>',
      '  <div class="foot"><span class="time">Not shared yet</span><span class="pill draft">Draft</span></div>',
      '</div>'
    ].join("");

    grid.prepend(article);

    const view = article.querySelector(".view");
    const iframe = article.querySelector("iframe");
    iframe.title = name;
    iframe.srcdoc = html;
    watchThumb(view);

    const open = () => {
      if (details.id) openStoredPrototype(details.id, article);
      else openPreview(name, html, article);
    };
    article.querySelector(".title").addEventListener("click", open);
    article.querySelectorAll("[data-open]").forEach((btn) => btn.addEventListener("click", open));
    article.querySelector("[data-copy]").addEventListener("click", () => {
      if (details.reviewUrl) copyExistingLink(details.reviewUrl);
      else copyLinkFor(name, html, article);
    });

    updateCounts();
    applyFilter();
    return article;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }

  /* ----------------------------------------------------------
     Review dialog
     ---------------------------------------------------------- */

  function setDevice(next) {
    device = next;
    frame.dataset.device = next;
    $$("[data-device]").forEach((btn) =>
      btn.setAttribute("aria-pressed", String(btn.dataset.device === next))
    );
  }

  function openPreview(name, html, plate, isPublished = false) {
    current = { name, html, plate: plate || null, published: isPublished };
    modalTitle.textContent = name;
    preview.srcdoc = html;
    shareBtn.hidden = isPublished;
    openTabBtn.hidden = isPublished;
    $("#close").hidden = isPublished;

    const existing = plate && plate.dataset.link;
    linkInput.value = isPublished ? location.href : (existing || "");
    statusEl.textContent = isPublished
      ? "Anyone with this link can open the published prototype."
      : (existing
        ? "This prototype already has a share link — copy it to send."
        : "Publish this prototype to create a review link.");

    setDevice("desktop");
    lastFocus = document.activeElement;
    overlay.classList.add("on");
    document.body.style.overflow = "hidden";
    app.inert = true;
    (isPublished ? $("#copy") : $("#close")).focus();
  }

  function closePreview() {
    if (current && current.published) return;
    overlay.classList.remove("on");
    preview.srcdoc = "";
    document.body.style.overflow = "";
    app.inert = false;
    if (location.hash.startsWith("#showspace=")) {
      history.replaceState(null, "", location.pathname + location.search);
      app.classList.remove("viewer-only");
    }
    current = null;
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
    lastFocus = null;
  }

  async function publishPrototype(name, html, details = {}) {
    const response = await fetch("/api/prototypes", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({
        title: name,
        project: details.project || "Local project",
        description: details.description || "",
        html
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || "ShowSpace could not publish this prototype.");
    }
    return result;
  }

  async function createLink() {
    if (!current) return;
    if (current.plate && current.plate.dataset.link) {
      linkInput.value = current.plate.dataset.link;
      statusEl.textContent = "This prototype is already published to ShowSpace. Copy the review link to send it.";
      return;
    }
    try {
      const saved = await publishPrototype(current.name, current.html);
      linkInput.value = saved.reviewUrl;
      current.publishedId = saved.id;
      if (current.plate) current.plate.dataset.prototypeId = saved.id;
      markShared(current.plate, saved.reviewUrl);
      statusEl.textContent = "Published to ShowSpace. Anyone with this link can open it.";
      say("Prototype published. Copy the ShowSpace review link to send.");
    } catch (error) {
      statusEl.textContent = error.message || "Could not publish this prototype.";
      say(error.message || "Could not publish the prototype. Start ShowSpace with npm start.");
    }
  }

  function markShared(plate, url) {
    if (!plate) return;
    if (url) plate.dataset.link = url;
    const pill = plate.querySelector(".pill");
    if (pill) {
      pill.className = "pill ok";
      pill.textContent = "Shared";
    }
    const time = plate.querySelector(".time");
    if (time) time.textContent = "Shared just now";
    updateCounts();
  }

  async function copyExistingLink(url) {
    try {
      await navigator.clipboard.writeText(url);
      say("ShowSpace review link copied.");
    } catch (error) {
      linkInput.value = url;
      linkInput.focus();
      linkInput.select();
      say("Press Ctrl+C (or Copy on iPhone) to copy the selected link.");
    }
  }

  async function copyLinkFor(name, html, plate) {
    if (plate && plate.dataset.link) {
      await copyExistingLink(plate.dataset.link);
      return;
    }
    try {
      const saved = await publishPrototype(name, html);
      if (plate) {
        plate.dataset.prototypeId = saved.id;
        markShared(plate, saved.reviewUrl);
      }
      await copyExistingLink(saved.reviewUrl);
    } catch (error) {
      say(error.message || "Could not publish this prototype. Start ShowSpace with npm start.");
    }
  }

  async function openStoredPrototype(id, plate) {
    try {
      const response = await fetch("/api/prototypes/" + encodeURIComponent(id), { cache: "no-store" });
      const record = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(record.error || "Prototype not found.");
      openPreview(record.title, record.html, plate);
    } catch (error) {
      say(error.message || "Could not open this ShowSpace prototype.");
    }
  }

  async function loadPublishedPrototypes() {
    try {
      const response = await fetch("/api/prototypes", { cache: "no-store", headers: apiHeaders() });
      if (!response.ok) return;
      const records = await response.json();
      records.slice().reverse().forEach((record) => {
        if (Array.from(grid.querySelectorAll(".plate")).some((plate) => plate.dataset.prototypeId === record.id)) return;
        const title = record.title || "Codex prototype";
        const previewHtml = "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7fc;color:#1c2841;font:600 22px/1.3 system-ui;padding:24px;text-align:center;box-sizing:border-box}small{display:block;margin-top:10px;color:#71809b;font-size:13px;font-weight:500}</style></head><body>" + escapeHtml(title) + "<small>Published in ShowSpace</small></body></html>";
        const plate = addPlate(title, previewHtml, record);
        const sub = plate.querySelector(".sub");
        if (sub) sub.textContent = (record.project || "Codex project") + " · Published to ShowSpace";
        const time = plate.querySelector(".time");
        if (time) time.textContent = record.createdAt ? "Published " + new Date(record.createdAt).toLocaleDateString() : "Published to ShowSpace";
        const pill = plate.querySelector(".pill");
        if (pill) {
          pill.className = "pill ok";
          pill.textContent = "Published";
        }
      });
      updateCounts();
      applyFilter();
    } catch {
      // Static preview mode still works for the bundled examples.
    }
  }

  async function loadPublishedRoute() {
    const match = location.pathname.match(/^\/p\/([0-9a-f-]{36})\/?$/i);
    if (!match) return false;
    app.classList.add("viewer-only");
    try {
      const response = await fetch("/api/prototypes/" + encodeURIComponent(match[1]), { cache: "no-store" });
      const record = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(record.error || "This prototype link is unavailable.");
      document.title = record.title + " · ShowSpace";
      openPreview(record.title || "Shared prototype", record.html, null, true);
      return true;
    } catch (error) {
      app.classList.remove("viewer-only");
      say(error.message || "Could not open this prototype.");
      return false;
    }
  }

  /* ----------------------------------------------------------
     How sharing works sheet
     ---------------------------------------------------------- */

  function openSheet() {
    lastFocus = document.activeElement;
    sheetWrap.classList.add("on");
    document.body.style.overflow = "hidden";
    app.inert = true;
    $("#sheet-close").focus();
  }

  function closeSheet() {
    sheetWrap.classList.remove("on");
    document.body.style.overflow = "";
    app.inert = false;
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
    lastFocus = null;
  }

  /* ----------------------------------------------------------
     Upload
     ---------------------------------------------------------- */

  function pickFile() {
    $("#file").click();
  }

  $("#file").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;

    if (!/\.html?$/i.test(file.name) && file.type !== "text/html") {
      say("Choose a single .html or .htm file.");
      return;
    }
    if (file.size > MAX_BYTES) {
      say("Keep the HTML file under 300 KB for a portable link.");
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => say("Could not read that file.");
    reader.onload = () => {
      const html = String(reader.result || "");
      if (!/<html[\s>]/i.test(html) && !/<!doctype html/i.test(html)) {
        say("This does not look like a complete HTML page.");
        return;
      }
      const name = file.name
        .replace(/\.html?$/i, "")
        .replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ")
        .replace(/\b\w/g, (ch) => ch.toUpperCase());

      const title = name || "Uploaded prototype";
      const plate = addPlate(title, html);
      openPreview(title, html, plate);
      say("Prototype added. Preview it, then create a share link.");
    };
    reader.readAsText(file);
  });

  /* ----------------------------------------------------------
     Wiring
     ---------------------------------------------------------- */

  $("#upload").addEventListener("click", pickFile);
  $("#sheet-upload").addEventListener("click", () => {
    closeSheet();
    pickFile();
  });

  $("#share").addEventListener("click", createLink);

  $("#connect-codex").addEventListener("click", () => {
    lastFocus = document.activeElement;
    apiTokenInput.value = getApiToken();
    updateCodexConfig();
    connectWrap.classList.add("on");
    document.body.style.overflow = "hidden";
    app.inert = true;
    $("#connect-close").focus();
  });

  function closeCodexSetup() {
    connectWrap.classList.remove("on");
    document.body.style.overflow = "";
    app.inert = false;
    if (lastFocus && typeof lastFocus.focus === "function") lastFocus.focus();
    lastFocus = null;
  }

  $("#connect-close").addEventListener("click", closeCodexSetup);
  connectWrap.addEventListener("click", (event) => {
    if (event.target === connectWrap) closeCodexSetup();
  });

  $("#save-api-token").addEventListener("click", () => {
    const token = apiTokenInput.value.trim();
    if (token && !/^ss_live_[A-Za-z0-9_-]{40,}$/.test(token)) {
      $("#connect-status").textContent = "That token format does not look right. Paste a ShowSpace token beginning with ss_live_.";
      return;
    }
    try {
      if (token) sessionStorage.setItem(API_TOKEN_KEY, token);
      else sessionStorage.removeItem(API_TOKEN_KEY);
    } catch {
      $("#connect-status").textContent = "This browser could not store the token for the current tab.";
      return;
    }
    updateCodexConfig(token);
    $("#connect-status").textContent = token
      ? "Token saved for this tab. Copy the MCP config into Codex, then restart Codex."
      : "Token cleared from this tab. Local ShowSpace can still be used without a token.";
    loadPublishedPrototypes();
  });

  $("#copy-codex-config").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(codexConfig.value);
      $("#connect-status").textContent = "Copied. Add this entry to your Codex config, then restart Codex.";
      say("Codex MCP configuration copied.");
    } catch {
      codexConfig.focus();
      codexConfig.select();
      $("#connect-status").textContent = "Press Ctrl+C (or Copy on iPhone) with the config selected.";
    }
  });

  $("#copy").addEventListener("click", async () => {
    if (!linkInput.value) {
      say("Create a share link first.");
      return;
    }
    try {
      await navigator.clipboard.writeText(linkInput.value);
      say("Share link copied.");
    } catch (error) {
      linkInput.focus();
      linkInput.select();
      statusEl.textContent = "Press Ctrl+C (or Copy on iPhone) with the link selected.";
    }
  });

  openTabBtn.addEventListener("click", () => {
    if (!current) return;
    const url = URL.createObjectURL(new Blob([current.html], { type: "text/html" }));
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });

  $("#close").addEventListener("click", closePreview);
  $("#how").addEventListener("click", openSheet);
  $("#sheet-close").addEventListener("click", closeSheet);
  $("#sheet-cancel").addEventListener("click", closeSheet);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closePreview();
  });

  sheetWrap.addEventListener("click", (event) => {
    if (event.target === sheetWrap) closeSheet();
  });

  $$("[data-device]").forEach((btn) =>
    btn.addEventListener("click", () => setDevice(btn.dataset.device))
  );

  // Demo plates
  $$(".plate", grid).forEach((plate) => {
    const name = plate.dataset.title;
    const html = DEMOS[name];
    plate.querySelectorAll("[data-open]").forEach((btn) =>
      btn.addEventListener("click", () => openPreview(name, html, plate))
    );
    plate.querySelectorAll("[data-copy]").forEach((btn) =>
      btn.addEventListener("click", () => copyLinkFor(name, html, plate))
    );
  });

  // Sidebar navigation
  $$("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filter = btn.dataset.filter;
      $$("[data-filter]").forEach((item) => {
        if (item === btn) item.setAttribute("aria-current", "page");
        else item.removeAttribute("aria-current");
      });

      const copy = HEADINGS[filter] || HEADINGS.all;
      $("#crumb").textContent = copy.crumb;
      $("#heading").textContent = copy.heading;
      $("#subtitle").textContent = copy.lead;
      $("#list-title").childNodes[0].nodeValue = copy.title + " ";

      applyFilter();
      closeNav();
    });
  });

  // Search
  searchInput.addEventListener("input", applyFilter);

  $("#empty-reset").addEventListener("click", () => {
    if (searchInput.value.trim()) {
      searchInput.value = "";
      applyFilter();
      searchInput.focus();
    } else {
      pickFile();
    }
  });

  // Mobile navigation
  const menuBtn = $("#menu");
  const scrim = $("#scrim");

  function openNav() {
    app.classList.add("nav-open");
    scrim.hidden = false;
    menuBtn.setAttribute("aria-expanded", "true");
  }

  function closeNav() {
    app.classList.remove("nav-open");
    scrim.hidden = true;
    menuBtn.setAttribute("aria-expanded", "false");
  }

  menuBtn.addEventListener("click", () => {
    if (app.classList.contains("nav-open")) closeNav();
    else openNav();
  });
  scrim.addEventListener("click", closeNav);

  // Keyboard
  document.addEventListener("keydown", (event) => {
    const overlayOpen = overlay.classList.contains("on");
    const sheetOpen = sheetWrap.classList.contains("on");
    const codexSetupOpen = connectWrap.classList.contains("on");

    if (event.key === "Escape") {
      if (codexSetupOpen) closeCodexSetup();
      else if (sheetOpen) closeSheet();
      else if (overlayOpen) closePreview();
      else closeNav();
      return;
    }

    if (event.key === "Tab") {
      if (codexSetupOpen) trapFocus(event, connectWrap);
      else if (sheetOpen) trapFocus(event, sheetWrap);
      else if (overlayOpen) trapFocus(event, overlay);
      return;
    }

    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);

    if (event.key === "/" && !typing && !overlayOpen && !sheetOpen) {
      event.preventDefault();
      searchInput.focus();
    }
  });

  function trapFocus(event, root) {
    const focusable = $$(
      'a[href], button:not([disabled]):not([hidden]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      root
    ).filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ----------------------------------------------------------
     Share-link entry point
     ---------------------------------------------------------- */

  async function loadShare() {
    const start = "#showspace=";
    if (!location.hash.startsWith(start)) return;
    app.classList.add("viewer-only");
    try {
      const data = await unpack(location.hash.slice(start.length));
      if (!data || data.version !== 1 || typeof data.html !== "string") {
        throw new Error("This prototype link is invalid.");
      }
      openPreview(data.name || "Shared prototype", data.html, null);
      app.classList.add("viewer-only");
    } catch (error) {
      app.classList.remove("viewer-only");
      say(error.message || "Could not open this share link.");
    }
  }

  updateCounts();
  applyFilter();
  loadPublishedPrototypes();
  loadPublishedRoute().then((loaded) => {
    if (!loaded) loadShare();
  });
  window.addEventListener("focus", loadPublishedPrototypes);
})();
