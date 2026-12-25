import http from "node:http";
import { randomUUID } from "node:crypto";

const RESERVED_PARAMS = new Set(["select", "order", "limit", "offset", "columns", "on_conflict"]);
const BUCKET = "showspace-prototypes";
const STORAGE_PREFIX = "/storage/v1";
const TABLE_MAP = {
  showspace_api_tokens: "tokens",
  showspace_prototypes: "prototypes",
  showspace_prototype_versions: "versions",
  showspace_audit_log: "audit",
  showspace_usage_events: "usage",
  showspace_oauth_clients: "oauthClients",
  showspace_oauth_grants: "oauthGrants",
  showspace_oauth_codes: "oauthCodes",
  showspace_oauth_tokens: "oauthTokens"
};

function selectFields(rows, columns) {
  if (!columns || columns === "*") return rows;
  const fields = columns.split(",").map((field) => field.trim()).filter(Boolean);
  return rows.map((row) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null])));
}

function matchesFilter(row, key, value) {
  if (value === "is.null") return row[key] === null || row[key] === undefined;
  const separator = value.indexOf(".");
  if (separator === -1) throw new Error(`Unsupported filter in mock Supabase: ${key}=${value}`);
  const operator = value.slice(0, separator);
  const target = value.slice(separator + 1);
  const actual = row[key];
  const present = actual !== null && actual !== undefined;
  switch (operator) {
    case "eq":
      return present && String(actual) === target;
    case "neq":
      return !present || String(actual) !== target;
    case "lt":
      return present && String(actual) < target;
    case "lte":
      return present && String(actual) <= target;
    case "gt":
      return present && String(actual) > target;
    case "gte":
      return present && String(actual) >= target;
    case "in": {
      if (!target.startsWith("(") || !target.endsWith(")")) {
        throw new Error(`Unsupported filter in mock Supabase: ${key}=${value}`);
      }
      const values = target
        .slice(1, -1)
        .split(",")
        .map((item) => item.trim().replace(/^"|"$/g, ""));
      return present && values.includes(String(actual));
    }
    default:
      throw new Error(`Unsupported filter in mock Supabase: ${key}=${value}`);
  }
}

function matchesFilters(row, params) {
  for (const [key, value] of params.entries()) {
    if (RESERVED_PARAMS.has(key)) continue;
    if (!matchesFilter(row, key, value)) return false;
  }
  return true;
}

function applyOrder(rows, order) {
  if (!order) return rows;
  const specs = order
    .split(",")
    .map((part) => {
      const [column, direction] = part.trim().split(".");
      return { column, descending: direction === "desc" };
    })
    .filter((spec) => spec.column);
  return rows.slice().sort((left, right) => {
    for (const spec of specs) {
      const a = String(left[spec.column] ?? "");
      const b = String(right[spec.column] ?? "");
      if (a === b) continue;
      const result = a < b ? -1 : 1;
      return spec.descending ? -result : result;
    }
    return 0;
  });
}

function applyDefaults(tableName, row) {
  const now = new Date().toISOString();
  switch (tableName) {
    case "tokens":
      return {
        id: randomUUID(),
        label: "test",
        created_at: now,
        last_used_at: null,
        expires_at: null,
        revoked_at: null,
        ...row
      };
    case "prototypes": {
      const createdAt = row.created_at || now;
      return {
        id: randomUUID(),
        title: "",
        project: "Codex project",
        description: "",
        html: null,
        storage_key: null,
        content_sha256: null,
        content_bytes: null,
        version: 1,
        visibility: "private",
        created_at: createdAt,
        updated_at: createdAt,
        expires_at: null,
        revoked_at: null,
        idempotency_key: null,
        owner_id: null,
        ...row
      };
    }
    case "versions":
      return { id: randomUUID(), created_at: now, ...row };
    case "audit":
      return {
        id: randomUUID(),
        created_at: now,
        prototype_id: null,
        actor_type: "session",
        actor_id: null,
        metadata: {},
        ...row
      };
    case "usage":
      return { id: randomUUID(), created_at: now, bytes: 0, ...row };
    case "oauthClients":
      return {
        client_name: "MCP client",
        redirect_uris: [],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: "mcp:tools",
        client_uri: null,
        logo_uri: null,
        created_at: now,
        updated_at: now,
        ...row
      };
    case "oauthGrants":
      return {
        id: randomUUID(),
        client_name: null,
        scope: "mcp:tools",
        created_at: now,
        last_used_at: null,
        revoked_at: null,
        ...row
      };
    case "oauthCodes":
      return {
        id: randomUUID(),
        client_name: null,
        scope: "mcp:tools",
        code_challenge_method: "S256",
        used_at: null,
        created_at: now,
        ...row
      };
    case "oauthTokens":
      return {
        id: randomUUID(),
        last_used_at: null,
        revoked_at: null,
        created_at: now,
        ...row
      };
    default:
      return { id: randomUUID(), created_at: now, ...row };
  }
}

async function readRawBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readJsonBody(request) {
  const buffer = await readRawBody(request);
  if (!buffer.length) return null;
  return JSON.parse(buffer.toString("utf8"));
}

function sendJson(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(payload === undefined ? "" : JSON.stringify(payload));
}

function storagePrefix(prefix) {
  return String(prefix || "").replace(/^\/+|\/+$/g, "");
}

// Minimal in-memory stand-in for the Supabase PostgREST, Auth, and Storage
// endpoints that lib/prototype-store.mjs uses. Only the filters/verbs ShowSpace
// relies on are implemented; anything else fails loudly instead of pretending.
export async function startMockSupabase({
  secretKey = "sb_secret_test",
  anonKey = "sb_publishable_test",
  tokens = [],
  sessions = []
} = {}) {
  const state = {
    tokens: tokens.map((token) => ({
      id: randomUUID(),
      label: "test",
      created_at: new Date().toISOString(),
      last_used_at: null,
      expires_at: null,
      revoked_at: null,
      ...token
    })),
    prototypes: [],
    versions: [],
    audit: [],
    usage: [],
    oauthClients: [],
    oauthGrants: [],
    oauthCodes: [],
    oauthTokens: [],
    storage: new Map(),
    buckets: new Set([BUCKET]),
    sessions: new Map((sessions || []).map((session) => [
      session.access_token,
      { id: session.id, email: session.email || "user@example.test" }
    ]))
  };

  function verifyStorageAuth(request, response) {
    if (
      request.headers.apikey !== secretKey
      || request.headers.authorization !== `Bearer ${secretKey}`
    ) {
      sendJson(response, 401, { statusCode: "401", error: "Unauthorized", message: "Invalid API key" });
      return false;
    }
    if (!state.buckets.has(BUCKET)) {
      sendJson(response, 404, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
      return false;
    }
    return true;
  }

  function handleStorageList(request, response, body) {
    const prefix = storagePrefix(body?.prefix);
    const nestedPrefix = prefix ? prefix + "/" : "";
    const folders = new Map();
    const files = [];
    for (const [key, object] of state.storage.entries()) {
      if (prefix && !key.startsWith(nestedPrefix)) continue;
      const rest = key.slice(nestedPrefix.length);
      if (!rest) continue;
      const slash = rest.indexOf("/");
      if (slash === -1) {
        files.push({
          name: rest,
          id: "object-" + key,
          updated_at: object.updatedAt,
          created_at: object.createdAt,
          last_accessed_at: object.updatedAt,
          metadata: {
            eTag: object.eTag,
            size: object.size,
            mimetype: object.contentType,
            cacheControl: "3600"
          }
        });
      } else {
        const folder = rest.slice(0, slash);
        if (!folders.has(folder)) {
          folders.set(folder, {
            name: folder,
            id: null,
            updated_at: null,
            created_at: null,
            last_accessed_at: null,
            metadata: null
          });
        }
      }
    }
    const entries = [...folders.values(), ...files].sort((a, b) => a.name.localeCompare(b.name));
    const offset = Math.max(0, Number(body?.offset) || 0);
    const limit = Number(body?.limit) || 1000;
    return entries.slice(offset, offset + limit);
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");

      if (url.pathname === "/auth/v1/user") {
        const apiKey = request.headers.apikey;
        if (apiKey !== secretKey && apiKey !== anonKey) {
          sendJson(response, 401, { message: "Invalid API key" });
          return;
        }
        const authorization = String(request.headers.authorization || "");
        const match = /^Bearer\s+(.+)$/i.exec(authorization);
        const user = match ? state.sessions.get(match[1]) : null;
        if (!user) {
          sendJson(response, 401, { message: "Invalid JWT" });
          return;
        }
        sendJson(response, 200, user);
        return;
      }

      if (url.pathname.startsWith(STORAGE_PREFIX + "/")) {
        if (!verifyStorageAuth(request, response)) return;

        const listPath = `${STORAGE_PREFIX}/object/list/${BUCKET}`;
        if (url.pathname === listPath && request.method === "POST") {
          const body = await readJsonBody(request);
          sendJson(response, 200, handleStorageList(request, response, body));
          return;
        }

        const bucketPath = `${STORAGE_PREFIX}/object/${BUCKET}`;
        if (url.pathname === bucketPath && request.method === "DELETE") {
          const body = await readJsonBody(request);
          const prefixes = Array.isArray(body?.prefixes) ? body.prefixes : [];
          const deleted = [];
          for (const key of prefixes) {
            const object = state.storage.get(String(key));
            if (!object) continue;
            state.storage.delete(String(key));
            deleted.push({ name: key, id: "object-" + key });
          }
          sendJson(response, 200, deleted);
          return;
        }

        if (url.pathname.startsWith(bucketPath + "/")) {
          const key = url.pathname
            .slice((bucketPath + "/").length)
            .split("/")
            .map((part) => decodeURIComponent(part))
            .join("/");
          if (request.method === "POST") {
            const bytes = await readRawBody(request);
            const now = new Date().toISOString();
            state.storage.set(key, {
              body: bytes.toString("utf8"),
              size: bytes.length,
              contentType: String(request.headers["content-type"] || "application/octet-stream"),
              eTag: "mock-" + key,
              createdAt: now,
              updatedAt: now
            });
            sendJson(response, 200, { Key: `${BUCKET}/${key}` });
            return;
          }
          if (request.method === "GET") {
            const object = state.storage.get(key);
            if (!object) {
              sendJson(response, 404, { statusCode: "404", error: "not_found", message: "Object not found" });
              return;
            }
            response.writeHead(200, { "content-type": object.contentType });
            response.end(object.body);
            return;
          }
        }

        sendJson(response, 404, { message: "Unknown Storage endpoint" });
        return;
      }

      if (request.headers.apikey !== secretKey) {
        sendJson(response, 401, { message: "Invalid API key" });
        return;
      }
      const match = url.pathname.match(/^\/rest\/v1\/(showspace_[a-z_]+)$/);
      const tableName = match ? TABLE_MAP[match[1]] : "";
      if (!tableName || !Array.isArray(state[tableName])) {
        sendJson(response, 404, { message: "Unknown table" });
        return;
      }

      const select = url.searchParams.get("select") || "*";
      const order = url.searchParams.get("order");
      const limit = Number(url.searchParams.get("limit") || 0);
      const offset = Number(url.searchParams.get("offset") || 0);
      let rows = state[tableName].filter((row) => matchesFilters(row, url.searchParams));
      rows = applyOrder(rows, order);
      if (offset > 0) rows = rows.slice(offset);
      if (limit > 0) rows = rows.slice(0, limit);

      if (request.method === "GET") {
        sendJson(response, 200, selectFields(rows, select));
        return;
      }

      if (request.method === "POST") {
        const body = await readJsonBody(request);
        const inserted = [];
        for (const raw of (Array.isArray(body) ? body : [body || {}])) {
          if (
            tableName === "prototypes"
            && raw.idempotency_key
            && !raw.revoked_at
            && state.prototypes.some((row) =>
              !row.revoked_at
              && row.owner_id === raw.owner_id
              && row.idempotency_key === raw.idempotency_key
            )
          ) {
            sendJson(response, 409, {
              code: "23505",
              message: "duplicate key value violates unique constraint \"showspace_prototypes_owner_idempotency_idx\""
            });
            return;
          }
          inserted.push(applyDefaults(tableName, raw));
        }
        state[tableName].push(...inserted);
        sendJson(response, 201, selectFields(inserted, select));
        return;
      }

      if (request.method === "PATCH") {
        const body = await readJsonBody(request);
        for (const row of rows) Object.assign(row, body || {});
        sendJson(response, 200, selectFields(rows, select));
        return;
      }

      if (request.method === "DELETE") {
        const removedIds = new Set(rows.map((row) => row.id));
        const prototypeIds = new Set(rows.map((row) => row.id));
        state[tableName] = state[tableName].filter((row) => !rows.includes(row));
        if (tableName === "prototypes") {
          state.versions = state.versions.filter((version) => !prototypeIds.has(version.prototype_id));
          for (const entry of state.audit) {
            if (prototypeIds.has(entry.prototype_id)) entry.prototype_id = null;
          }
        }
        if (tableName === "tokens" && removedIds.size) {
          // Token rows are removed during cleanup tests; nothing else references them.
        }
        if (tableName === "oauthGrants" && removedIds.size) {
          state.oauthTokens = state.oauthTokens.filter((token) => !removedIds.has(token.grant_id));
        }
        if (tableName === "oauthClients" && removedIds.size) {
          // Client rows are not deleted by the app; nothing references them on delete.
        }
        sendJson(response, 200, selectFields(rows, select));
        return;
      }

      sendJson(response, 405, { message: "Method not supported by mock Supabase" });
    } catch (error) {
      sendJson(response, 500, { message: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    secretKey,
    anonKey,
    bucket: BUCKET,
    state,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}
