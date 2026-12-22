import { createHash } from "node:crypto";

const MAX_HTML_BYTES = 300 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

async function requestTable(table, filters, { method = "GET", body, prefer } = {}) {
  const { supabaseUrl, secretKey } = config();
  const url = new URL(`${supabaseUrl}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(filters || {})) url.searchParams.set(key, value);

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

export async function authenticateRequest(request) {
  const header = request.headers?.authorization || request.headers?.Authorization || "";
  const match = /^Bearer\s+(ss_live_[A-Za-z0-9_-]{40,})$/i.exec(String(header));
  if (!match) return null;
  const rows = await requestTable("showspace_api_tokens", {
    select: "owner_id",
    token_hash: `eq.${tokenHash(match[1])}`,
    revoked_at: "is.null",
    limit: "1"
  });
  return rows?.[0]?.owner_id || null;
}

function validatePrototype(input) {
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
  return { title, project: project || "Codex project", description, html };
}

function publicBase(request) {
  const configured = process.env.SHOWSPACE_PUBLIC_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  const host = request.headers?.host;
  const protocol = request.headers?.["x-forwarded-proto"] || "https";
  return host ? `${protocol}://${host}` : "";
}

function metadata(record, request) {
  const base = publicBase(request);
  return {
    id: record.id,
    title: record.title,
    project: record.project,
    description: record.description,
    createdAt: record.created_at,
    reviewUrl: base ? `${base}/p/${record.id}` : `/p/${record.id}`
  };
}

export async function listOwnedPrototypes(ownerId, request) {
  const rows = await requestTable("showspace_prototypes", {
    select: "id,title,project,description,created_at",
    owner_id: `eq.${ownerId}`,
    revoked_at: "is.null",
    order: "created_at.desc",
    limit: "100"
  });
  return (rows || []).map((row) => metadata(row, request));
}

export async function createPrototype(ownerId, input, request) {
  const values = validatePrototype(input);
  const rows = await requestTable("showspace_prototypes", { select: "id,title,project,description,created_at" }, {
    method: "POST",
    prefer: "return=representation",
    body: [{ owner_id: ownerId, ...values }]
  });
  if (!rows?.[0]) throw new ApiError(502, "Supabase did not return the saved prototype.");
  return metadata(rows[0], request);
}

export async function getPublicPrototype(id, request) {
  if (!UUID_RE.test(id)) return null;
  const rows = await requestTable("showspace_prototypes", {
    select: "id,title,project,description,html,created_at,expires_at",
    id: `eq.${id}`,
    revoked_at: "is.null",
    limit: "1"
  });
  const record = rows?.[0];
  if (!record || (record.expires_at && Date.parse(record.expires_at) <= Date.now())) return null;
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
