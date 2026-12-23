import { ApiError } from "./errors.mjs";

export const PROTOTYPE_BUCKET = "showspace-prototypes";

export function getSupabaseConfig() {
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !secretKey) {
    throw new ApiError(
      503,
      "ShowSpace storage is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in the server environment.",
      { code: "not_configured", isConfig: true }
    );
  }
  return { supabaseUrl, secretKey };
}

export function getPublicAuthKey() {
  return process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "";
}

export function getPublicConfig() {
  const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "") || "";
  const supabaseAnonKey = getPublicAuthKey();
  return {
    supabaseUrl,
    supabaseAnonKey,
    authEnabled: Boolean(supabaseUrl && supabaseAnonKey)
  };
}

function restHeaders(secretKey, extra = {}) {
  const headers = {
    apikey: secretKey,
    accept: "application/json",
    ...extra
  };
  // New sb_secret keys are opaque API keys, not JWTs. Legacy service_role
  // keys are JWTs and still need the Authorization header during migration.
  if (!secretKey.startsWith("sb_secret_")) headers.authorization = `Bearer ${secretKey}`;
  return headers;
}

function storageHeaders(secretKey, extra = {}) {
  return {
    apikey: secretKey,
    authorization: `Bearer ${secretKey}`,
    ...extra
  };
}

function upstreamError(response, payload, fallback) {
  const message = typeof payload?.message === "string" && payload.message
    ? payload.message
    : typeof payload?.error_description === "string" && payload.error_description
      ? payload.error_description
      : `${fallback} (HTTP ${response.status}).`;
  if (payload?.code === "23505" || response.status === 409) {
    return new ApiError(409, "That record already exists.");
  }
  const error = new ApiError(502, message);
  error.upstreamStatus = response.status;
  return error;
}

async function parseBody(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// PostgREST table access with the server-only key. `filters` are PostgREST
// query params (eq./neq./lt./lte./gt./gte./is.null), while select/order/limit/
// offset are passed explicitly through options.
export async function requestTable(table, filters = {}, options = {}) {
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  const url = new URL(`${supabaseUrl}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(filters || {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  if (options.select) url.searchParams.set("select", options.select);
  if (options.order) url.searchParams.set("order", options.order);
  if (options.limit !== undefined && options.limit !== null) url.searchParams.set("limit", String(options.limit));
  if (options.offset !== undefined && options.offset !== null) url.searchParams.set("offset", String(options.offset));

  const headers = restHeaders(secretKey, { ...(options.headers || {}) });
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.prefer) headers.prefer = options.prefer;

  let response;
  try {
    response = await fetch(url, {
      method: options.method || "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
  } catch {
    throw new ApiError(502, "ShowSpace could not reach its storage service.");
  }
  const payload = await parseBody(response);
  if (!response.ok) throw upstreamError(response, payload, "ShowSpace storage request failed");
  return payload;
}

function storageUrl(supabaseUrl, path) {
  return `${supabaseUrl}/storage/v1/${path}`;
}

function encodeKey(key) {
  return String(key)
    .replace(/^\/+/, "")
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function storageFailure(response, payload, action) {
  const upstreamMessage = typeof payload?.message === "string" ? payload.message : "";
  if (
    response.status === 404
    || /bucket.*not.*found/i.test(upstreamMessage)
    || (payload?.error === "Bucket not found")
  ) {
    return new ApiError(
      503,
      "ShowSpace prototype Storage is not configured. Apply the latest Supabase migration to create the private showspace-prototypes bucket.",
      { code: "storage_not_configured", isConfig: true }
    );
  }
  const error = new ApiError(502, `ShowSpace Storage ${action} failed (HTTP ${response.status}).`);
  error.upstreamStatus = response.status;
  error.upstreamMessage = upstreamMessage;
  return error;
}

export async function uploadObject(key, body, { contentType = "text/html; charset=utf-8" } = {}) {
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  const url = storageUrl(supabaseUrl, `object/${PROTOTYPE_BUCKET}/${encodeKey(key)}`);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: storageHeaders(secretKey, {
        "content-type": contentType,
        "cache-control": "3600",
        "x-upsert": "false"
      }),
      body
    });
  } catch {
    throw new ApiError(502, "ShowSpace could not reach its Storage service.");
  }
  const payload = await parseBody(response);
  if (!response.ok) throw storageFailure(response, payload, "upload");
  return payload;
}

export async function downloadObject(key) {
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  const encoded = encodeKey(key);
  const response = await fetch(storageUrl(supabaseUrl, `object/${PROTOTYPE_BUCKET}/${encoded}`), {
    method: "GET",
    headers: storageHeaders(secretKey, { accept: "text/html, */*" })
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (response.status === 400 && /not[_ ]found|object not found/i.test(`${payload?.error || ""} ${payload?.message || ""}`)) {
      return null;
    }
    throw storageFailure(response, payload, "download");
  }
  return response.text();
}

// Deletes stored objects. Supabase accepts up to ~1000 prefixes per call; chunk
// to stay well under that limit.
export async function deleteObjects(keys) {
  const list = Array.from(new Set((keys || []).filter((key) => typeof key === "string" && key)));
  if (!list.length) return 0;
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  let deleted = 0;
  for (let index = 0; index < list.length; index += 500) {
    const batch = list.slice(index, index + 500);
    const response = await fetch(storageUrl(supabaseUrl, `object/${PROTOTYPE_BUCKET}`), {
      method: "DELETE",
      headers: storageHeaders(secretKey, { "content-type": "application/json" }),
      body: JSON.stringify({ prefixes: batch })
    });
    const payload = await parseBody(response);
    if (!response.ok && response.status !== 404) throw storageFailure(response, payload, "delete");
    deleted += Array.isArray(payload) ? payload.length : batch.length;
  }
  return deleted;
}

export async function listObjects(prefix = "", { limit = 1000, offset = 0 } = {}) {
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  const response = await fetch(storageUrl(supabaseUrl, `object/list/${PROTOTYPE_BUCKET}`), {
    method: "POST",
    headers: storageHeaders(secretKey, { "content-type": "application/json" }),
    body: JSON.stringify({
      prefix,
      limit,
      offset,
      sortBy: { column: "name", order: "asc" }
    })
  });
  const payload = await parseBody(response);
  if (!response.ok) throw storageFailure(response, payload, "list");
  return Array.isArray(payload) ? payload : [];
}

// Walks the private prototype bucket and returns full object keys. Folders are
// represented by the Storage API as entries with a null id/metadata.
export async function listAllObjects(prefix = "") {
  const results = [];
  const pageSize = 1000;
  async function walk(folder) {
    let offset = 0;
    for (;;) {
      const entries = await listObjects(folder, { limit: pageSize, offset });
      if (!entries.length) break;
      for (const entry of entries) {
        if (!entry || typeof entry.name !== "string" || !entry.name) continue;
        if (entry.name === ".emptyFolderPlaceholder") continue;
        const key = folder ? `${folder}/${entry.name}` : entry.name;
        const isFolder = entry.id === null || entry.id === undefined || entry.metadata === null || entry.metadata === undefined;
        if (isFolder) {
          await walk(key);
        } else {
          results.push(key);
        }
      }
      if (entries.length < pageSize) break;
      offset += entries.length;
    }
  }
  await walk(String(prefix || "").replace(/^\/+|\/+$/g, ""));
  return results;
}
