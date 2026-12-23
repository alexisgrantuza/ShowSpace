import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createShowSpaceMcpHandler } from "./lib/mcp-http.mjs";
import { sendWebResponse, toWebRequest } from "./lib/node-http-adapter.mjs";
import { ApiError } from "./lib/errors.mjs";
import { sendJson } from "./lib/api-response.mjs";
import { sendApiError } from "./lib/observability.mjs";
import { LIMITS, validatePrototypeInput, validatePrototypePatchInput } from "./lib/validation.mjs";
import { SERVER_INFO } from "./lib/mcp-tools.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.SHOWSPACE_DATA_DIR || path.join(ROOT, "data", "prototypes");
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);
const MAX_BODY_BYTES = LIMITS.MAX_HTML_BYTES + 64 * 1024;
const PUBLIC_BASE = (process.env.SHOWSPACE_PUBLIC_URL || "http://localhost:" + PORT).replace(/\/+$/, "");

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp"
};

await mkdir(DATA_DIR, { recursive: true });

function sendText(response, status, text, type = "text/plain; charset=utf-8") {
  response.writeHead(status, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  });
  response.end(text);
}

function hashHtml(html) {
  return createHash("sha256").update(html, "utf8").digest("hex");
}

function metadata(record) {
  const createdAt = record.createdAt || null;
  return {
    id: record.id,
    title: record.title,
    project: record.project,
    description: record.description || "",
    visibility: record.visibility || "private",
    expiresAt: record.expiresAt || null,
    createdAt,
    updatedAt: record.updatedAt || createdAt,
    version: Number(record.version) || 1,
    reviewUrl: PUBLIC_BASE + "/p/" + record.id
  };
}

function isActive(record) {
  if (!record || record.revokedAt) return false;
  return !record.expiresAt || Date.parse(record.expiresAt) > Date.now();
}

function validId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new ApiError(413, "Request body is too large. Prototype HTML must be 2 MB or smaller.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJson(request) {
  const text = await readBody(request);
  if (!text) throw new ApiError(400, "Request body must be valid JSON.");
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.");
  }
}

async function getRecord(id) {
  if (!validId(id)) return null;
  try {
    return JSON.parse(await readFile(path.join(DATA_DIR, id + ".json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeRecord(record) {
  const destination = path.join(DATA_DIR, record.id + ".json");
  const temporary = path.join(DATA_DIR, record.id + "." + randomUUID() + ".tmp");
  await writeFile(temporary, JSON.stringify(record), { flag: "wx" });
  await rename(temporary, destination);
}

async function listRecords() {
  const names = await readdir(DATA_DIR);
  const records = await Promise.all(
    names.filter((name) => /^[0-9a-f-]+\.json$/i.test(name)).map(async (name) => {
      try {
        return JSON.parse(await readFile(path.join(DATA_DIR, name), "utf8"));
      } catch {
        return null;
      }
    })
  );
  return records
    .filter(Boolean)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || String(b.id).localeCompare(String(a.id)));
}

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function decodeCursor(cursor) {
  if (typeof cursor !== "string" || !cursor) throw new ApiError(400, "Invalid cursor.");
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const offset = Number(parsed?.offset);
    if (!Number.isInteger(offset) || offset < 0) throw new Error("bad offset");
    return offset;
  } catch {
    throw new ApiError(400, "Invalid cursor.");
  }
}

function pageRecords(records, { limit, cursor } = {}) {
  let size = LIMITS.LIST_LIMIT_DEFAULT;
  if (limit !== undefined && limit !== null && limit !== "") {
    const value = Number(limit);
    if (!Number.isInteger(value) || value < 1 || value > LIMITS.LIST_LIMIT_MAX) {
      throw new ApiError(400, `Limit must be an integer between 1 and ${LIMITS.LIST_LIMIT_MAX}.`);
    }
    size = value;
  }
  const offset = cursor ? decodeCursor(cursor) : 0;
  const active = records.filter(isActive);
  const page = active.slice(offset, offset + size).map(metadata);
  const nextCursor = offset + page.length < active.length ? encodeCursor(offset + size) : null;
  return { prototypes: page, nextCursor };
}

async function findDuplicate(values, sha) {
  const records = await listRecords();
  if (values.idempotencyKey) {
    const byKey = records.find((record) => record.idempotencyKey === values.idempotencyKey && isActive(record));
    if (byKey) return byKey;
  }
  const since = Date.now() - LIMITS.DEDUPE_WINDOW_MS;
  return records.find((record) =>
    isActive(record)
    && record.title === values.title
    && (record.visibility || "private") === values.visibility
    && (record.contentSha256 || hashHtml(record.html || "")) === sha
    && Date.parse(record.createdAt || 0) >= since
  ) || null;
}

async function createLocalPrototype(payload) {
  const values = validatePrototypeInput(payload);
  const sha = hashHtml(values.html);
  const duplicate = await findDuplicate(values, sha);
  if (duplicate) return metadata(duplicate);
  const now = new Date().toISOString();
  const record = {
    id: randomUUID(),
    title: values.title,
    project: values.project,
    description: values.description,
    html: values.html,
    visibility: values.visibility,
    expiresAt: values.expiresAt,
    createdAt: now,
    updatedAt: now,
    version: 1,
    contentSha256: sha,
    idempotencyKey: values.idempotencyKey
  };
  await writeRecord(record);
  return metadata(record);
}

async function updateLocalPrototype(id, payload) {
  if (!validId(id)) throw new ApiError(404, "Prototype not found.");
  const patch = validatePrototypePatchInput(payload);
  const record = await getRecord(id);
  if (!record || !isActive(record)) throw new ApiError(404, "Prototype not found.");

  let htmlChanged = false;
  if (patch.html !== undefined) {
    const sha = hashHtml(patch.html);
    const currentSha = record.contentSha256 || (typeof record.html === "string" ? hashHtml(record.html) : null);
    if (sha !== currentSha) {
      htmlChanged = true;
      record.html = patch.html;
      record.contentSha256 = sha;
      record.version = (Number(record.version) || 1) + 1;
    }
  }
  if (patch.title !== undefined) record.title = patch.title;
  if (patch.project !== undefined) record.project = patch.project;
  if (patch.description !== undefined) record.description = patch.description;
  if (patch.visibility !== undefined) record.visibility = patch.visibility;
  if (patch.expiresAt !== undefined) record.expiresAt = patch.expiresAt;
  if (htmlChanged || Object.keys(patch).length > 0) record.updatedAt = new Date().toISOString();
  await writeRecord(record);
  return metadata(record);
}

async function getLocalOwnedPrototype(id, { includeHtml = false } = {}) {
  const record = await getRecord(id);
  if (!record || !isActive(record)) throw new ApiError(404, "Prototype not found.");
  const result = metadata(record);
  if (includeHtml) result.html = record.html;
  return result;
}

async function revokeLocalPrototype(id) {
  if (!validId(id)) throw new ApiError(404, "Prototype not found.");
  try {
    await unlink(path.join(DATA_DIR, id + ".json"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new ApiError(404, "Prototype not found.");
  }
  return { id, revoked: true };
}

// Backend for the local /mcp endpoint, matching the shape used by lib/mcp-tools.mjs.
const localMcpBackend = {
  publish: (input) => createLocalPrototype(input),
  update: (id, patch) => updateLocalPrototype(id, patch),
  get: (id, options) => getLocalOwnedPrototype(id, options),
  list: async (options = {}) => pageRecords(await listRecords(), options),
  revoke: (id) => revokeLocalPrototype(id)
};

async function handleMcp(request, response) {
  const webRequest = await toWebRequest(request);
  const mcpHandler = createShowSpaceMcpHandler({ backend: localMcpBackend });
  const webResponse = await mcpHandler.fetch(webRequest);
  await sendWebResponse(response, webResponse);
}

async function handleApi(request, response, url) {
  const pathname = url.pathname;

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, { ok: true, name: "ShowSpace", version: SERVER_INFO.version });
    return;
  }
  if (pathname === "/api/health") {
    response.setHeader("allow", "GET");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (pathname === "/api/config" && request.method === "GET") {
    sendJson(response, 200, { supabaseUrl: "", supabaseAnonKey: "", authEnabled: false });
    return;
  }

  if (pathname === "/api/gallery" && request.method === "GET") {
    const records = await listRecords();
    sendJson(response, 200, { mine: records.filter(isActive).map(metadata), shared: [] });
    return;
  }

  if (pathname === "/api/prototypes" && request.method === "GET") {
    const records = await listRecords();
    if (url.searchParams.has("limit") || url.searchParams.has("cursor")) {
      sendJson(response, 200, pageRecords(records, {
        limit: url.searchParams.get("limit") ?? undefined,
        cursor: url.searchParams.get("cursor") ?? undefined
      }));
      return;
    }
    sendJson(response, 200, records.filter(isActive).map(metadata));
    return;
  }

  if (pathname === "/api/prototypes" && request.method === "POST") {
    const record = await createLocalPrototype(await readJson(request));
    sendJson(response, 201, record);
    return;
  }

  const match = pathname.match(/^\/api\/prototypes\/([^/]+)$/);
  const id = match ? decodeURIComponent(match[1]) : "";
  if (match && request.method === "GET") {
    const record = await getRecord(id);
    if (!record || !isActive(record)) {
      sendJson(response, 404, { error: "Prototype not found." });
      return;
    }
    sendJson(response, 200, { ...metadata(record), html: record.html });
    return;
  }

  if (match && request.method === "PATCH") {
    const record = await updateLocalPrototype(id, await readJson(request));
    sendJson(response, 200, record);
    return;
  }

  if (match && request.method === "DELETE") {
    sendJson(response, 200, await revokeLocalPrototype(id));
    return;
  }

  if (match) {
    response.setHeader("allow", "GET, PATCH, DELETE");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  sendJson(response, 404, { error: "Not found." });
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(ROOT, "." + decodeURIComponent(requested));
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) {
    sendText(response, 403, "Forbidden");
    return;
  }
  try {
    const contents = await readFile(resolved);
    const type = MIME_TYPES[path.extname(resolved).toLowerCase()] || "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "no-cache"
    });
    response.end(contents);
  } catch (error) {
    sendText(response, error.code === "ENOENT" ? 404 : 500, error.code === "ENOENT" ? "Not found" : "Could not read file");
  }
}

const server = http.createServer(async (request, response) => {
  let url = new URL(request.url || "/", "http://" + HOST + ":" + PORT);
  try {
    if (url.pathname === "/mcp") {
      await handleMcp(request, response);
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (/^\/p\/[0-9a-f-]{36}\/?$/i.test(url.pathname)) {
      await serveStatic(response, "/index.html");
      return;
    }
    await serveStatic(response, url.pathname);
  } catch (error) {
    if (!url.pathname.startsWith("/api/")) {
      if (!response.headersSent) sendJson(response, typeof error?.status === "number" ? error.status : 500, { error: error instanceof Error ? error.message : "ShowSpace could not complete the request." });
      else response.destroy(error);
      return;
    }
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    sendApiError(response, error, "local.api", request);
  }
});

server.listen(PORT, HOST, () => {
  console.log("ShowSpace is running at http://" + HOST + ":" + PORT);
  console.log("Prototype files are stored in " + DATA_DIR);
});
