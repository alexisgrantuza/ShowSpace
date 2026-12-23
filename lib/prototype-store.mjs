import { createHash } from "node:crypto";

const MAX_HTML_BYTES = 300 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VISIBILITIES = new Set(["private", "workspace", "public_link"]);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function config() {
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !secretKey) {
    throw new ApiError(503, "ShowSpace storage is not configured.");
  }
  return { supabaseUrl, secretKey };
}

function publicAuthKey() {
  return process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "";
}

export function getPublicConfig() {
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "") || "";
  const supabaseAnonKey = publicAuthKey();
  return {
    supabaseUrl,
    supabaseAnonKey,
    authEnabled: Boolean(supabaseUrl && supabaseAnonKey)
  };
}

async function requestTable(table, filters, { method = "GET", body, prefer } = {}) {
  const { supabaseUrl, secretKey } = config();
  const url = new URL(`${supabaseUrl}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(filters || {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, value);
  }

  const headers = {
    apikey: secretKey,
    accept: "application/json"
  };
  // New sb_secret keys are opaque API keys, not JWTs. Legacy service_role
  // keys are JWTs and still need the Authorization header during migration.
  if (!secretKey.startsWith("sb_secret_")) headers.authorization = `Bearer ${secretKey}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (prefer) headers.prefer = prefer;

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message = typeof payload?.message === "string" ? payload.message : "Supabase request failed.";
    throw new ApiError(502, message);
  }
  return payload;
}

function tokenHash(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

async function verifySupabaseSession(accessToken) {
  const { supabaseUrl, secretKey } = config();
  const apiKey = publicAuthKey() || secretKey;
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: apiKey,
      authorization: `Bearer ${accessToken}`,
      accept: "application/json"
    }
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new ApiError(502, "ShowSpace could not verify the signed-in session.");
  const payload = await response.json().catch(() => null);
  return typeof payload?.id === "string" ? payload.id : null;
}

// Accepts either a ShowSpace personal token (ss_live_...) or a Supabase Auth
// session access token. Returns the owner/user id, or null when unauthenticated.
export async function authenticateRequest(request) {
  const header = request.headers?.authorization || request.headers?.Authorization || "";
  const value = String(header).trim();
  const tokenMatch = /^Bearer\s+(ss_live_[A-Za-z0-9_-]{40,})$/i.exec(value);
  if (tokenMatch) {
    const rows = await requestTable("showspace_api_tokens", {
      select: "owner_id",
      token_hash: `eq.${tokenHash(tokenMatch[1])}`,
      revoked_at: "is.null",
      limit: "1"
    });
    return rows?.[0]?.owner_id || null;
  }
  const sessionMatch = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(value);
  if (sessionMatch) return verifySupabaseSession(sessionMatch[1]);
  return null;
}

export function validatePrototype(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "Request body must be a JSON object.");
  }
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const project = typeof input.project === "string" ? input.project.trim() : "Codex project";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const html = typeof input.html === "string" ? input.html : "";
  if (!title || title.length > 120) throw new ApiError(400, "Title is required and must be 120 characters or fewer.");
  if (project.length > 120 || description.length > 500) throw new ApiError(400, "Project and description are too long.");
  if (!html || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
    throw new ApiError(413, "Prototype HTML is required and must be 300 KB or smaller.");
  }
  if (!/<html[\s>]/i.test(html) && !/<!doctype html/i.test(html)) {
    throw new ApiError(400, "Prototype must contain a complete HTML document.");
  }

  const rawVisibility = input.visibility === undefined || input.visibility === null || input.visibility === ""
    ? "private"
    : input.visibility;
  if (typeof rawVisibility !== "string" || !VISIBILITIES.has(rawVisibility)) {
    throw new ApiError(400, "Visibility must be private, workspace, or public_link.");
  }

  const rawExpires = input.expiresAt ?? input.expires_at;
  let expiresAt = null;
  if (rawExpires !== undefined && rawExpires !== null && rawExpires !== "") {
    if (typeof rawExpires !== "string") throw new ApiError(400, "Expiration must be an ISO-8601 timestamp.");
    const timestamp = Date.parse(rawExpires);
    if (!Number.isFinite(timestamp)) throw new ApiError(400, "Expiration must be an ISO-8601 timestamp.");
    if (timestamp <= Date.now()) throw new ApiError(400, "Expiration must be in the future.");
    expiresAt = new Date(timestamp).toISOString();
  }

  return {
    title,
    project: project || "Codex project",
    description,
    html,
    visibility: rawVisibility,
    expires_at: expiresAt
  };
}

function publicBase(request) {
  const configured = process.env.SHOWSPACE_PUBLIC_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  const host = request.headers?.host;
  const protocol = request.headers?.["x-forwarded-proto"] || "https";
  return host ? `${protocol}://${host}` : "";
}

function isActive(row) {
  if (!row || row.revoked_at) return false;
  return !row.expires_at || Date.parse(row.expires_at) > Date.now();
}

function metadata(record, request) {
  const base = publicBase(request);
  return {
    id: record.id,
    title: record.title,
    project: record.project,
    description: record.description,
    visibility: record.visibility || "private",
    expiresAt: record.expires_at || null,
    createdAt: record.created_at,
    reviewUrl: base ? `${base}/p/${record.id}` : `/p/${record.id}`
  };
}

export async function listOwnedPrototypes(ownerId, request) {
  const rows = await requestTable("showspace_prototypes", {
    select: "id,title,project,description,visibility,expires_at,created_at",
    owner_id: `eq.${ownerId}`,
    revoked_at: "is.null",
    order: "created_at.desc",
    limit: "100"
  });
  return (rows || []).filter(isActive).map((row) => metadata(row, request));
}

// In the single-owner + signed-in-viewers model (D-2), "Shared with me" is
// active workspace-visible prototypes owned by other users.
export async function listSharedPrototypes(viewerId, request) {
  const rows = await requestTable("showspace_prototypes", {
    select: "id,title,project,description,visibility,expires_at,created_at",
    owner_id: `neq.${viewerId}`,
    visibility: "eq.workspace",
    revoked_at: "is.null",
    order: "created_at.desc",
    limit: "100"
  });
  return (rows || []).filter(isActive).map((row) => metadata(row, request));
}

export async function createPrototype(ownerId, input, request) {
  const values = validatePrototype(input);
  const rows = await requestTable("showspace_prototypes", {
    select: "id,title,project,description,visibility,expires_at,created_at"
  }, {
    method: "POST",
    prefer: "return=representation",
    body: [{ owner_id: ownerId, ...values }]
  });
  if (!rows?.[0]) throw new ApiError(502, "Supabase did not return the saved prototype.");
  return metadata(rows[0], request);
}

export async function getPublicPrototype(id, request, viewerId = null) {
  if (!UUID_RE.test(id)) return null;
  const rows = await requestTable("showspace_prototypes", {
    select: "id,owner_id,title,project,description,html,visibility,created_at,expires_at,revoked_at",
    id: `eq.${id}`,
    limit: "1"
  });
  const record = rows?.[0];
  if (!isActive(record)) return null;

  const visibility = record.visibility || "private";
  const isOwner = Boolean(viewerId) && viewerId === record.owner_id;
  const canView =
    isOwner ||
    visibility === "public_link" ||
    (visibility === "workspace" && Boolean(viewerId));
  if (!canView) return null;

  return { ...metadata(record, request), html: record.html };
}

export async function revokePrototype(ownerId, id) {
  if (!UUID_RE.test(id)) return false;
  const rows = await requestTable("showspace_prototypes", {
    id: `eq.${id}`,
    owner_id: `eq.${ownerId}`,
    revoked_at: "is.null",
    select: "id"
  }, {
    method: "PATCH",
    prefer: "return=representation",
    body: { revoked_at: new Date().toISOString() }
  });
  return Boolean(rows?.length);
}

export function readJsonBody(request) {
  if (request.body && typeof request.body === "object" && !Array.isArray(request.body)) return request.body;
  if (typeof request.body === "string") {
    try {
      return JSON.parse(request.body);
    } catch {
      throw new ApiError(400, "Request body must be valid JSON.");
    }
  }
  throw new ApiError(400, "Request body must be valid JSON.");
}

export function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.setHeader("x-content-type-options", "nosniff");
  response.end(JSON.stringify(payload));
}
