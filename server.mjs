import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, "data", "prototypes");
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);
const MAX_HTML_BYTES = 300 * 1024;
const MAX_BODY_BYTES = MAX_HTML_BYTES + 16 * 1024;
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

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, status, text, type = "text/plain; charset=utf-8") {
  response.writeHead(status, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer"
  });
  response.end(text);
}

function metadata(record) {
  return {
    id: record.id,
    title: record.title,
    project: record.project,
    description: record.description,
    createdAt: record.createdAt,
    reviewUrl: PUBLIC_BASE + "/p/" + record.id
  };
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
      const error = new Error("Request is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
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
  return records.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function handleApi(request, response, pathname) {
  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, { ok: true, name: "ShowSpace" });
    return;
  }

  if (pathname === "/api/prototypes" && request.method === "GET") {
    const records = await listRecords();
    sendJson(response, 200, records.map(metadata));
    return;
  }

  if (pathname === "/api/prototypes" && request.method === "POST") {
    let payload;
    try {
      payload = JSON.parse(await readBody(request));
    } catch (error) {
      sendJson(response, error.status || 400, { error: error.status ? error.message : "Request body must be valid JSON." });
      return;
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      sendJson(response, 400, { error: "Request body must be a JSON object." });
      return;
    }

    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    const project = typeof payload.project === "string" ? payload.project.trim() : "Codex project";
    const description = typeof payload.description === "string" ? payload.description.trim() : "";
    const html = typeof payload.html === "string" ? payload.html : "";

    if (!title || title.length > 120) {
      sendJson(response, 400, { error: "Title is required and must be 120 characters or fewer." });
      return;
    }
    if (project.length > 120 || description.length > 500) {
      sendJson(response, 400, { error: "Project and description are too long." });
      return;
    }
    if (!html || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
      sendJson(response, 413, { error: "Prototype HTML is required and must be 300 KB or smaller." });
      return;
    }
    if (!/<html[\s>]/i.test(html) && !/<!doctype html/i.test(html)) {
      sendJson(response, 400, { error: "Prototype must contain a complete HTML document." });
      return;
    }

    const record = {
      id: randomUUID(),
      title,
      project: project || "Codex project",
      description,
      html,
      createdAt: new Date().toISOString()
    };
    const temporary = path.join(DATA_DIR, record.id + ".tmp");
    const destination = path.join(DATA_DIR, record.id + ".json");
    await writeFile(temporary, JSON.stringify(record), { flag: "wx" });
    await rename(temporary, destination);
    sendJson(response, 201, metadata(record));
    return;
  }

  const match = pathname.match(/^\/api\/prototypes\/([^/]+)$/);
  if (match && request.method === "GET") {
    const record = await getRecord(match[1]);
    if (!record) {
      sendJson(response, 404, { error: "Prototype not found." });
      return;
    }
    sendJson(response, 200, { ...metadata(record), html: record.html });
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
  try {
    const url = new URL(request.url || "/", "http://" + HOST + ":" + PORT);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url.pathname);
      return;
    }
    if (/^\/p\/[0-9a-f-]{36}\/?$/i.test(url.pathname)) {
      await serveStatic(response, "/index.html");
      return;
    }
    await serveStatic(response, url.pathname);
  } catch (error) {
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : "ShowSpace could not complete the request." });
    else response.destroy(error);
  }
});

server.listen(PORT, HOST, () => {
  console.log("ShowSpace is running at http://" + HOST + ":" + PORT);
  console.log("Prototype files are stored in " + DATA_DIR);
});
