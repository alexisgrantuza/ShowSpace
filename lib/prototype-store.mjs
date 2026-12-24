import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ApiError } from "./errors.mjs";
import { LIMITS, validatePrototypeInput, validatePrototypePatchInput, validateTokenInput, maxPrototypesPerUser, storageQuotaBytes, writeRateLimit } from "./validation.mjs";
import {
  getPublicAuthKey,
  getPublicConfig,
  getSupabaseConfig,
  requestTable,
  uploadObject,
  downloadObject,
  deleteObjects,
  listAllObjects
} from "./supabase.mjs";
import { logEvent } from "./observability.mjs";
import { publicBase } from "./public-url.mjs";
import {
  authenticateOAuthAccessToken,
  cleanupOAuth,
  listOAuthGrants,
  revokeOAuthGrant
} from "./oauth.mjs";

export { ApiError } from "./errors.mjs";
export { getPublicConfig } from "./supabase.mjs";
export { sendJson } from "./api-response.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LIST_COLUMNS = "id,title,project,description,visibility,version,created_at,updated_at,expires_at,revoked_at";
const FULL_COLUMNS = `${LIST_COLUMNS},owner_id,storage_key,content_sha256,content_bytes,html,idempotency_key`;
const DEFAULT_ACTOR = { actorType: "session", actorId: null };

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function tokenHash(token) {
  return sha256Hex(token);
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function normalizeActor(actor) {
  if (!actor || typeof actor !== "object") return DEFAULT_ACTOR;
  return {
    actorType: actor.actorType === "token" || actor.actorType === "oauth" ? actor.actorType : "session",
    actorId: actor.actorId || null
  };
}

function isActive(row) {
  if (!row || row.revoked_at) return false;
  return !row.expires_at || Date.parse(row.expires_at) > Date.now();
}

function contentBytes(row) {
  if (row.content_bytes !== null && row.content_bytes !== undefined) return Number(row.content_bytes) || 0;
  if (typeof row.html === "string") return Buffer.byteLength(row.html, "utf8");
  return 0;
}

function metadata(record, request) {
  const base = publicBase(request);
  const createdAt = record.created_at || record.createdAt || null;
  return {
    id: record.id,
    title: record.title,
    project: record.project,
    description: record.description,
    visibility: record.visibility || "private",
    expiresAt: record.expires_at || null,
    createdAt,
    updatedAt: record.updated_at || record.updatedAt || createdAt,
    version: Number(record.version) || 1,
    reviewUrl: base ? `${base}/p/${record.id}` : `/p/${record.id}`
  };
}

function mapToken(row) {
  const expired = Boolean(row.expires_at && Date.parse(row.expires_at) <= Date.now());
  const revoked = Boolean(row.revoked_at);
  return {
    id: row.id,
    kind: "token",
    label: row.label,
    createdAt: row.created_at || null,
    lastUsedAt: row.last_used_at || null,
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    revoked,
    expired,
    active: !revoked && !expired
  };
}

function mapOAuthGrant(row) {
  const expired = Boolean(row.expires_at && Date.parse(row.expires_at) <= Date.now());
  const revoked = Boolean(row.revoked_at);
  const clientName = row.client_name || row.client_id || "MCP client";
  return {
    id: row.id,
    kind: "oauth",
    clientId: row.client_id || null,
    label: `${clientName} (OAuth)`,
    createdAt: row.created_at || null,
    lastUsedAt: row.last_used_at || null,
    expiresAt: row.expires_at || null,
    revokedAt: row.revoked_at || null,
    revoked,
    expired,
    active: !revoked && !expired
  };
}

function newestFirst(left, right) {
  const leftTime = left.createdAt ? Date.parse(left.createdAt) : 0;
  const rightTime = right.createdAt ? Date.parse(right.createdAt) : 0;
  return rightTime - leftTime;
}

function requestQuery(request) {
  if (request?.query && typeof request.query === "object") return request.query;
  try {
    const url = new URL(request?.url || "", "http://localhost");
    return Object.fromEntries(url.searchParams.entries());
  } catch {
    return {};
  }
}

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function decodeCursor(cursor) {
  const value = firstValue(cursor);
  if (typeof value !== "string" || !value) throw new ApiError(400, "Invalid cursor. Use nextCursor from a previous list_prototypes result.");
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const offset = Number(parsed?.offset);
    if (!Number.isInteger(offset) || offset < 0) throw new Error("bad offset");
    return offset;
  } catch {
    throw new ApiError(400, "Invalid cursor. Use nextCursor from a previous list_prototypes result.");
  }
}

export function parseListQuery(query = {}) {
  let limit = LIMITS.LIST_LIMIT_DEFAULT;
  const rawLimit = firstValue(query.limit);
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== "") {
    const value = Number(rawLimit);
    if (!Number.isInteger(value) || value < 1 || value > LIMITS.LIST_LIMIT_MAX) {
      throw new ApiError(400, `Limit must be an integer between 1 and ${LIMITS.LIST_LIMIT_MAX}.`);
    }
    limit = value;
  }
  const rawCursor = firstValue(query.cursor);
  const offset = rawCursor !== undefined && rawCursor !== null && rawCursor !== "" ? decodeCursor(rawCursor) : 0;
  return { limit, cursor: offset > 0 ? encodeCursor(offset) : null };
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

async function verifySupabaseSession(accessToken) {
  const { supabaseUrl, secretKey } = getSupabaseConfig();
  const apiKey = getPublicAuthKey() || secretKey;
  let response;
  try {
    response = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: apiKey,
        authorization: `Bearer ${accessToken}`,
        accept: "application/json"
      }
    });
  } catch {
    throw new ApiError(502, "ShowSpace could not reach its auth service.");
  }
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new ApiError(502, "ShowSpace could not verify the signed-in session.");
  const payload = await response.json().catch(() => null);
  return typeof payload?.id === "string" ? payload.id : null;
}

// Resolves either a ShowSpace personal token (ss_live_...) or a Supabase Auth
// session access token into an actor context used for scoping and audit logs.
export async function authenticateActor(request) {
  const header = request?.headers?.authorization || request?.headers?.Authorization || "";
  const value = String(header).trim();

  const oauthMatch = /^Bearer\s+(ss_oauth_[A-Za-z0-9_-]{20,})$/i.exec(value);
  if (oauthMatch) {
    return authenticateOAuthAccessToken(oauthMatch[1], request);
  }

  const tokenMatch = /^Bearer\s+(ss_live_[A-Za-z0-9_-]{40,})$/i.exec(value);
  if (tokenMatch) {
    const rows = await requestTable(
      "showspace_api_tokens",
      {
        token_hash: `eq.${tokenHash(tokenMatch[1])}`,
        revoked_at: "is.null"
      },
      { select: "id,owner_id,expires_at", limit: 1 }
    );
    const row = rows?.[0];
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
    try {
      await requestTable(
        "showspace_api_tokens",
        { id: `eq.${row.id}` },
        { method: "PATCH", body: { last_used_at: new Date().toISOString() }, prefer: "return=minimal" }
      );
    } catch (error) {
      logEvent("warn", "auth.token_touch", { message: error instanceof Error ? error.message : String(error) });
    }
    return { userId: row.owner_id, actorType: "token", actorId: row.id };
  }

  const sessionMatch = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(value);
  if (sessionMatch) {
    const userId = await verifySupabaseSession(sessionMatch[1]);
    return userId ? { userId, actorType: "session", actorId: null } : null;
  }
  return null;
}

export async function authenticateRequest(request) {
  const actor = await authenticateActor(request);
  return actor?.userId || null;
}

/* ------------------------------------------------------------------ */
/* Audit, usage, quotas                                                */
/* ------------------------------------------------------------------ */

async function recordUsage(ownerId, action, bytes = 0) {
  try {
    await requestTable(
      "showspace_usage_events",
      {},
      {
        method: "POST",
        prefer: "return=minimal",
        body: [{ owner_id: ownerId, action, bytes: Number.isFinite(bytes) ? bytes : 0 }]
      }
    );
  } catch (error) {
    logEvent("warn", "store.usage_log", { message: error instanceof Error ? error.message : String(error) });
  }
}

async function recordAudit(ownerId, actor, { prototypeId = null, action, metadata: details = {} }) {
  const resolved = normalizeActor(actor);
  try {
    await requestTable(
      "showspace_audit_log",
      {},
      {
        method: "POST",
        prefer: "return=minimal",
        body: [{
          owner_id: ownerId,
          prototype_id: prototypeId,
          action,
          actor_type: resolved.actorType,
          actor_id: resolved.actorId,
          metadata: details || {}
        }]
      }
    );
  } catch (error) {
    logEvent("warn", "store.audit_log", { message: error instanceof Error ? error.message : String(error) });
  }
}

async function enforceWriteRateLimit(ownerId) {
  const limit = writeRateLimit();
  const since = new Date(Date.now() - LIMITS.RATE_WINDOW_MS).toISOString();
  const rows = await requestTable(
    "showspace_usage_events",
    {
      owner_id: `eq.${ownerId}`,
      created_at: `gte.${since}`
    },
    { select: "id", limit: 1000 }
  );
  if ((rows?.length || 0) >= limit) {
    throw new ApiError(
      429,
      `Too many prototype writes. The limit is ${limit} writes per minute; wait a minute and try again.`,
      { code: "rate_limited", retryAfter: 60 }
    );
  }
}

async function fetchAllRows(table, filters, { select, order } = {}) {
  const results = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const rows = await requestTable(table, filters || {}, { select, order, limit: pageSize, offset });
    if (!Array.isArray(rows) || rows.length === 0) break;
    results.push(...rows);
    if (rows.length < pageSize) break;
  }
  return results;
}

async function enforcePrototypeQuota(ownerId) {
  const max = maxPrototypesPerUser();
  const rows = await requestTable(
    "showspace_prototypes",
    { owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    { select: "id" }
  );
  if ((rows?.length || 0) >= max) {
    throw new ApiError(
      429,
      `Prototype quota reached: an account can keep up to ${max} active prototypes. Revoke old prototypes to free space.`,
      { code: "quota_exceeded" }
    );
  }
}

async function enforceStorageQuota(ownerId, additionalBytes) {
  if (!additionalBytes || additionalBytes <= 0) return;
  const quota = storageQuotaBytes();
  const activeRows = await fetchAllRows(
    "showspace_prototypes",
    { owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    { select: "id,storage_key,content_bytes,html", order: "created_at.asc" }
  );
  const activeIds = new Set();
  const countedKeys = new Set();
  let used = 0;
  for (const row of activeRows) {
    if (!row?.id) continue;
    activeIds.add(row.id);
    if (row.storage_key) {
      if (countedKeys.has(row.storage_key)) continue;
      countedKeys.add(row.storage_key);
      used += contentBytes(row);
    } else {
      // Legacy inline-HTML row (no Storage object).
      used += contentBytes(row);
    }
  }
  if (activeIds.size) {
    // Retained versions are real Storage objects until cleanup purges a
    // revoked/expired prototype, so count each distinct object once.
    const versions = await fetchAllRows(
      "showspace_prototype_versions",
      { owner_id: `eq.${ownerId}` },
      { select: "prototype_id,storage_key,content_bytes", order: "created_at.asc" }
    );
    for (const version of versions) {
      if (!activeIds.has(version.prototype_id)) continue;
      if (!version.storage_key || countedKeys.has(version.storage_key)) continue;
      countedKeys.add(version.storage_key);
      used += Number(version.content_bytes) || 0;
    }
  }
  if (used + additionalBytes > quota) {
    throw new ApiError(
      429,
      `Storage quota exceeded: ${formatBytes(used)} of ${formatBytes(quota)} used by active prototypes and their retained versions. Revoke old prototypes to free space.`,
      { code: "storage_quota_exceeded" }
    );
  }
}

/* ------------------------------------------------------------------ */
/* Content                                                             */
/* ------------------------------------------------------------------ */

async function readPrototypeHtml(record) {
  if (record.storage_key) {
    const html = await downloadObject(record.storage_key);
    if (html === null) throw new ApiError(502, "The prototype content is missing from ShowSpace Storage.", { code: "storage_missing" });
    return html;
  }
  if (typeof record.html === "string") return record.html;
  throw new ApiError(404, "Prototype not found.");
}

async function findIdempotentPrototype(ownerId, key) {
  const rows = await requestTable(
    "showspace_prototypes",
    {
      owner_id: `eq.${ownerId}`,
      idempotency_key: `eq.${key}`,
      revoked_at: "is.null"
    },
    { select: LIST_COLUMNS, order: "created_at.desc", limit: 1 }
  );
  return rows?.[0] || null;
}

async function findRecentDuplicate(ownerId, values, sha) {
  const since = new Date(Date.now() - LIMITS.DEDUPE_WINDOW_MS).toISOString();
  const rows = await requestTable(
    "showspace_prototypes",
    {
      owner_id: `eq.${ownerId}`,
      content_sha256: `eq.${sha}`,
      revoked_at: "is.null",
      created_at: `gte.${since}`
    },
    { select: LIST_COLUMNS, order: "created_at.desc", limit: 20 }
  );
  return (rows || []).find((row) =>
    isActive(row)
    && row.title === values.title
    && (row.visibility || "private") === values.visibility
  ) || null;
}

/* ------------------------------------------------------------------ */
/* Prototype CRUD                                                      */
/* ------------------------------------------------------------------ */

export async function createPrototype(ownerId, input, request, actor) {
  const values = validatePrototypeInput(input);
  const sha = sha256Hex(values.html);
  const bytes = Buffer.byteLength(values.html, "utf8");

  if (values.idempotencyKey) {
    const existing = await findIdempotentPrototype(ownerId, values.idempotencyKey);
    if (existing && isActive(existing)) return metadata(existing, request);
  }
  const duplicate = await findRecentDuplicate(ownerId, values, sha);
  if (duplicate) return metadata(duplicate, request);

  await enforceWriteRateLimit(ownerId);
  await enforcePrototypeQuota(ownerId);
  await enforceStorageQuota(ownerId, bytes);

  const id = randomUUID();
  const version = 1;
  const storageKey = `${ownerId}/${id}/v${version}.html`;
  await uploadObject(storageKey, values.html, { contentType: "text/html; charset=utf-8" });

  const now = new Date().toISOString();
  let rows;
  try {
    rows = await requestTable(
      "showspace_prototypes",
      {},
      {
        method: "POST",
        prefer: "return=representation",
        select: LIST_COLUMNS,
        body: [{
          id,
          owner_id: ownerId,
          title: values.title,
          project: values.project,
          description: values.description,
          html: null,
          storage_key: storageKey,
          content_sha256: sha,
          content_bytes: bytes,
          version,
          visibility: values.visibility,
          expires_at: values.expiresAt,
          idempotency_key: values.idempotencyKey,
          created_at: now,
          updated_at: now,
          revoked_at: null
        }]
      }
    );
  } catch (error) {
    await deleteObjects([storageKey]).catch(() => {});
    if (error instanceof ApiError && error.status === 409 && values.idempotencyKey) {
      const existing = await findIdempotentPrototype(ownerId, values.idempotencyKey);
      if (existing && isActive(existing)) return metadata(existing, request);
    }
    throw error;
  }

  const saved = rows?.[0];
  if (!saved) {
    await deleteObjects([storageKey]).catch(() => {});
    throw new ApiError(502, "ShowSpace did not return the saved prototype.");
  }

  const background = await Promise.allSettled([
    requestTable(
      "showspace_prototype_versions",
      {},
      {
        method: "POST",
        prefer: "return=minimal",
        body: [{
          prototype_id: id,
          owner_id: ownerId,
          version,
          storage_key: storageKey,
          content_sha256: sha,
          content_bytes: bytes
        }]
      }
    ),
    recordUsage(ownerId, "publish", bytes),
    recordAudit(ownerId, actor, {
      prototypeId: id,
      action: "publish",
      metadata: { version, visibility: values.visibility, bytes }
    })
  ]);
  for (const result of background) {
    if (result.status === "rejected") {
      logEvent("warn", "store.publish_side_effect", { message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    }
  }
  return metadata(saved, request);
}

export async function updatePrototype(ownerId, id, input, request, actor) {
  if (!UUID_RE.test(String(id))) throw new ApiError(404, "Prototype not found.");
  const patch = validatePrototypePatchInput(input);

  const rows = await requestTable(
    "showspace_prototypes",
    { id: `eq.${id}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    { select: FULL_COLUMNS, limit: 1 }
  );
  const current = rows?.[0];
  if (!current || !isActive(current)) throw new ApiError(404, "Prototype not found.");

  await enforceWriteRateLimit(ownerId);

  let htmlChanged = false;
  let newSha = null;
  let newBytes = 0;
  let newVersion = Number(current.version) || 1;
  let newStorageKey = null;

  if (patch.html !== undefined) {
    newSha = sha256Hex(patch.html);
    newBytes = Buffer.byteLength(patch.html, "utf8");
    const currentSha = current.content_sha256
      || (typeof current.html === "string" ? sha256Hex(current.html) : null);
    if (newSha !== currentSha) {
      htmlChanged = true;
      newVersion = (Number(current.version) || 1) + 1;
      newStorageKey = `${ownerId}/${id}/v${newVersion}.html`;
      // Storage-backed current versions are retained in version history, so
      // the full new object counts toward the quota. Updating a legacy inline
      // row replaces its inline bytes with a Storage object instead.
      const replacedBytes = current.storage_key ? 0 : contentBytes(current);
      await enforceStorageQuota(ownerId, Math.max(0, newBytes - replacedBytes));
      await uploadObject(newStorageKey, patch.html, { contentType: "text/html; charset=utf-8" });
    }
  }

  const now = new Date().toISOString();
  const changes = { updated_at: now };
  if (patch.title !== undefined) changes.title = patch.title;
  if (patch.project !== undefined) changes.project = patch.project;
  if (patch.description !== undefined) changes.description = patch.description;
  if (patch.visibility !== undefined) changes.visibility = patch.visibility;
  if (patch.expiresAt !== undefined) changes.expires_at = patch.expiresAt;
  if (htmlChanged) {
    changes.html = null;
    changes.storage_key = newStorageKey;
    changes.content_sha256 = newSha;
    changes.content_bytes = newBytes;
    changes.version = newVersion;
  }

  let savedRows;
  try {
    savedRows = await requestTable(
      "showspace_prototypes",
      { id: `eq.${id}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
      { method: "PATCH", prefer: "return=representation", select: LIST_COLUMNS, body: changes }
    );
  } catch (error) {
    if (newStorageKey) await deleteObjects([newStorageKey]).catch(() => {});
    throw error;
  }
  const saved = savedRows?.[0];
  if (!saved) throw new ApiError(404, "Prototype not found.");

  const background = await Promise.allSettled([
    htmlChanged
      ? requestTable(
        "showspace_prototype_versions",
        {},
        {
          method: "POST",
          prefer: "return=minimal",
          body: [{
            prototype_id: id,
            owner_id: ownerId,
            version: newVersion,
            storage_key: newStorageKey,
            content_sha256: newSha,
            content_bytes: newBytes
          }]
        }
      )
      : Promise.resolve(),
    recordUsage(ownerId, "update", htmlChanged ? newBytes : 0),
    recordAudit(ownerId, actor, {
      prototypeId: id,
      action: "update",
      metadata: {
        version: newVersion,
        htmlChanged,
        fields: Object.keys(patch),
        ...(htmlChanged ? { bytes: newBytes } : {})
      }
    })
  ]);
  for (const result of background) {
    if (result.status === "rejected") {
      logEvent("warn", "store.update_side_effect", { message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
    }
  }
  return metadata(saved, request);
}

export async function getOwnedPrototype(ownerId, id, { includeHtml = false } = {}, request = null) {
  if (!UUID_RE.test(String(id))) throw new ApiError(404, "Prototype not found.");
  const rows = await requestTable(
    "showspace_prototypes",
    { id: `eq.${id}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    { select: FULL_COLUMNS, limit: 1 }
  );
  const record = rows?.[0];
  if (!record || !isActive(record)) throw new ApiError(404, "Prototype not found.");
  const result = metadata(record, request);
  if (includeHtml) result.html = await readPrototypeHtml(record);
  return result;
}

export async function getPublicPrototype(id, request, viewerId = null) {
  if (!UUID_RE.test(String(id))) return null;
  const rows = await requestTable(
    "showspace_prototypes",
    { id: `eq.${id}` },
    { select: FULL_COLUMNS, limit: 1 }
  );
  const record = rows?.[0];
  if (!isActive(record)) return null;

  const visibility = record.visibility || "private";
  const isOwner = Boolean(viewerId) && viewerId === record.owner_id;
  const canView =
    isOwner
    || visibility === "public_link"
    || (visibility === "workspace" && Boolean(viewerId));
  if (!canView) return null;

  const html = await readPrototypeHtml(record);
  return { ...metadata(record, request), html };
}

export async function revokePrototype(ownerId, id, actor) {
  if (!UUID_RE.test(String(id))) return false;
  const now = new Date().toISOString();
  const rows = await requestTable(
    "showspace_prototypes",
    { id: `eq.${id}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    {
      method: "PATCH",
      prefer: "return=representation",
      select: "id",
      body: { revoked_at: now, updated_at: now }
    }
  );
  if (!rows?.length) return false;
  await recordAudit(ownerId, actor, { prototypeId: id, action: "revoke", metadata: {} });
  return true;
}

/* ------------------------------------------------------------------ */
/* Listing                                                             */
/* ------------------------------------------------------------------ */

async function listPage(filters, { limit = LIMITS.LIST_LIMIT_DEFAULT, cursor = null } = {}, request) {
  const safeLimit = Number(limit === undefined || limit === null ? LIMITS.LIST_LIMIT_DEFAULT : limit);
  if (!Number.isInteger(safeLimit) || safeLimit < 1 || safeLimit > LIMITS.LIST_LIMIT_MAX) {
    throw new ApiError(400, `Limit must be an integer between 1 and ${LIMITS.LIST_LIMIT_MAX}.`);
  }
  const offset = cursor ? decodeCursor(cursor) : 0;
  const rows = await requestTable(
    "showspace_prototypes",
    filters,
    { select: LIST_COLUMNS, order: "created_at.desc,id.desc", limit: safeLimit, offset }
  );
  const prototypes = (rows || []).filter(isActive).map((row) => metadata(row, request));
  const nextCursor = rows && rows.length === safeLimit ? encodeCursor(offset + rows.length) : null;
  return { prototypes, nextCursor };
}

export async function listOwnedPage(ownerId, options = {}, request) {
  return listPage(
    { owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    { limit: options.limit, cursor: options.cursor || null },
    request
  );
}

export async function listOwnedPrototypes(ownerId, request) {
  const results = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const result = await listOwnedPage(ownerId, { limit: LIMITS.LIST_LIMIT_MAX, cursor }, request);
    results.push(...result.prototypes);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return results;
}

// In the single-owner + signed-in-viewers model (D-2), "Shared with me" is
// active workspace-visible prototypes owned by other users.
export async function listSharedPrototypes(viewerId, request) {
  const results = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const result = await listPage(
      {
        owner_id: `neq.${viewerId}`,
        visibility: "eq.workspace",
        revoked_at: "is.null"
      },
      { limit: LIMITS.LIST_LIMIT_MAX, cursor },
      request
    );
    results.push(...result.prototypes);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* API tokens                                                          */
/* ------------------------------------------------------------------ */

const TOKEN_COLUMNS = "id,label,created_at,last_used_at,expires_at,revoked_at";

export async function listApiTokens(ownerId) {
  const rows = await requestTable(
    "showspace_api_tokens",
    { owner_id: `eq.${ownerId}` },
    { select: TOKEN_COLUMNS, order: "created_at.desc" }
  );
  const grants = await listOAuthGrants(ownerId);
  return [...(rows || []).map(mapToken), ...(grants || []).map(mapOAuthGrant)].sort(newestFirst);
}

export async function createApiToken(ownerId, input, actor) {
  const { label, expiresAt } = validateTokenInput(input);
  const token = `ss_live_${randomBytes(32).toString("base64url")}`;
  const id = randomUUID();
  const rows = await requestTable(
    "showspace_api_tokens",
    {},
    {
      method: "POST",
      prefer: "return=representation",
      select: TOKEN_COLUMNS,
      body: [{
        id,
        owner_id: ownerId,
        token_hash: tokenHash(token),
        label,
        expires_at: expiresAt
      }]
    }
  );
  const saved = rows?.[0];
  if (!saved) throw new ApiError(502, "ShowSpace did not return the created token.");
  await recordAudit(ownerId, actor, {
    action: "token.create",
    metadata: { tokenId: saved.id, label, expiresAt }
  });
  return { ...mapToken(saved), token };
}

export async function revokeApiToken(ownerId, tokenId, actor) {
  if (!UUID_RE.test(String(tokenId))) return false;
  const rows = await requestTable(
    "showspace_api_tokens",
    { id: `eq.${tokenId}`, owner_id: `eq.${ownerId}`, revoked_at: "is.null" },
    {
      method: "PATCH",
      prefer: "return=representation",
      select: "id,label",
      body: { revoked_at: new Date().toISOString() }
    }
  );
  if (rows?.length) {
    await recordAudit(ownerId, actor, {
      action: "token.revoke",
      metadata: { tokenId, label: rows[0].label || undefined }
    });
    return true;
  }
  // Not a personal token: try revoking an OAuth grant (and all its tokens).
  const grant = await revokeOAuthGrant(ownerId, String(tokenId));
  if (!grant) return false;
  const label = grant.client_name ? `${grant.client_name} (OAuth)` : undefined;
  await recordAudit(ownerId, actor, {
    action: "token.revoke",
    metadata: {
      grantId: grant.id,
      clientId: grant.client_id || undefined,
      label,
      via: "oauth"
    }
  });
  return true;
}

/* ------------------------------------------------------------------ */
/* Cleanup                                                             */
/* ------------------------------------------------------------------ */

export async function runCleanup({ now = new Date() } = {}) {
  const nowMs = now.getTime();
  const nowIso = new Date(nowMs).toISOString();

  const allPrototypes = await fetchAllRows(
    "showspace_prototypes",
    {},
    { select: "id,owner_id,storage_key,revoked_at,expires_at", order: "created_at.asc" }
  );
  const purgeRows = allPrototypes.filter((row) =>
    Boolean(row.revoked_at) || Boolean(row.expires_at && Date.parse(row.expires_at) <= nowMs)
  );

  let purgedPrototypes = 0;
  let deletedStorageObjects = 0;
  for (const row of purgeRows) {
    const prefix = `${row.owner_id}/${row.id}`;
    const keys = new Set();
    if (row.storage_key) keys.add(row.storage_key);
    try {
      const listed = await listAllObjects(prefix);
      for (const key of listed) keys.add(key);
    } catch (error) {
      logEvent("warn", "cleanup.list_prefix", { message: error instanceof Error ? error.message : String(error) });
    }
    if (keys.size) {
      try {
        deletedStorageObjects += await deleteObjects([...keys]);
      } catch (error) {
        logEvent("warn", "cleanup.delete_prefix", { message: error instanceof Error ? error.message : String(error) });
      }
    }
    await requestTable("showspace_prototypes", { id: `eq.${row.id}` }, { method: "DELETE", prefer: "return=minimal" });
    purgedPrototypes += 1;
  }

  const remaining = await fetchAllRows("showspace_prototypes", {}, { select: "storage_key" });
  const versions = await fetchAllRows("showspace_prototype_versions", {}, { select: "storage_key" });
  const activeKeys = new Set();
  for (const row of [...remaining, ...versions]) {
    if (row?.storage_key) activeKeys.add(row.storage_key);
  }
  const storedKeys = await listAllObjects("");
  const orphanKeys = storedKeys.filter((key) => !activeKeys.has(key));
  let orphanedStorageObjects = 0;
  if (orphanKeys.length) {
    orphanedStorageObjects = await deleteObjects(orphanKeys);
  }

  const usageCutoff = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const deletedUsage = await requestTable(
    "showspace_usage_events",
    { created_at: `lt.${usageCutoff}` },
    { method: "DELETE", prefer: "return=representation", select: "id" }
  );
  const deletedUsageEvents = Array.isArray(deletedUsage) ? deletedUsage.length : 0;
  const oauth = await cleanupOAuth({ now });

  return {
    ok: true,
    ranAt: nowIso,
    purgedPrototypes,
    deletedStorageObjects,
    orphanedStorageObjects,
    deletedUsageEvents,
    deletedOAuthCodes: oauth.deletedOAuthCodes,
    deletedOAuthTokens: oauth.deletedOAuthTokens,
    deletedOAuthGrants: oauth.deletedOAuthGrants,
    deletedOAuthClients: oauth.deletedOAuthClients
  };
}

/* ------------------------------------------------------------------ */
/* Request helpers                                                     */
/* ------------------------------------------------------------------ */

export function readJsonBody(request) {
  if (request.body && typeof request.body === "object" && !Array.isArray(request.body) && !Buffer.isBuffer(request.body)) {
    return request.body;
  }
  if (Buffer.isBuffer(request.body)) {
    try {
      return JSON.parse(request.body.toString("utf8"));
    } catch {
      throw new ApiError(400, "Request body must be valid JSON.");
    }
  }
  if (typeof request.body === "string") {
    try {
      return JSON.parse(request.body);
    } catch {
      throw new ApiError(400, "Request body must be valid JSON.");
    }
  }
  throw new ApiError(400, "Request body must be valid JSON.");
}
