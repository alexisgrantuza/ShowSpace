import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { oauthError } from "./errors.mjs";
import { publicBase } from "./public-url.mjs";
import { requestTable } from "./supabase.mjs";
import { logEvent } from "./observability.mjs";

// MCP OAuth bridge (R-2a..R-2e). ShowSpace acts as the OAuth 2.1 authorization
// server for its own MCP resource while Supabase Auth remains the login /
// consent identity (the browser hands us a signed-in session on POST allow).
// This module intentionally does not import prototype-store.mjs so that
// prototype-store can import it without a cycle.

export const OAUTH_SCOPE = "mcp:tools";
export const SUPPORTED_SCOPES = Object.freeze([OAUTH_SCOPE]);
export const ACCESS_TTL_SECONDS = 60 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const CODE_TTL_SECONDS = 5 * 60;

const REGISTRATION_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_REGISTRATIONS_PER_HOUR = 120;
const STALE_CLIENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_STALE_CLIENTS_PER_CLEANUP = 1000;
const OAUTH_DELETE_BATCH_SIZE = 100;

function oauthRegistrationsPerHour() {
  const value = Number(process.env.SHOWSPACE_OAUTH_REGISTRATIONS_PER_HOUR);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_REGISTRATIONS_PER_HOUR;
}

const ACCESS_TOKEN_PREFIX = "ss_oauth_";
const REFRESH_TOKEN_PREFIX = "ss_refresh_";
const CODE_PREFIX = "ss_code_";
const CLIENT_PREFIX = "ss_client_";
const PKCE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_OAUTH_BODY_BYTES = 64 * 1024;
const GRANT_TYPES = Object.freeze(["authorization_code", "refresh_token"]);
const RESPONSE_TYPES = Object.freeze(["code"]);
const DEFAULT_CLIENT_NAME = "MCP client";

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sha256Base64Url(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left), "utf8");
  const b = Buffer.from(String(right), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function isoIn(ms, fromMs = Date.now()) {
  return new Date(fromMs + ms).toISOString();
}

function requiredBase(request) {
  const base = publicBase(request);
  if (!base) {
    throw oauthError(503, "temporarily_unavailable", "ShowSpace could not determine its public URL.");
  }
  return base;
}

/* ------------------------------------------------------------------ */
/* CORS + request body helpers                                         */
/* ------------------------------------------------------------------ */

export function applyCors(response) {
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "authorization, content-type");
  response.setHeader("access-control-max-age", "600");
}

export function isPreflight(request) {
  return String(request?.method || "").toUpperCase() === "OPTIONS";
}

export function sendPreflight(response) {
  response.statusCode = 204;
  response.end();
}

function toParamObject(input) {
  if (!input) return {};
  if (typeof input.get === "function" && typeof input.entries === "function" && !(input instanceof Map)) {
    const out = {};
    for (const [key, value] of input.entries()) out[key] = String(value);
    return out;
  }
  if (input instanceof Map) {
    const out = {};
    for (const [key, value] of input.entries()) out[key] = String(value);
    return out;
  }
  if (typeof input === "object" && !Array.isArray(input)) {
    const out = {};
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined || value === null) continue;
      const first = Array.isArray(value) ? value[0] : value;
      out[key] = typeof first === "string" ? first : String(first);
    }
    return out;
  }
  return {};
}

function parseOAuthBody(text, contentType) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return {};
  const isJson = contentType.includes("application/json") || trimmed.startsWith("{");
  if (isJson) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw oauthError(400, "invalid_request", "Request body must be valid JSON or form data.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw oauthError(400, "invalid_request", "Request body must be a JSON object.");
    }
    return toParamObject(parsed);
  }
  return toParamObject(new URLSearchParams(trimmed));
}

async function readRawBody(request, limit = MAX_OAUTH_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw oauthError(413, "invalid_request", "Request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Token endpoint accepts application/x-www-form-urlencoded or JSON. On Vercel
// a JSON body may already be parsed into request.body (object) or left as a
// string/Buffer; local tests stream form data through.
export async function readOAuthParams(request) {
  const contentType = String(request?.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (request && request.body !== undefined) {
    const body = request.body;
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      return parseOAuthBody(Buffer.from(body).toString("utf8"), contentType);
    }
    if (typeof body === "string") return parseOAuthBody(body, contentType);
    if (body && typeof body === "object" && !Array.isArray(body)) return toParamObject(body);
    return {};
  }
  return parseOAuthBody(await readRawBody(request), contentType);
}

export async function readJsonRequest(request, { errorCode = "invalid_request" } = {}) {
  const contentType = String(request?.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
  let parsed;
  try {
    if (request && request.body !== undefined) {
      const body = request.body;
      if (Buffer.isBuffer(body) || body instanceof Uint8Array) parsed = JSON.parse(Buffer.from(body).toString("utf8"));
      else if (typeof body === "string") parsed = JSON.parse(body);
      else if (body && typeof body === "object" && !Array.isArray(body)) parsed = body;
    } else {
      const text = await readRawBody(request);
      parsed = text.trim() ? JSON.parse(text) : undefined;
    }
  } catch (error) {
    if (error?.status === 413) throw error;
    throw oauthError(400, errorCode, "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (contentType === "application/x-www-form-urlencoded") return toParamObject(parsed);
    throw oauthError(400, errorCode, "Request body must be a JSON object.");
  }
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Discovery metadata (R-2a / R-2b)                                    */
/* ------------------------------------------------------------------ */

export function protectedResourceMetadata(request) {
  const base = requiredBase(request);
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...SUPPORTED_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "ShowSpace MCP"
  };
}

export function authorizationServerMetadata(request) {
  const base = requiredBase(request);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: [...RESPONSE_TYPES],
    grant_types_supported: [...GRANT_TYPES],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [...SUPPORTED_SCOPES]
  };
}

export function mcpChallengeHeader(request, { invalidToken = false } = {}) {
  const base = publicBase(request);
  const metadataUrl = `${base}/.well-known/oauth-protected-resource/mcp`;
  const parts = [
    'Bearer realm="showspace"',
    `resource_metadata="${metadataUrl}"`,
    `scope="${OAUTH_SCOPE}"`
  ];
  if (invalidToken) {
    parts.push('error="invalid_token"');
    parts.push('error_description="The access token is invalid or expired."');
  }
  return parts.join(", ");
}

/* ------------------------------------------------------------------ */
/* Redirect URI + client validation                                    */
/* ------------------------------------------------------------------ */

function isLoopbackHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function isBlockedMetadataHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.includes(":")) return true;
  return false;
}

export function validateRedirectUri(value) {
  if (typeof value !== "string" || !value || value.length > 2048) return false;
  if (/[\u0000-\u0020\u007f]/.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return Boolean(url.hostname);
  if (url.protocol === "http:") return isLoopbackHostname(url.hostname);
  return false;
}

function validateRedirectUris(value, errorCode) {
  if (!Array.isArray(value) || value.length === 0) {
    throw oauthError(400, errorCode, "redirect_uris must be a non-empty array of redirect URIs.");
  }
  if (value.length > 20) {
    throw oauthError(400, errorCode, "Too many redirect_uris (maximum 20).");
  }
  for (const uri of value) {
    if (!validateRedirectUri(uri)) {
      throw oauthError(
        400,
        errorCode,
        "Each redirect URI must be HTTPS, or HTTP on a loopback host, with no fragment or userinfo."
      );
    }
  }
  return Array.from(new Set(value));
}

function normalizeScope(value, errorCode = "invalid_scope") {
  if (value === undefined || value === null || String(value).trim() === "") return OAUTH_SCOPE;
  const items = String(value).split(/\s+/).filter(Boolean);
  if (!items.length) return OAUTH_SCOPE;
  for (const item of items) {
    if (!SUPPORTED_SCOPES.includes(item)) {
      throw oauthError(400, errorCode, `Unsupported scope. Only ${OAUTH_SCOPE} is available.`);
    }
  }
  return Array.from(new Set(items)).join(" ");
}

function validateClientMetadataList(value, allowed, field, errorCode, { requireAuthorizationCode = false } = {}) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== "string" || !allowed.includes(item))) {
    throw oauthError(400, errorCode, `${field} must contain only: ${allowed.join(", ")}.`);
  }
  if (requireAuthorizationCode && !value.includes("authorization_code")) {
    throw oauthError(400, errorCode, `${field} must include authorization_code.`);
  }
  return Array.from(new Set(value));
}

function cleanClientName(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
}

function optionalHttpUrl(value) {
  if (typeof value !== "string" || !value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
}

function parseJsonList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeClientRecord(row) {
  const clientId = typeof row.client_id === "string" ? row.client_id : String(row.clientId || "");
  return {
    clientId,
    clientName: cleanClientName(row.client_name || row.clientName) || DEFAULT_CLIENT_NAME,
    redirectUris: parseJsonList(row.redirect_uris || row.redirectUris),
    tokenEndpointAuthMethod: "none",
    grantTypes: parseJsonList(row.grant_types || row.grantTypes).length
      ? parseJsonList(row.grant_types || row.grantTypes)
      : [...GRANT_TYPES],
    responseTypes: parseJsonList(row.response_types || row.responseTypes).length
      ? parseJsonList(row.response_types || row.responseTypes)
      : [...RESPONSE_TYPES],
    scope: typeof (row.scope) === "string" && row.scope ? row.scope : OAUTH_SCOPE,
    clientUri: optionalHttpUrl(row.client_uri || row.clientUri),
    logoUri: optionalHttpUrl(row.logo_uri || row.logoUri)
  };
}

/* ------------------------------------------------------------------ */
/* Dynamic client registration (RFC 7591) + CIMD resolution            */
/* ------------------------------------------------------------------ */

export async function registerClient(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw oauthError(400, "invalid_client_metadata", "Client metadata must be a JSON object.");
  }
  const redirectUris = validateRedirectUris(input.redirect_uris, "invalid_redirect_uri");
  if (input.token_endpoint_auth_method !== undefined && input.token_endpoint_auth_method !== "none") {
    throw oauthError(400, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported.");
  }
  validateClientMetadataList(input.grant_types, GRANT_TYPES, "grant_types", "invalid_client_metadata", {
    requireAuthorizationCode: true
  });
  validateClientMetadataList(input.response_types, RESPONSE_TYPES, "response_types", "invalid_client_metadata");
  const scope = normalizeScope(input.scope, "invalid_client_metadata");
  const clientName = cleanClientName(input.client_name) || DEFAULT_CLIENT_NAME;
  const clientUri = optionalHttpUrl(input.client_uri);
  const logoUri = optionalHttpUrl(input.logo_uri);

  // DCR is unauthenticated, so cap global registrations per hour. Existing
  // clients keep working regardless of the cap.
  const registrationLimit = oauthRegistrationsPerHour();
  const registrationSince = new Date(Date.now() - REGISTRATION_WINDOW_MS).toISOString();
  const recentRegistrations = await requestTable(
    "showspace_oauth_clients",
    { created_at: `gte.${registrationSince}` },
    { select: "client_id", limit: registrationLimit }
  );
  if ((recentRegistrations?.length || 0) >= registrationLimit) {
    throw oauthError(
      429,
      "temporarily_unavailable",
      "Client registration is temporarily rate limited. Try again later.",
      { retryAfter: Math.ceil(REGISTRATION_WINDOW_MS / 1000) }
    );
  }

  const clientId = `${CLIENT_PREFIX}${randomBytes(24).toString("base64url")}`;
  const nowIso = new Date().toISOString();
  const grantTypes = input.grant_types ? Array.from(new Set(input.grant_types)) : [...GRANT_TYPES];
  const responseTypes = input.response_types ? Array.from(new Set(input.response_types)) : [...RESPONSE_TYPES];

  await requestTable(
    "showspace_oauth_clients",
    {},
    {
      method: "POST",
      prefer: "return=minimal",
      body: [{
        client_id: clientId,
        client_name: clientName,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: grantTypes,
        response_types: responseTypes,
        scope,
        client_uri: clientUri,
        logo_uri: logoUri,
        created_at: nowIso,
        updated_at: nowIso
      }]
    }
  );

  const registered = {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: grantTypes,
    response_types: responseTypes,
    scope
  };
  if (clientUri) registered.client_uri = clientUri;
  if (logoUri) registered.logo_uri = logoUri;
  return registered;
}

async function fetchClientMetadataDocument(clientId) {
  let url;
  try {
    url = new URL(clientId);
  } catch {
    throw oauthError(400, "invalid_client", "Unknown client_id.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw oauthError(400, "invalid_client", "Client metadata URL must be HTTPS without credentials or a fragment.");
  }
  if (isBlockedMetadataHost(url.hostname)) {
    throw oauthError(400, "invalid_client", "Client metadata URL host is not allowed.");
  }

  let response;
  try {
    const init = { method: "GET", headers: { accept: "application/json" }, redirect: "error" };
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      init.signal = AbortSignal.timeout(5000);
    }
    response = await fetch(url.toString(), init);
  } catch {
    throw oauthError(400, "invalid_client", "Could not load the client metadata document.");
  }
  if (!response.ok) {
    throw oauthError(400, "invalid_client", "Could not load the client metadata document.");
  }
  let text;
  try {
    const declared = Number(response.headers?.get?.("content-length") || 0);
    if (declared > MAX_METADATA_BYTES) throw new Error("too large");
    text = await response.text();
  } catch {
    throw oauthError(400, "invalid_client", "Could not read the client metadata document.");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_METADATA_BYTES) {
    throw oauthError(400, "invalid_client", "Client metadata document is too large.");
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw oauthError(400, "invalid_client", "Client metadata document must be valid JSON.");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw oauthError(400, "invalid_client", "Client metadata document must be a JSON object.");
  }
  if (doc.client_id !== undefined && doc.client_id !== clientId) {
    throw oauthError(400, "invalid_client", "Client metadata client_id does not match the metadata URL.");
  }
  if (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== "none") {
    throw oauthError(400, "invalid_client", "Only public clients (token_endpoint_auth_method none) are supported.");
  }
  const redirectUris = validateRedirectUris(doc.redirect_uris, "invalid_client");
  validateClientMetadataList(doc.grant_types, GRANT_TYPES, "grant_types", "invalid_client", {
    requireAuthorizationCode: true
  });
  validateClientMetadataList(doc.response_types, RESPONSE_TYPES, "response_types", "invalid_client");
  const scope = normalizeScope(doc.scope, "invalid_client");
  return normalizeClientRecord({
    clientId,
    clientName: cleanClientName(doc.client_name) || url.hostname,
    redirectUris,
    scope,
    clientUri: optionalHttpUrl(doc.client_uri),
    logoUri: optionalHttpUrl(doc.logo_uri)
  });
}

export async function resolveClient(clientId) {
  if (typeof clientId !== "string" || !clientId.trim()) {
    throw oauthError(400, "invalid_request", "client_id is required.");
  }
  const id = clientId.trim();
  if (id.length > 2048) throw oauthError(400, "invalid_client", "Unknown client_id.");
  if (/^ss_client_[A-Za-z0-9_-]{16,}$/.test(id)) {
    const rows = await requestTable(
      "showspace_oauth_clients",
      { client_id: `eq.${id}` },
      {
        select: "client_id,client_name,redirect_uris,token_endpoint_auth_method,grant_types,response_types,scope,client_uri,logo_uri",
        limit: 1
      }
    );
    const row = rows?.[0];
    if (!row) throw oauthError(400, "invalid_client", "Unknown client_id.");
    return normalizeClientRecord(row);
  }
  if (/^https:\/\//i.test(id)) return fetchClientMetadataDocument(id);
  throw oauthError(400, "invalid_client", "Unknown client_id.");
}

/* ------------------------------------------------------------------ */
/* Authorization request (GET info + POST consent)                     */
/* ------------------------------------------------------------------ */

function normalizeResource(value, base) {
  const canonical = `${base}/mcp`;
  if (value === undefined || value === null || String(value).trim() === "") return canonical;
  const trimmed = String(value).trim().replace(/\/+$/, "");
  const normalizedBase = base.replace(/\/+$/, "");
  if (trimmed === canonical || trimmed === normalizedBase) return canonical;
  throw oauthError(400, "invalid_target", `resource must be ${canonical}.`);
}

function validateState(value) {
  if (value === undefined || value === null || value === "") return "";
  const state = String(value);
  if (state.length > 1024) throw oauthError(400, "invalid_request", "state is too long.");
  return state;
}

export async function validateAuthorizationRequest(input, request) {
  const params = toParamObject(input);
  const base = requiredBase(request);

  // Resolve the client and verify redirect_uri before any later validation, so
  // an unknown client or unregistered redirect never produces a redirect.
  const client = await resolveClient(params.client_id);
  const redirectUri = typeof params.redirect_uri === "string" ? params.redirect_uri : "";
  if (!redirectUri) throw oauthError(400, "invalid_request", "redirect_uri is required.");
  if (!client.redirectUris.includes(redirectUri)) {
    throw oauthError(400, "invalid_request", "redirect_uri is not registered for this client.");
  }

  if (params.response_type !== "code") {
    throw oauthError(400, "unsupported_response_type", "response_type must be code.");
  }
  const codeChallenge = typeof params.code_challenge === "string" ? params.code_challenge : "";
  if (!PKCE_RE.test(codeChallenge)) {
    throw oauthError(400, "invalid_request", "code_challenge must be a 43-128 character base64url string.");
  }
  if (params.code_challenge_method !== "S256") {
    throw oauthError(400, "invalid_request", "code_challenge_method must be S256.");
  }
  const state = validateState(params.state);
  const scope = normalizeScope(params.scope, "invalid_scope");
  const resource = normalizeResource(params.resource, base);

  return { client, redirectUri, codeChallenge, codeChallengeMethod: "S256", state, scope, resource, base };
}

function redirectWithParams(redirectUri, extra) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, value);
  }
  return url.toString();
}

export function authorizationClientInfo(auth) {
  let redirectHost = "";
  try {
    redirectHost = new URL(auth.redirectUri).host;
  } catch {
    redirectHost = "";
  }
  return {
    client: {
      clientId: auth.client.clientId,
      clientName: auth.client.clientName,
      redirectUri: auth.redirectUri,
      redirectHost,
      clientUri: auth.client.clientUri || null
    },
    scope: auth.scope,
    resource: auth.resource
  };
}

export async function createAuthorizationCode(auth, ownerId) {
  const code = `${CODE_PREFIX}${randomBytes(32).toString("base64url")}`;
  const now = new Date();
  await requestTable(
    "showspace_oauth_codes",
    {},
    {
      method: "POST",
      prefer: "return=minimal",
      body: [{
        code_hash: sha256Hex(code),
        client_id: auth.client.clientId,
        client_name: auth.client.clientName,
        redirect_uri: auth.redirectUri,
        owner_id: ownerId,
        scope: auth.scope,
        resource: auth.resource,
        code_challenge: auth.codeChallenge,
        code_challenge_method: "S256",
        expires_at: isoIn(CODE_TTL_SECONDS * 1000, now.getTime()),
        used_at: null,
        created_at: now.toISOString()
      }]
    }
  );
  return code;
}

export function buildAuthorizationRedirect(auth, { code, error, errorDescription } = {}) {
  const extra = {};
  if (code) extra.code = code;
  if (error) extra.error = error;
  if (errorDescription) extra.error_description = errorDescription;
  if (auth.state) extra.state = auth.state;
  return redirectWithParams(auth.redirectUri, extra);
}

/* ------------------------------------------------------------------ */
/* Token endpoint (R-2d)                                               */
/* ------------------------------------------------------------------ */

function invalidGrant(description = "The authorization code or refresh token is invalid, expired, or already used.") {
  return oauthError(400, "invalid_grant", description);
}

function requiredParam(params, name) {
  const value = params[name];
  if (typeof value !== "string" || !value) {
    throw oauthError(400, "invalid_request", `${name} is required.`);
  }
  return value;
}

async function issueTokens({ grantId, ownerId, clientId, scope, resource, now = new Date() }) {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const accessToken = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const refreshToken = `${REFRESH_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  await requestTable(
    "showspace_oauth_tokens",
    {},
    {
      method: "POST",
      prefer: "return=minimal",
      body: [
        {
          grant_id: grantId,
          owner_id: ownerId,
          client_id: clientId,
          token_hash: sha256Hex(accessToken),
          token_type: "access",
          scope,
          resource,
          expires_at: isoIn(ACCESS_TTL_SECONDS * 1000, nowMs),
          last_used_at: null,
          revoked_at: null,
          created_at: nowIso
        },
        {
          grant_id: grantId,
          owner_id: ownerId,
          client_id: clientId,
          token_hash: sha256Hex(refreshToken),
          token_type: "refresh",
          scope,
          resource,
          expires_at: isoIn(REFRESH_TTL_SECONDS * 1000, nowMs),
          last_used_at: null,
          revoked_at: null,
          created_at: nowIso
        }
      ]
    }
  );
  return { accessToken, refreshToken };
}

function tokenResponse({ accessToken, refreshToken, scope }) {
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refreshToken,
    refresh_token_expires_in: REFRESH_TTL_SECONDS,
    scope
  };
}

async function auditOAuthTokenCreate({ ownerId, grantId, clientId, clientName, scope, resource }) {
  try {
    await requestTable(
      "showspace_audit_log",
      {},
      {
        method: "POST",
        prefer: "return=minimal",
        body: [{
          owner_id: ownerId,
          prototype_id: null,
          action: "token.create",
          actor_type: "oauth",
          actor_id: grantId,
          metadata: { grantId, clientId, clientName, scope, resource, via: "oauth" }
        }]
      }
    );
  } catch (error) {
    logEvent("warn", "oauth.audit_log", { message: error instanceof Error ? error.message : String(error) });
  }
}

async function handleAuthorizationCodeGrant(params, request) {
  const code = requiredParam(params, "code");
  const clientId = requiredParam(params, "client_id");
  const redirectUri = requiredParam(params, "redirect_uri");
  const verifier = requiredParam(params, "code_verifier");
  if (!/^ss_code_[A-Za-z0-9_-]{20,}$/.test(code)) throw invalidGrant();

  const rows = await requestTable(
    "showspace_oauth_codes",
    { code_hash: `eq.${sha256Hex(code)}` },
    {
      select: "id,client_id,client_name,redirect_uri,owner_id,scope,resource,code_challenge,code_challenge_method,expires_at,used_at",
      limit: 1
    }
  );
  const row = rows?.[0];
  if (!row || row.used_at) throw invalidGrant();
  if (!row.expires_at || Date.parse(row.expires_at) <= Date.now()) throw invalidGrant();
  if (row.client_id !== clientId || row.redirect_uri !== redirectUri) throw invalidGrant();
  if (row.code_challenge_method !== "S256") throw invalidGrant();
  if (!VERIFIER_RE.test(verifier) || !safeEqual(sha256Base64Url(verifier), row.code_challenge)) {
    throw oauthError(400, "invalid_grant", "PKCE verification failed.");
  }
  if (params.resource !== undefined && params.resource !== null && String(params.resource).trim() !== "") {
    const base = requiredBase(request);
    if (normalizeResource(params.resource, base) !== row.resource) {
      throw oauthError(400, "invalid_target", "resource does not match the authorization request.");
    }
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const consumed = await requestTable(
    "showspace_oauth_codes",
    { id: `eq.${row.id}`, used_at: "is.null" },
    { method: "PATCH", prefer: "return=representation", select: "id", body: { used_at: nowIso } }
  );
  if (!consumed?.length) throw invalidGrant();

  const grantId = randomUUID();
  await requestTable(
    "showspace_oauth_grants",
    {},
    {
      method: "POST",
      prefer: "return=minimal",
      body: [{
        id: grantId,
        owner_id: row.owner_id,
        client_id: row.client_id,
        client_name: row.client_name,
        scope: row.scope,
        resource: row.resource,
        created_at: nowIso,
        last_used_at: nowIso,
        expires_at: isoIn(REFRESH_TTL_SECONDS * 1000, now.getTime()),
        revoked_at: null
      }]
    }
  );
  const issued = await issueTokens({
    grantId,
    ownerId: row.owner_id,
    clientId: row.client_id,
    scope: row.scope,
    resource: row.resource,
    now
  });
  await auditOAuthTokenCreate({
    ownerId: row.owner_id,
    grantId,
    clientId: row.client_id,
    clientName: row.client_name,
    scope: row.scope,
    resource: row.resource
  });
  return tokenResponse({ ...issued, scope: row.scope });
}

async function handleRefreshTokenGrant(params, request) {
  const refreshToken = requiredParam(params, "refresh_token");
  if (!/^ss_refresh_[A-Za-z0-9_-]{20,}$/.test(refreshToken)) throw invalidGrant();
  const rows = await requestTable(
    "showspace_oauth_tokens",
    { token_hash: `eq.${sha256Hex(refreshToken)}`, token_type: "eq.refresh", revoked_at: "is.null" },
    { select: "id,grant_id,owner_id,client_id,scope,resource,expires_at,revoked_at", limit: 1 }
  );
  const row = rows?.[0];
  if (!row) throw invalidGrant();
  if (!row.expires_at || Date.parse(row.expires_at) <= Date.now()) throw invalidGrant();
  if (params.client_id !== undefined && params.client_id !== "" && params.client_id !== row.client_id) {
    throw invalidGrant();
  }

  const grantRows = await requestTable(
    "showspace_oauth_grants",
    { id: `eq.${row.grant_id}`, revoked_at: "is.null" },
    { select: "id,owner_id,client_id,scope,resource,expires_at", limit: 1 }
  );
  const grant = grantRows?.[0];
  if (
    !grant
    || !grant.expires_at
    || Date.parse(grant.expires_at) <= Date.now()
    || grant.owner_id !== row.owner_id
    || grant.client_id !== row.client_id
  ) {
    throw invalidGrant();
  }
  if (params.resource !== undefined && params.resource !== null && String(params.resource).trim() !== "") {
    const base = requiredBase(request);
    if (normalizeResource(params.resource, base) !== row.resource) {
      throw oauthError(400, "invalid_target", "resource does not match the grant.");
    }
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const extended = await requestTable(
    "showspace_oauth_grants",
    { id: `eq.${grant.id}`, revoked_at: "is.null" },
    {
      method: "PATCH",
      prefer: "return=representation",
      select: "id",
      body: { expires_at: isoIn(REFRESH_TTL_SECONDS * 1000, now.getTime()), last_used_at: nowIso }
    }
  );
  if (!extended?.length) throw invalidGrant();

  const rotated = await requestTable(
    "showspace_oauth_tokens",
    { id: `eq.${row.id}`, revoked_at: "is.null" },
    { method: "PATCH", prefer: "return=representation", select: "id", body: { revoked_at: nowIso } }
  );
  if (!rotated?.length) throw invalidGrant();

  const issued = await issueTokens({
    grantId: grant.id,
    ownerId: row.owner_id,
    clientId: row.client_id,
    scope: row.scope,
    resource: row.resource,
    now
  });
  return tokenResponse({ ...issued, scope: row.scope });
}

export async function handleTokenRequest(input, request) {
  const params = toParamObject(input);
  const grantType = params.grant_type;
  if (grantType === "authorization_code") return handleAuthorizationCodeGrant(params, request);
  if (grantType === "refresh_token") return handleRefreshTokenGrant(params, request);
  if (!grantType) throw oauthError(400, "invalid_request", "grant_type is required.");
  throw oauthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token.");
}

/* ------------------------------------------------------------------ */
/* Access-token authentication (used by prototype-store)               */
/* ------------------------------------------------------------------ */

export async function authenticateOAuthAccessToken(token, request) {
  const rows = await requestTable(
    "showspace_oauth_tokens",
    { token_hash: `eq.${sha256Hex(token)}`, token_type: "eq.access", revoked_at: "is.null" },
    { select: "id,grant_id,owner_id,client_id,scope,resource,expires_at,last_used_at", limit: 1 }
  );
  const row = rows?.[0];
  if (!row) return null;
  if (!row.expires_at || Date.parse(row.expires_at) <= Date.now()) return null;

  const grantRows = await requestTable(
    "showspace_oauth_grants",
    { id: `eq.${row.grant_id}`, revoked_at: "is.null" },
    { select: "id,owner_id,client_id,resource,expires_at,last_used_at", limit: 1 }
  );
  const grant = grantRows?.[0];
  if (!grant) return null;
  if (!grant.expires_at || Date.parse(grant.expires_at) <= Date.now()) return null;
  if (grant.owner_id !== row.owner_id) return null;
  if (grant.resource !== row.resource) return null;

  const base = publicBase(request);
  if (base) {
    const expected = `${base.replace(/\/+$/, "")}/mcp`;
    if (row.resource !== expected) return null;
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const touch = async (table, id, lastUsedAt) => {
    const last = lastUsedAt ? Date.parse(lastUsedAt) : 0;
    if (last && now - last < 60_000) return;
    try {
      await requestTable(table, { id: `eq.${id}` }, {
        method: "PATCH",
        body: { last_used_at: nowIso },
        prefer: "return=minimal"
      });
    } catch (error) {
      logEvent("warn", "auth.token_touch", { message: error instanceof Error ? error.message : String(error) });
    }
  };
  await touch("showspace_oauth_tokens", row.id, row.last_used_at);
  await touch("showspace_oauth_grants", grant.id, grant.last_used_at);

  return {
    userId: row.owner_id,
    actorType: "oauth",
    actorId: grant.id,
    clientId: row.client_id || grant.client_id || null
  };
}

/* ------------------------------------------------------------------ */
/* Grant listing / revocation / cleanup                                */
/* ------------------------------------------------------------------ */

const GRANT_COLUMNS = "id,owner_id,client_id,client_name,scope,resource,created_at,last_used_at,expires_at,revoked_at";

export async function listOAuthGrants(ownerId) {
  const rows = await requestTable(
    "showspace_oauth_grants",
    { owner_id: `eq.${ownerId}` },
    { select: GRANT_COLUMNS, order: "created_at.desc" }
  );
  return rows || [];
}

export async function revokeOAuthGrant(ownerId, grantId) {
  const nowIso = new Date().toISOString();
  const rows = await requestTable(
    "showspace_oauth_grants",
    { id: `eq.${grantId}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    {
      method: "PATCH",
      prefer: "return=representation",
      select: "id,client_id,client_name",
      body: { revoked_at: nowIso }
    }
  );
  const grant = rows?.[0];
  if (!grant) return null;
  await requestTable(
    "showspace_oauth_tokens",
    { grant_id: `eq.${grant.id}`, revoked_at: "is.null" },
    { method: "PATCH", prefer: "return=minimal", body: { revoked_at: nowIso } }
  );
  return grant;
}

async function deleteOAuthRows(table, filters, { select = "id" } = {}) {
  const rows = await requestTable(
    table,
    filters,
    { method: "DELETE", prefer: "return=representation", select }
  );
  return Array.isArray(rows) ? rows.length : 0;
}

async function fetchAllOAuthRows(table, filters = {}, { select, order } = {}) {
  const results = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const rows = await requestTable(table, filters, { select, order, limit: pageSize, offset });
    if (!Array.isArray(rows) || rows.length === 0) break;
    results.push(...rows);
    if (rows.length < pageSize) break;
  }
  return results;
}

async function referencedOAuthClientIds() {
  const ids = new Set();
  for (const table of ["showspace_oauth_grants", "showspace_oauth_codes"]) {
    const rows = await fetchAllOAuthRows(table, {}, { select: "client_id", order: "created_at.asc" });
    for (const row of rows) {
      if (row?.client_id) ids.add(String(row.client_id));
    }
  }
  return ids;
}

async function deleteStaleOAuthClients(nowMs) {
  const cutoffIso = new Date(nowMs - STALE_CLIENT_AGE_MS).toISOString();
  const stale = await fetchAllOAuthRows(
    "showspace_oauth_clients",
    { created_at: `lt.${cutoffIso}` },
    { select: "client_id", order: "created_at.asc" }
  );
  const candidates = stale
    .slice(0, MAX_STALE_CLIENTS_PER_CLEANUP)
    .map((row) => row?.client_id)
    .filter(Boolean);
  if (!candidates.length) return 0;
  const referenced = await referencedOAuthClientIds();
  const deletable = candidates.filter((clientId) => !referenced.has(clientId));
  let deleted = 0;
  for (let index = 0; index < deletable.length; index += OAUTH_DELETE_BATCH_SIZE) {
    const batch = deletable.slice(index, index + OAUTH_DELETE_BATCH_SIZE);
    if (!batch.length) break;
    deleted += await deleteOAuthRows(
      "showspace_oauth_clients",
      { client_id: `in.(${batch.join(",")})` },
      { select: "client_id" }
    );
  }
  return deleted;
}

export async function cleanupOAuth({ now = new Date() } = {}) {
  const nowMs = now.getTime();
  const nowIso = new Date(nowMs).toISOString();
  const staleIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();

  const deletedOAuthCodes = (await deleteOAuthRows("showspace_oauth_codes", { expires_at: `lt.${nowIso}` }))
    + (await deleteOAuthRows("showspace_oauth_codes", { used_at: `lt.${staleIso}` }));
  const deletedOAuthTokens = (await deleteOAuthRows("showspace_oauth_tokens", { expires_at: `lt.${nowIso}` }))
    + (await deleteOAuthRows("showspace_oauth_tokens", { revoked_at: `lt.${staleIso}` }));
  const deletedOAuthGrants = (await deleteOAuthRows("showspace_oauth_grants", { expires_at: `lt.${nowIso}` }))
    + (await deleteOAuthRows("showspace_oauth_grants", { revoked_at: `lt.${staleIso}` }));
  const deletedOAuthClients = await deleteStaleOAuthClients(nowMs);

  return { deletedOAuthCodes, deletedOAuthTokens, deletedOAuthGrants, deletedOAuthClients };
}
