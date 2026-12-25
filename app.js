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
  const tokenManager = $("#token-manager");
  const tokenForm = $("#token-form");
  const tokenLabelInput = $("#token-label");
  const tokenExpiresInput = $("#token-expires");
  const tokenCreateBtn = $("#token-create");
  const tokenStatus = $("#token-status");
  const tokenCreated = $("#token-created");
  const newTokenInput = $("#new-token");
  const tokenList = $("#token-list");
  const shareOpts = $("#share-opts");
  const visibilitySelect = $("#visibility");
  const expiresInput = $("#expires");
  const factAccess = $("#fact-access");
  const authGate = $("#auth-gate");
  const authForm = $("#auth-form");
  const authTitle = $("#auth-title");
  const authEmail = $("#auth-email");
  const authPassword = $("#auth-password");
  const authPasswordConfirm = $("#auth-password-confirm");
  const authConfirm = $("#auth-confirm");
  const authTabs = $$(".auth-tab");
  const authSubmit = $("#auth-submit");
  const authStatus = $("#auth-status");
  const oauthGate = $("#oauth-gate");
  const oauthTitle = $("#oauth-title");
  const oauthLead = $("#oauth-lead");
  const oauthFacts = $("#oauth-facts");
  const oauthClientName = $("#oauth-client-name");
  const oauthRedirect = $("#oauth-redirect");
  const oauthScope = $("#oauth-scope");
  const oauthActions = $("#oauth-actions");
  const oauthAllow = $("#oauth-allow");
  const oauthDeny = $("#oauth-deny");
  const oauthStatus = $("#oauth-status");
  const oauthServerUrlInput = $("#oauth-server-url");
  const connectAdvanced = $("#connect-advanced");
  const userBox = $("#user-box");
  const userEmail = $("#user-email");
  const userMeta = $("#user-meta");
  const signOutBtn = $("#sign-out");
  const API_TOKEN_KEY = "showspaceApiToken";
  const AUTH_SESSION_KEY = "showspaceSession";
  const PKCE_KEY = "showspacePkceVerifier";
  const OAUTH_PENDING_KEY = "showspaceOauthPending";
  const OAUTH_PENDING_TTL_MS = 15 * 60 * 1000;
  const AUTH_MIN_PASSWORD_LENGTH = 8;
  const AUTH_CONFIRM_OFF_MESSAGE =
    "Open sign-up isn't finished: Supabase Auth still requires email confirmation. Ask the ShowSpace admin to turn off Confirm email in the Email provider settings.";

  const MAX_BYTES = 2 * 1024 * 1024;

  let current = null;        // { name, html, plate }
  let filter = "all";
  let device = "desktop";
  let lastFocus = null;
  let toastTimer;
  let config = { supabaseUrl: "", supabaseAnonKey: "", authEnabled: false };
  let session = null;
  let authMode = "signin";
  let refreshPromise = null;
  const previewCache = new Map(); // `${id}:${version}` -> html

  // Kept only for generating the Codex MCP config snippet. The gallery and
  // publishing use the signed-in Supabase session instead.
  function getApiToken() {
    try {
      return sessionStorage.getItem(API_TOKEN_KEY) || "";
    } catch {
      return "";
    }
  }

  function saveTabToken(token) {
    try {
      if (token) sessionStorage.setItem(API_TOKEN_KEY, token);
      else sessionStorage.removeItem(API_TOKEN_KEY);
      return true;
    } catch {
      return false;
    }
  }

  function saveSession(payload) {
    const expiresIn = Number(payload.expires_in) || 3600;
    const next = {
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || "",
      expires_at: Date.now() + expiresIn * 1000,
      user: payload.user || null
    };
    try {
      localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(next));
    } catch {
      // The session still works for this page load even if storage is blocked.
    }
    session = next;
    return next;
  }

  function loadStoredSession() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AUTH_SESSION_KEY) || "null");
      return parsed && typeof parsed.access_token === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearSession() {
    try {
      localStorage.removeItem(AUTH_SESSION_KEY);
      localStorage.removeItem(PKCE_KEY);
    } catch {
      // Ignore storage failures when signing out.
    }
    session = null;
    previewCache.clear();
  }

  async function refreshSession() {
    if (!config.authEnabled || !session) return null;
    if (session.expires_at && session.expires_at > Date.now() + 60000) return session;
    if (!session.refresh_token) {
      clearSession();
      return null;
    }
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      try {
        const response = await fetch(config.supabaseUrl + "/auth/v1/token?grant_type=refresh_token", {
          method: "POST",
          headers: {
            apikey: config.supabaseAnonKey,
            "content-type": "application/json"
          },
          body: JSON.stringify({ refresh_token: session.refresh_token })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.access_token) {
          clearSession();
          return null;
        }
        return saveSession(payload);
      } catch {
        return session && session.expires_at > Date.now() ? session : null;
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  }

  async function apiHeaders(json = false) {
    const headers = {};
    if (json) headers["content-type"] = "application/json";
    const active = config.authEnabled ? await refreshSession() : session;
    if (active?.access_token) headers.authorization = "Bearer " + active.access_token;
    return headers;
  }

  function authErrorMessage(rawMessage, errorCode, fallback) {
    const text = String(rawMessage || "").trim();
    const lower = text.toLowerCase();
    const code = String(errorCode || "").toLowerCase();
    if (
      code === "email_address_invalid"
      || lower.includes("unable to validate email")
      || lower.includes("invalid email")
    ) {
      return "Enter a valid email address.";
    }
    if (
      code === "otp_expired"
      || lower.includes("expired")
      || (lower.includes("invalid") && (
        lower.includes("link") || lower.includes("otp") || lower.includes("code") || lower.includes("token")
      ))
    ) {
      return "That sign-in link is invalid or has expired. Request a new link and open it in this browser.";
    }
    if (
      code === "invalid_credentials"
      || code === "invalid_grant"
      || lower.includes("invalid login credentials")
      || lower.includes("invalid credentials")
    ) {
      return "Incorrect email or password. If you don't have an account, choose Create account.";
    }
    if (code === "email_not_confirmed" || lower.includes("email not confirmed")) {
      return "This account still needs email confirmation. Ask the ShowSpace admin to confirm it, or turn off Confirm email in Supabase Auth.";
    }
    if (
      code === "user_already_exists"
      || code === "email_exists"
      || lower.includes("already registered")
      || lower.includes("already been registered")
      || lower.includes("already exists")
    ) {
      return "An account with this email already exists. Try signing in instead.";
    }
    if (
      code === "weak_password"
      || lower.includes("password should be")
      || lower.includes("password is too short")
      || lower.includes("weak password")
    ) {
      return "Use a password with at least " + AUTH_MIN_PASSWORD_LENGTH + " characters.";
    }
    if (lower.includes("confirmation email") || lower.includes("error sending")) {
      return AUTH_CONFIRM_OFF_MESSAGE;
    }
    if (
      code.includes("rate_limit")
      || lower.includes("rate limit")
      || lower.includes("too many")
      || lower.includes("security purposes")
    ) {
      return "Too many attempts. Wait a few minutes and try again.";
    }
    if (
      code === "signup_disabled"
      || lower.includes("signups not allowed")
      || (lower.includes("signup") && lower.includes("disabled"))
    ) {
      return "ShowSpace is not accepting new sign-ups right now. Sign in with an existing account or ask the owner for access.";
    }
    if (code === "captcha_failed" || lower.includes("captcha")) {
      return "Complete the verification challenge and try again.";
    }
    if (lower.includes("failed to fetch") || lower.includes("networkerror") || lower.includes("load failed")) {
      return "Could not reach ShowSpace sign-in. Check your connection and try again.";
    }
    return text || fallback;
  }

  async function authRequest(path, body) {
    let response;
    try {
      response = await fetch(config.supabaseUrl + path, {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          "content-type": "application/json"
        },
        body: JSON.stringify(body)
      });
    } catch {
      throw new Error("Could not reach ShowSpace sign-in. Check your connection and try again.");
    }
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  }

  async function createAccount(email, password) {
    if (!config.authEnabled) throw new Error("ShowSpace sign-in is not configured.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid email address.");
    }
    if (password.length < AUTH_MIN_PASSWORD_LENGTH) {
      throw new Error("Use a password with at least " + AUTH_MIN_PASSWORD_LENGTH + " characters.");
    }
    const { response, payload } = await authRequest("/auth/v1/signup", { email, password });
    if (!response.ok) {
      throw new Error(authErrorMessage(
        payload.error_description || payload.msg || payload.error || payload.message,
        payload.error_code || payload.code,
        "Could not create your account. Try again in a moment."
      ));
    }
    const sessionPayload = payload.access_token ? payload : payload.session;
    if (!sessionPayload || !sessionPayload.access_token) {
      throw new Error(AUTH_CONFIRM_OFF_MESSAGE);
    }
    saveSession(sessionPayload);
  }

  async function signInWithPassword(email, password) {
    if (!config.authEnabled) throw new Error("ShowSpace sign-in is not configured.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Enter a valid email address.");
    }
    if (!password) throw new Error("Enter your password.");
    const { response, payload } = await authRequest("/auth/v1/token?grant_type=password", { email, password });
    if (!response.ok || !payload.access_token) {
      throw new Error(authErrorMessage(
        payload.error_description || payload.msg || payload.error || payload.message,
        payload.error_code || payload.code,
        "Could not sign in. Check your email and password and try again."
      ));
    }
    saveSession(payload);
  }

  async function completeAuthCallback() {
    const params = new URLSearchParams(location.search);
    const isShareHash = location.hash.startsWith("#showspace=");
    const hashParams = new URLSearchParams(isShareHash || !location.hash.startsWith("#") ? "" : location.hash.slice(1));
    const code = params.get("code");
    const authError =
      params.get("error_description") || params.get("error")
      || hashParams.get("error_description") || hashParams.get("error");
    const errorCode = params.get("error_code") || hashParams.get("error_code") || "";
    if (!code && !authError && !errorCode) return;
    const cleanUrl = () => {
      params.delete("code");
      params.delete("error");
      params.delete("error_code");
      params.delete("error_description");
      params.delete("type");
      params.delete("state");
      const query = params.toString();
      let hash = location.hash;
      if (
        !isShareHash
        && (hashParams.has("error") || hashParams.has("error_code") || hashParams.has("error_description"))
      ) {
        hashParams.delete("error");
        hashParams.delete("error_code");
        hashParams.delete("error_description");
        hashParams.delete("type");
        hashParams.delete("state");
        const rest = hashParams.toString();
        hash = rest ? "#" + rest : "";
      }
      history.replaceState(null, "", location.pathname + (query ? "?" + query : "") + hash);
    };
    if (authError || (!code && errorCode)) {
      cleanUrl();
      throw new Error(authErrorMessage(
        authError || "Sign-in link failed.",
        errorCode,
        "That sign-in link is invalid or has expired. Request a new link and open it in this browser."
      ));
    }
    let verifier = "";
    try {
      verifier = localStorage.getItem(PKCE_KEY) || "";
      localStorage.removeItem(PKCE_KEY);
    } catch {
      verifier = "";
    }
    if (!verifier) {
      cleanUrl();
      throw new Error("This sign-in link was opened in a different browser. Request a new link.");
    }
    const response = await fetch(config.supabaseUrl + "/auth/v1/token?grant_type=pkce", {
      method: "POST",
      headers: {
        apikey: config.supabaseAnonKey,
        "content-type": "application/json"
      },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier })
    });
    const payload = await response.json().catch(() => ({}));
    cleanUrl();
    if (!response.ok || !payload.access_token) {
      throw new Error(authErrorMessage(
        payload.error_description || payload.msg || payload.error,
        payload.error_code || payload.code,
        "That sign-in link is invalid or has expired. Request a new link and open it in this browser."
      ));
    }
    saveSession(payload);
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
    const links = all.filter((p) => p.querySelector(".pill.ok")).length;

    const set = (sel, value) => {
      const el = $(sel);
      if (el) el.textContent = String(value);
    };
    set("[data-count-all]", all.length);
    set("[data-count-mine]", mine);
    set("[data-count-shared]", shared);

    $("#sec-sub").innerHTML =
      all.length + " ready to review<span class=\"d\" aria-hidden=\"true\">·</span>" + links + " public links";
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
      lead: "Workspace prototypes other signed-in ShowSpace users have shared with you.",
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
        : "Connect Codex to publish a prototype, or upload a self-contained HTML file. New prototypes appear here, ready to preview and share.";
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
     Lazy gallery previews (fetched per signed-in viewer)
     ---------------------------------------------------------- */

  function previewKey(id, version) {
    return id + ":" + (Number(version) || 1);
  }

  async function fetchPrototypeRecord(id) {
    const response = await fetch("/api/prototypes/" + encodeURIComponent(id), {
      cache: "no-store",
      headers: await apiHeaders()
    });
    const record = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(record.error || "Prototype not found.");
    if (typeof record.html === "string") {
      previewCache.set(previewKey(record.id || id, record.version), record.html);
    }
    return record;
  }

  function requestPlatePreview(article, id, version) {
    if (article.dataset.previewLoading === "true") return;
    const iframe = article.querySelector("iframe");
    if (!iframe) return;
    article.dataset.previewLoading = "true";
    fetchPrototypeRecord(id)
      .then((record) => {
        if (typeof record.html !== "string") return;
        iframe.srcdoc = record.html;
        article.dataset.previewLoaded = "true";
        if (record.version) article.dataset.version = String(record.version);
        previewCache.set(previewKey(id, version), record.html);
      })
      .catch(() => {
        // Keep the placeholder tile; opening the prototype reports the error.
      })
      .finally(() => {
        delete article.dataset.previewLoading;
      });
  }

  function hydratePlatePreview(article, id, version) {
    const iframe = article.querySelector("iframe");
    if (!iframe) return;
    const key = previewKey(id, version);
    if (previewCache.has(key)) {
      iframe.srcdoc = previewCache.get(key);
      article.dataset.previewLoaded = "true";
      return;
    }
    const load = () => requestPlatePreview(article, id, version);
    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      }, { rootMargin: "240px" });
      observer.observe(article);
    } else {
      load();
    }
  }

  /* ----------------------------------------------------------
     Building a plate for an upload or stored prototype
     ---------------------------------------------------------- */

  const VISIBILITY_LABELS = {
    private: "Private",
    workspace: "Workspace",
    public_link: "Public link"
  };

  function visibilityLabel(visibility) {
    return VISIBILITY_LABELS[visibility] || VISIBILITY_LABELS.private;
  }

  function visibilityDescription(visibility) {
    if (visibility === "public_link") return "Anyone with the review link can open it.";
    if (visibility === "workspace") return "Any signed-in ShowSpace account can open the review link (open sign-up means anyone can create an account).";
    return "Private to your ShowSpace account. Only you can open this link.";
  }

  function pillFor(visibility, owner = "mine") {
    if (visibility === "public_link") return { className: "pill ok", text: "Public link" };
    if (visibility === "workspace") {
      return { className: "pill shared", text: owner === "shared" ? "Shared with you" : "Workspace" };
    }
    return { className: "pill draft", text: "Private" };
  }

  function formatDate(value) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
  }

  function applyPill(plate, visibility, owner) {
    const pill = plate.querySelector(".pill");
    if (!pill) return;
    const style = pillFor(visibility, owner);
    pill.className = style.className;
    pill.textContent = style.text;
  }

  function addPlate(name, html, details = {}) {
    const owner = details.owner === "shared" ? "shared" : "mine";
    const visibility = details.visibility || "private";
    const article = document.createElement("article");
    article.className = "plate";
    article.dataset.owner = owner;
    article.dataset.title = name;
    article.dataset.live = "true";
    if (details.id) {
      article.dataset.prototypeId = details.id;
      article.dataset.remote = "true";
    }
    if (details.reviewUrl) article.dataset.link = details.reviewUrl;
    if (details.visibility) article.dataset.visibility = details.visibility;
    if (details.version) article.dataset.version = String(details.version);

    const sub = details.project
      ? details.project + " · " + (owner === "shared" ? "Shared with you" : visibilityLabel(visibility))
      : "Uploaded HTML · " + visibilityLabel(visibility);
    const timeParts = [];
    if (details.createdAt) timeParts.push("Published " + formatDate(details.createdAt));
    else if (owner === "shared") timeParts.push("Shared with you");
    else if (details.id) timeParts.push("Published");
    else timeParts.push("Not shared yet");
    if (details.expiresAt) timeParts.push("expires " + formatDate(details.expiresAt));
    const pill = details.id || details.reviewUrl || details.visibility
      ? pillFor(visibility, owner)
      : { className: "pill draft", text: "Draft" };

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
      '  <p class="sub">' + escapeHtml(sub) + '</p>',
      '  <div class="foot"><span class="time">' + escapeHtml(timeParts.join(" · ")) + '</span><span class="' + pill.className + '">' + escapeHtml(pill.text) + '</span></div>',
      '</div>'
    ].join("");

    grid.prepend(article);

    const view = article.querySelector(".view");
    const iframe = article.querySelector("iframe");
    iframe.title = name;
    iframe.srcdoc = html;
    watchThumb(view);
    if (details.id) hydratePlatePreview(article, details.id, details.version);

    const open = () => {
      if (details.id) openStoredPrototype(details.id, article);
      else openPreview(name, html, article);
    };
    article.querySelector(".title").addEventListener("click", open);
    article.querySelectorAll("[data-open]").forEach((btn) => btn.addEventListener("click", open));
    article.querySelector("[data-copy]").addEventListener("click", () => {
      if (article.dataset.link) copyExistingLink(article.dataset.link);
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

  function updateAccessFacts(visibility) {
    if (!factAccess) return;
    if (visibility === "public_link") factAccess.textContent = "Anyone with the link can open it";
    else if (visibility === "workspace") factAccess.textContent = "Signed-in ShowSpace users can open it";
    else factAccess.textContent = "Only you can open this private link";
  }

  function shareOptionsStatus() {
    const visibility = visibilitySelect.value || "private";
    updateAccessFacts(visibility);
    let expiry = "";
    if (expiresInput.value) {
      const time = new Date(expiresInput.value).getTime();
      if (!Number.isFinite(time) || time <= Date.now()) {
        expiry = " Choose an expiration time in the future.";
      } else {
        expiry = " Link expires " + new Date(time).toLocaleString() + ".";
      }
    }
    statusEl.textContent = visibilityDescription(visibility) + expiry;
  }

  function openPreview(name, html, plate, isPublished = false, meta = {}) {
    current = { name, html, plate: plate || null, published: isPublished, meta };
    modalTitle.textContent = name;
    preview.srcdoc = html;
    openTabBtn.hidden = isPublished;
    $("#close").hidden = isPublished;

    const existing = plate && plate.dataset.link;
    const visibility = meta.visibility || (plate && plate.dataset.visibility) || "private";
    const expiresAt = meta.expiresAt || (plate && plate.dataset.expiresAt) || "";
    const hasLink = Boolean(isPublished || existing || (plate && plate.dataset.prototypeId));
    const sharedViewer = Boolean(plate && plate.dataset.owner === "shared");
    // Published/stored/shared prototypes already have a review link; only
    // local drafts that have not been published yet show the publish button.
    shareBtn.hidden = hasLink || sharedViewer;
    shareOpts.hidden = hasLink;
    linkInput.value = isPublished ? location.href : (existing || "");
    if (!hasLink) {
      visibilitySelect.value = "private";
      expiresInput.value = "";
    }
    updateAccessFacts(visibility);

    if (sharedViewer) {
      statusEl.textContent =
        "Shared with you by another ShowSpace user. " + visibilityDescription(visibility) +
        (expiresAt ? " Link expires " + formatDate(expiresAt) + "." : "");
    } else if (isPublished) {
      statusEl.textContent =
        visibilityDescription(visibility) + (expiresAt ? " Link expires " + formatDate(expiresAt) + "." : "");
    } else if (existing) {
      statusEl.textContent =
        "Published as " + visibilityLabel(visibility).toLowerCase() + ". Copy the review link to send it." +
        (expiresAt ? " Expires " + formatDate(expiresAt) + "." : "");
    } else {
      statusEl.textContent = "Private by default. Choose who can open the link, then publish.";
    }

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
    if (config.authEnabled && !session) {
      throw new Error("Sign in to ShowSpace before publishing a prototype.");
    }
    const body = {
      title: name,
      project: details.project || "Local project",
      description: details.description || "",
      html,
      visibility: details.visibility || "private"
    };
    if (details.expiresAt) body.expiresAt = details.expiresAt;
    const response = await fetch("/api/prototypes", {
      method: "POST",
      headers: await apiHeaders(true),
      body: JSON.stringify(body)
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
      const visibility = current.meta?.visibility || current.plate.dataset.visibility || "private";
      shareBtn.hidden = true;
      statusEl.textContent = "Published as " + visibilityLabel(visibility).toLowerCase() + ". Copy the review link to send it.";
      return;
    }
    const visibility = visibilitySelect.value || "private";
    const rawExpires = expiresInput.value;
    let expiresAt = "";
    if (rawExpires) {
      const time = new Date(rawExpires).getTime();
      if (!Number.isFinite(time) || time <= Date.now()) {
        statusEl.textContent = "Choose an expiration time in the future.";
        return;
      }
      expiresAt = new Date(time).toISOString();
    }
    try {
      const saved = await publishPrototype(current.name, current.html, { visibility, expiresAt });
      const savedVisibility = saved.visibility || visibility;
      const savedExpiry = saved.expiresAt || expiresAt;
      linkInput.value = saved.reviewUrl;
      current.publishedId = saved.id;
      current.meta = { visibility: savedVisibility, expiresAt: savedExpiry };
      if (current.plate) {
        current.plate.dataset.prototypeId = saved.id;
        current.plate.dataset.remote = "true";
      }
      markShared(current.plate, saved.reviewUrl, savedVisibility, savedExpiry);
      shareBtn.hidden = true;
      shareOpts.hidden = true;
      updateAccessFacts(savedVisibility);
      statusEl.textContent =
        "Published to ShowSpace. " + visibilityDescription(savedVisibility) +
        (savedExpiry ? " Link expires " + formatDate(savedExpiry) + "." : "");
      say("Prototype published (" + visibilityLabel(savedVisibility).toLowerCase() + "). Copy the ShowSpace review link to send.");
    } catch (error) {
      statusEl.textContent = error.message || "Could not publish this prototype.";
      say(error.message || "Could not publish the prototype. Start ShowSpace with npm start.");
    }
  }

  function markShared(plate, url, visibility = "private", expiresAt = "") {
    if (!plate) return;
    if (url) plate.dataset.link = url;
    plate.dataset.visibility = visibility;
    if (expiresAt) plate.dataset.expiresAt = expiresAt;
    applyPill(plate, visibility, plate.dataset.owner);
    const time = plate.querySelector(".time");
    if (time) {
      time.textContent = "Published now" + (expiresAt ? " · expires " + formatDate(expiresAt) : "");
    }
    const sub = plate.querySelector(".sub");
    if (sub) {
      const project = (sub.textContent || "").split(" · ")[0] || "Local project";
      sub.textContent = project + " · " + visibilityLabel(visibility);
    }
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
      const saved = await publishPrototype(name, html, { visibility: "private" });
      if (plate) {
        plate.dataset.prototypeId = saved.id;
        plate.dataset.remote = "true";
        markShared(plate, saved.reviewUrl, saved.visibility || "private", saved.expiresAt || "");
      }
      await copyExistingLink(saved.reviewUrl);
    } catch (error) {
      say(error.message || "Could not publish this prototype. Start ShowSpace with npm start.");
    }
  }

  async function openStoredPrototype(id, plate) {
    try {
      const record = await fetchPrototypeRecord(id);
      if (plate) {
        if (record.visibility) plate.dataset.visibility = record.visibility;
        if (record.expiresAt) plate.dataset.expiresAt = record.expiresAt;
        if (record.reviewUrl && !plate.dataset.link) plate.dataset.link = record.reviewUrl;
        if (record.version) plate.dataset.version = String(record.version);
        const iframe = plate.querySelector("iframe");
        if (iframe && typeof record.html === "string" && iframe.srcdoc !== record.html) {
          iframe.srcdoc = record.html;
          plate.dataset.previewLoaded = "true";
        }
      }
      openPreview(record.title, record.html, plate, false, {
        visibility: record.visibility,
        expiresAt: record.expiresAt,
        reviewUrl: record.reviewUrl
      });
    } catch (error) {
      say(error.message || "Could not open this ShowSpace prototype.");
    }
  }

  function placeholderPreview(title) {
    return "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7fc;color:#1c2841;font:600 22px/1.3 system-ui;padding:24px;text-align:center;box-sizing:border-box}small{display:block;margin-top:10px;color:#71809b;font-size:13px;font-weight:500}</style></head><body>" + escapeHtml(title) + "<small>Published in ShowSpace</small></body></html>";
  }

  async function loadGallery() {
    if (config.authEnabled && !session) return;
    try {
      let mine = [];
      let shared = [];
      if (config.authEnabled) {
        const response = await fetch("/api/gallery", { cache: "no-store", headers: await apiHeaders() });
        if (response.status === 401) {
          clearSession();
          updateUserUI();
          showAuthGate("Your ShowSpace session expired. Sign in again to open your gallery.");
          return;
        }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Could not load your ShowSpace gallery.");
        mine = Array.isArray(payload.mine) ? payload.mine : [];
        shared = Array.isArray(payload.shared) ? payload.shared : [];
      } else {
        const response = await fetch("/api/prototypes", { cache: "no-store", headers: await apiHeaders() });
        if (!response.ok) return;
        const records = await response.json();
        mine = Array.isArray(records) ? records.slice().reverse() : [];
      }

      $$(".plate[data-remote='true']", grid).forEach((plate) => plate.remove());
      const render = (records, owner) => {
        records.slice().reverse().forEach((record) => {
          if (!record || !record.id) return;
          if (grid.querySelector('[data-prototype-id="' + record.id + '"]')) return;
          const title = record.title || "Codex prototype";
          addPlate(title, placeholderPreview(title), {
            id: record.id,
            owner,
            project: record.project,
            description: record.description,
            visibility: record.visibility,
            expiresAt: record.expiresAt,
            createdAt: record.createdAt,
            version: record.version,
            reviewUrl: record.reviewUrl
          });
        });
      };
      render(shared, "shared");
      render(mine, "mine");
      updateCounts();
      applyFilter();
    } catch (error) {
      say(error.message || "Could not load ShowSpace prototypes.");
    }
  }

  async function openPublishedRoute(id) {
    app.classList.add("viewer-only");
    try {
      const record = await fetchPrototypeRecord(id);
      document.title = (record.title || "Shared prototype") + " · ShowSpace";
      openPreview(record.title || "Shared prototype", record.html, null, true, {
        visibility: record.visibility,
        expiresAt: record.expiresAt
      });
      return true;
    } catch (error) {
      app.classList.remove("viewer-only");
      overlay.classList.remove("on");
      preview.srcdoc = "";
      document.body.style.overflow = "";
      app.inert = false;
      throw error;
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
      say("Keep the HTML file to 2 MB or smaller.");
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

  function formatTokenTime(value) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  }

  function renderTokens(tokens) {
    tokenList.textContent = "";
    if (!tokens.length) {
      const empty = document.createElement("p");
      empty.className = "token-empty";
      empty.textContent = "No API tokens or OAuth connections yet. Use OAuth above, or create a personal token.";
      tokenList.append(empty);
      return;
    }
    tokens.forEach((token) => {
      const row = document.createElement("div");
      row.className = "token-row" + (token.active ? "" : " inactive");
      const isOAuth = token.kind === "oauth";
      const info = document.createElement("div");
      info.className = "token-info";
      const label = document.createElement("b");
      label.textContent = token.label || (isOAuth ? "MCP client (OAuth)" : "Codex");
      const meta = document.createElement("span");
      const parts = [];
      if (isOAuth) parts.push("OAuth connection");
      if (token.createdAt) parts.push("Created " + formatTokenTime(token.createdAt));
      parts.push(token.lastUsedAt ? "Last used " + formatTokenTime(token.lastUsedAt) : "Never used");
      if (token.expiresAt) parts.push("Expires " + formatTokenTime(token.expiresAt));
      meta.textContent = parts.join(" · ");
      info.append(label, meta);

      const action = document.createElement("div");
      action.className = "token-action";
      const state = document.createElement("span");
      const stateName = token.active ? "active" : token.revoked ? "revoked" : "expired";
      state.className = "token-state " + stateName;
      state.textContent = stateName === "active" ? "Active" : stateName === "revoked" ? "Revoked" : "Expired";
      action.append(state);
      if (token.active) {
        const revokeBtn = document.createElement("button");
        revokeBtn.type = "button";
        revokeBtn.className = "btn btn-secondary token-revoke";
        revokeBtn.textContent = "Revoke";
        revokeBtn.addEventListener("click", () => revokeToken(token));
        action.append(revokeBtn);
      }
      row.append(info, action);
      tokenList.append(row);
    });
  }

  async function loadTokens() {
    if (!config.authEnabled || !session) {
      tokenManager.hidden = true;
      return;
    }
    tokenManager.hidden = false;
    try {
      const response = await fetch("/api/tokens", { cache: "no-store", headers: await apiHeaders() });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Could not load API tokens.");
      renderTokens(Array.isArray(payload.tokens) ? payload.tokens : []);
    } catch (error) {
      tokenStatus.textContent = error.message || "Could not load API tokens.";
    }
  }

  async function revokeToken(token) {
    const isOAuth = token.kind === "oauth";
    const prompt = isOAuth
      ? 'Revoke "' + (token.label || "this OAuth connection") + '"? Codex will need to approve access again.'
      : 'Revoke "' + (token.label || "Codex") + '"? Codex connections using this token will stop working.';
    if (!window.confirm(prompt)) {
      return;
    }
    tokenStatus.textContent = "Revoking…";
    try {
      const response = await fetch("/api/tokens/" + encodeURIComponent(token.id), {
        method: "DELETE",
        headers: await apiHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Could not revoke the token.");
      tokenStatus.textContent = isOAuth
        ? "OAuth connection revoked. Codex will need to sign in again."
        : "Token revoked. Copy the updated MCP config if Codex was using it.";
      await loadTokens();
    } catch (error) {
      tokenStatus.textContent = error.message || "Could not revoke the token.";
    }
  }

  oauthServerUrlInput.value = location.origin + "/mcp";

  $("#connect-codex").addEventListener("click", () => {
    lastFocus = document.activeElement;
    oauthServerUrlInput.value = location.origin + "/mcp";
    connectAdvanced.open = false;
    apiTokenInput.value = getApiToken();
    updateCodexConfig();
    tokenCreated.hidden = true;
    newTokenInput.value = "";
    tokenStatus.textContent = config.authEnabled
      ? "Create a token for Codex, or paste an existing one below."
      : "Local ShowSpace does not need a token.";
    $("#api-token-hint").textContent = config.authEnabled
      ? "Created a token above? It fills this config for the current tab. You can also paste an existing token here; never paste your Supabase secret key."
      : "Local ShowSpace runs without a token. Leave this blank and copy the MCP config.";
    $("#connect-status").textContent = "OAuth is the recommended connection: add the Server URL in Codex and approve access here.";
    void loadTokens();
    connectWrap.classList.add("on");
    document.body.style.overflow = "hidden";
    app.inert = true;
    $("#connect-close").focus();
  });

  $("#copy-oauth-url").addEventListener("click", async () => {
    const url = oauthServerUrlInput.value || location.origin + "/mcp";
    try {
      await navigator.clipboard.writeText(url);
      $("#connect-status").textContent = "Server URL copied. In Codex choose Add custom MCP server and keep Authentication set to OAuth.";
      say("ShowSpace MCP server URL copied.");
    } catch {
      oauthServerUrlInput.focus();
      oauthServerUrlInput.select();
      $("#connect-status").textContent = "Press Ctrl+C (or Copy on iPhone) with the server URL selected.";
    }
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

  tokenForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!config.authEnabled || !session) {
      tokenStatus.textContent = "Sign in to ShowSpace to create an API token.";
      return;
    }
    const label = tokenLabelInput.value.trim();
    if (!label) {
      tokenStatus.textContent = "Give the token a label, for example Codex laptop.";
      tokenLabelInput.focus();
      return;
    }
    const body = { label };
    if (tokenExpiresInput.value) {
      const time = new Date(tokenExpiresInput.value).getTime();
      if (!Number.isFinite(time) || time <= Date.now()) {
        tokenStatus.textContent = "Choose an expiration time in the future, or leave it empty.";
        return;
      }
      body.expiresAt = new Date(time).toISOString();
    }
    tokenCreateBtn.disabled = true;
    tokenStatus.textContent = "Creating token…";
    try {
      const response = await fetch("/api/tokens", {
        method: "POST",
        headers: await apiHeaders(true),
        body: JSON.stringify(body)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Could not create the token.");
      newTokenInput.value = payload.token;
      tokenCreated.hidden = false;
      apiTokenInput.value = payload.token;
      saveTabToken(payload.token);
      updateCodexConfig(payload.token);
      tokenLabelInput.value = "";
      tokenExpiresInput.value = "";
      tokenStatus.textContent =
        "Token created and added to the MCP config for this tab. Copy it now; ShowSpace will not show it again.";
      await loadTokens();
    } catch (error) {
      tokenStatus.textContent = error.message || "Could not create the token.";
    } finally {
      tokenCreateBtn.disabled = false;
    }
  });

  $("#copy-new-token").addEventListener("click", async () => {
    if (!newTokenInput.value) return;
    try {
      await navigator.clipboard.writeText(newTokenInput.value);
      tokenStatus.textContent = "Token copied. Store it somewhere safe; it will not be shown again.";
    } catch {
      newTokenInput.focus();
      newTokenInput.select();
      tokenStatus.textContent = "Press Ctrl+C (or Copy on iPhone) to copy the selected token.";
    }
  });

  $("#save-api-token").addEventListener("click", () => {
    const token = apiTokenInput.value.trim();
    if (token && !/^ss_live_[A-Za-z0-9_-]{40,}$/.test(token)) {
      $("#connect-status").textContent = "That token format does not look right. Paste a ShowSpace token beginning with ss_live_.";
      return;
    }
    if (!saveTabToken(token)) {
      $("#connect-status").textContent = "This browser could not store the token for the current tab.";
      return;
    }
    updateCodexConfig(token);
    $("#connect-status").textContent = token
      ? "Token saved for this tab. Copy the MCP config into Codex, then restart Codex."
      : "Token cleared from this tab. Local ShowSpace can still be used without a token.";
    if (session || !config.authEnabled) loadGallery();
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

  visibilitySelect.addEventListener("change", shareOptionsStatus);
  expiresInput.addEventListener("input", shareOptionsStatus);
  expiresInput.addEventListener("change", shareOptionsStatus);

  /* ----------------------------------------------------------
     Supabase Auth (email + password) and hosted workspace gate
     ---------------------------------------------------------- */

  function isOAuthAuthorizePath() {
    return /^\/oauth\/authorize\/?$/.test(location.pathname);
  }

  function readOAuthPending() {
    try {
      const raw = localStorage.getItem(OAUTH_PENDING_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.search !== "string" || !parsed.search.startsWith("?")) {
        localStorage.removeItem(OAUTH_PENDING_KEY);
        return null;
      }
      const createdAt = Number(parsed.createdAt);
      if (!Number.isFinite(createdAt) || Date.now() - createdAt > OAUTH_PENDING_TTL_MS) {
        localStorage.removeItem(OAUTH_PENDING_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function saveOAuthPending(search) {
    if (typeof search !== "string" || !search) return;
    try {
      localStorage.setItem(OAUTH_PENDING_KEY, JSON.stringify({ search, createdAt: Date.now() }));
    } catch {
      // Consent still works in the current page; recovery from other pages is lost.
    }
  }

  function clearOAuthPending() {
    try {
      localStorage.removeItem(OAUTH_PENDING_KEY);
    } catch {
      // Ignore storage failures.
    }
  }

  function showOAuthGate() {
    oauthGate.hidden = false;
    oauthGate.classList.add("on");
    app.classList.add("auth-locked");
  }

  function hideOAuthGate() {
    oauthGate.classList.remove("on");
    oauthGate.hidden = true;
  }

  function showOAuthError(message) {
    clearOAuthPending();
    hideAuthGate();
    oauthFacts.hidden = true;
    oauthActions.hidden = true;
    oauthAllow.disabled = true;
    oauthDeny.disabled = true;
    oauthTitle.textContent = "Can't authorize this client";
    oauthLead.textContent = "This authorization request could not be verified. Return to Codex and try connecting again.";
    oauthStatus.classList.add("oauth-error");
    oauthStatus.textContent = message || "This authorization request is invalid or has expired.";
    showOAuthGate();
  }

  function oauthAuthorizeApiUrl() {
    const params = new URLSearchParams(location.search);
    params.set("endpoint", "authorize");
    return "/api/oauth?" + params.toString();
  }

  async function startOAuthAuthorize() {
    hideAuthGate();
    hideOAuthGate();
    oauthFacts.hidden = true;
    oauthActions.hidden = true;
    oauthAllow.disabled = true;
    oauthDeny.disabled = true;
    oauthTitle.textContent = "Connect a client to ShowSpace";
    oauthLead.textContent = "A client is asking to publish and manage prototypes in your ShowSpace account.";
    oauthStatus.classList.remove("oauth-error");
    oauthStatus.textContent = "Checking authorization request…";
    showOAuthGate();
    try {
      const response = await fetch(oauthAuthorizeApiUrl(), {
        cache: "no-store",
        headers: await apiHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error_description || payload.error || "This authorization request is invalid.");
      }
      const client = payload.client || {};
      const name = client.clientName || client.clientId || "MCP client";
      oauthClientName.textContent = name;
      oauthRedirect.textContent = client.redirectUri || "—";
      oauthRedirect.title = client.redirectUri || "";
      oauthScope.textContent = payload.scope || "mcp:tools";
      oauthTitle.textContent = "Authorize " + name;
      oauthLead.textContent = "This client is asking to publish and manage prototypes in your ShowSpace account as you.";
      oauthFacts.hidden = false;
      oauthActions.hidden = false;
      oauthStatus.textContent = client.redirectHost
        ? "Allow access only if you started this connection from " + client.redirectHost + ". You can revoke it later."
        : "Allow access only if you started this connection. You can revoke it later.";
      oauthAllow.disabled = false;
      oauthDeny.disabled = false;
      oauthAllow.focus();
    } catch (error) {
      showOAuthError(error.message || "Could not verify this authorization request.");
    }
  }

  async function submitOAuthDecision(decision) {
    oauthAllow.disabled = true;
    oauthDeny.disabled = true;
    oauthStatus.classList.remove("oauth-error");
    oauthStatus.textContent = decision === "allow" ? "Authorizing client…" : "Denying request…";
    try {
      const response = await fetch(oauthAuthorizeApiUrl(), {
        method: "POST",
        headers: await apiHeaders(true),
        body: JSON.stringify({ decision })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || typeof payload.redirectUrl !== "string") {
        const message = payload.error_description || payload.error || "Could not complete authorization.";
        if (response.status === 401) {
          clearOAuthPending();
          clearSession();
          updateUserUI();
          hideOAuthGate();
          showAuthGate("Your ShowSpace session expired. Sign in again, then retry the connection from Codex.");
          return;
        }
        throw new Error(message);
      }
      clearOAuthPending();
      location.assign(payload.redirectUrl);
    } catch (error) {
      clearOAuthPending();
      oauthStatus.classList.add("oauth-error");
      oauthStatus.textContent = error.message || "Could not complete authorization.";
      oauthAllow.disabled = false;
      oauthDeny.disabled = false;
    }
  }

  oauthAllow.addEventListener("click", () => submitOAuthDecision("allow"));
  oauthDeny.addEventListener("click", () => submitOAuthDecision("deny"));

  const AUTH_MODE_COPY = {
    signin: {
      title: "Sign in to ShowSpace",
      submit: "Sign in",
      status: "Use your email and password to sign in.",
      placeholder: "Your password",
      autocomplete: "current-password"
    },
    signup: {
      title: "Create your ShowSpace account",
      submit: "Create account",
      status: "Choose a password with at least " + AUTH_MIN_PASSWORD_LENGTH
        + " characters. You'll be signed in right away — no email link needed.",
      placeholder: "At least " + AUTH_MIN_PASSWORD_LENGTH + " characters",
      autocomplete: "new-password"
    }
  };

  function setAuthMode(mode, keepStatus = false) {
    authMode = mode === "signup" ? "signup" : "signin";
    const signup = authMode === "signup";
    const copy = AUTH_MODE_COPY[authMode];
    authTabs.forEach((tab) => {
      const active = tab.dataset.authMode === authMode;
      tab.classList.toggle("on", active);
      tab.setAttribute("aria-pressed", active ? "true" : "false");
    });
    authTitle.textContent = copy.title;
    authSubmit.textContent = copy.submit;
    authPassword.placeholder = copy.placeholder;
    authPassword.autocomplete = copy.autocomplete;
    if (signup) authPassword.setAttribute("minlength", String(AUTH_MIN_PASSWORD_LENGTH));
    else authPassword.removeAttribute("minlength");
    authConfirm.hidden = !signup;
    authPasswordConfirm.disabled = !signup;
    authPasswordConfirm.required = signup;
    if (!signup) authPasswordConfirm.value = "";
    authStatus.classList.remove("error");
    if (!keepStatus) authStatus.textContent = copy.status;
  }

  authTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      authPassword.value = "";
      authPasswordConfirm.value = "";
      setAuthMode(tab.dataset.authMode);
    });
  });

  function showAuthGate(message, isError = false) {
    hideOAuthGate();
    app.classList.add("auth-locked");
    authGate.classList.add("on");
    authStatus.classList.toggle("error", Boolean(isError && message));
    authStatus.textContent = message || AUTH_MODE_COPY[authMode].status;
    if (authEmail && typeof authEmail.focus === "function") authEmail.focus();
  }

  function hideAuthGate() {
    app.classList.remove("auth-locked");
    authGate.classList.remove("on");
  }

  async function continueAfterSignIn() {
    if (isOAuthAuthorizePath()) {
      await startOAuthAuthorize();
      return;
    }
    const routeMatch = location.pathname.match(/^\/p\/([0-9a-f-]{36})\/?$/i);
    if (routeMatch) {
      try {
        await openPublishedRoute(routeMatch[1]);
        return;
      } catch (error) {
        say(error.message || "Could not open this prototype.");
      }
    }
    await loadGallery();
  }

  function updateUserUI() {
    if (config.authEnabled) {
      const email = session?.user?.email || "Signed in";
      userEmail.textContent = email;
      userMeta.textContent = "ShowSpace account";
      signOutBtn.hidden = false;
      userBox.setAttribute("aria-label", "Signed in as " + email);
    } else {
      userEmail.textContent = "Local workspace";
      userMeta.textContent = "No sign-in required";
      signOutBtn.hidden = true;
      userBox.removeAttribute("aria-label");
    }
  }

  setAuthMode("signin");

  authForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = authEmail.value.trim();
    const password = authPassword.value;
    const signup = authMode === "signup";
    const fail = (message, field) => {
      authStatus.classList.add("error");
      authStatus.textContent = message;
      if (field && typeof field.focus === "function") field.focus();
    };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fail("Enter a valid email address.", authEmail);
      return;
    }
    if (signup) {
      if (password.length < AUTH_MIN_PASSWORD_LENGTH) {
        fail("Use a password with at least " + AUTH_MIN_PASSWORD_LENGTH + " characters.", authPassword);
        return;
      }
      if (password !== authPasswordConfirm.value) {
        fail("Passwords do not match.", authPasswordConfirm);
        return;
      }
    } else if (!password) {
      fail("Enter your password.", authPassword);
      return;
    }
    authStatus.classList.remove("error");
    authStatus.textContent = signup ? "Creating your account…" : "Signing in…";
    authSubmit.disabled = true;
    try {
      if (signup) await createAccount(email, password);
      else await signInWithPassword(email, password);
      authPassword.value = "";
      authPasswordConfirm.value = "";
      hideAuthGate();
      updateUserUI();
      await continueAfterSignIn();
      authSubmit.disabled = false;
    } catch (error) {
      authStatus.classList.add("error");
      authStatus.textContent = error.message
        || (signup ? "Could not create your account." : "Could not sign in.");
      authSubmit.disabled = false;
    }
  });

  signOutBtn.addEventListener("click", () => {
    clearSession();
    clearOAuthPending();
    previewCache.clear();
    tokenManager.hidden = true;
    $$(".plate[data-remote='true']", grid).forEach((plate) => plate.remove());
    updateCounts();
    applyFilter();
    updateUserUI();
    setAuthMode("signin");
    authPassword.value = "";
    authPasswordConfirm.value = "";
    showAuthGate("Signed out. Sign in with your email and password.");
  });

  /* ----------------------------------------------------------
     Boot
     ---------------------------------------------------------- */

  async function loadConfig() {
    try {
      const response = await fetch("/api/config", { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      config = {
        supabaseUrl: typeof data.supabaseUrl === "string" ? data.supabaseUrl.replace(/\/+$/, "") : "",
        supabaseAnonKey: typeof data.supabaseAnonKey === "string" ? data.supabaseAnonKey : "",
        authEnabled: Boolean(data.authEnabled && data.supabaseUrl && data.supabaseAnonKey)
      };
    } catch {
      config = { supabaseUrl: "", supabaseAnonKey: "", authEnabled: false };
    }
  }

  async function boot() {
    await loadConfig();
    const hadAuthCode = config.authEnabled && new URLSearchParams(location.search).has("code");
    let bootAuthError = "";
    if (config.authEnabled) {
      session = loadStoredSession();
      try {
        await completeAuthCallback();
      } catch (error) {
        bootAuthError = error.message || "Sign-in failed. Try again.";
      }
      session = await refreshSession();
    }
    updateUserUI();

    // OAuth consent: signed-out visitors get the normal sign-in gate first;
    // the pending /oauth/authorize query is kept until sign-in finishes.
    let onOAuthRoute = isOAuthAuthorizePath();
    if (onOAuthRoute) {
      saveOAuthPending(location.search);
    } else if (hadAuthCode && session && location.pathname === "/") {
      const pending = readOAuthPending();
      if (pending) {
        history.replaceState(null, "", "/oauth/authorize" + pending.search);
        onOAuthRoute = true;
      }
    }
    if (onOAuthRoute) {
      if (config.authEnabled && !session) {
        showAuthGate(bootAuthError || "Sign in to ShowSpace to authorize this MCP client.", Boolean(bootAuthError));
        return;
      }
      await startOAuthAuthorize();
      return;
    }

    const routeMatch = location.pathname.match(/^\/p\/([0-9a-f-]{36})\/?$/i);
    if (routeMatch) {
      try {
        await openPublishedRoute(routeMatch[1]);
        return;
      } catch (error) {
        if (config.authEnabled && !session) {
          showAuthGate(
            bootAuthError || "Sign in to open this prototype. Private and workspace links require a ShowSpace account, or ask the owner for a public link.",
            Boolean(bootAuthError)
          );
          return;
        }
        say(error.message || "Could not open this prototype.");
      }
    }

    if (location.hash.startsWith("#showspace=")) {
      await loadShare();
      return;
    }

    if (config.authEnabled && !session) {
      showAuthGate(bootAuthError, Boolean(bootAuthError));
      return;
    }

    hideAuthGate();
    updateUserUI();
    await loadGallery();
  }

  updateCounts();
  applyFilter();
  boot();
  window.addEventListener("focus", () => {
    if (!config.authEnabled || session) loadGallery();
  });
})();
