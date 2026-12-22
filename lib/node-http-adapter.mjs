import { Readable } from "node:stream";

export const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

export class RequestBodyTooLargeError extends Error {
  constructor(limit = MAX_REQUEST_BODY_BYTES) {
    super("Request body is too large.");
    this.status = 413;
    this.limit = limit;
  }
}

function firstHeader(value) {
  if (Array.isArray(value)) value = value[0];
  return typeof value === "string" ? value.split(",")[0].trim() : "";
}

function requestOriginInfo(request) {
  const proto = firstHeader(request.headers?.["x-forwarded-proto"]) || (request.socket?.encrypted ? "https" : "http");
  const host = firstHeader(request.headers?.["x-forwarded-host"]) || request.headers?.host || "localhost";
  return { proto, host };
}

// Minimal request-like object for code that only needs the host/proto fields
// (for example building public review URLs in the prototype store).
export function publicRequestLike(request) {
  const { proto, host } = requestOriginInfo(request);
  return { headers: { host, "x-forwarded-proto": proto } };
}

async function readBody(request, maxBytes) {
  // Vercel's Node runtime pre-parses JSON request bodies into request.body.
  if (request.body !== undefined) {
    let buffer;
    if (Buffer.isBuffer(request.body)) buffer = request.body;
    else if (typeof request.body === "string") buffer = Buffer.from(request.body, "utf8");
    else if (request.body instanceof Uint8Array) buffer = Buffer.from(request.body);
    else buffer = Buffer.from(JSON.stringify(request.body), "utf8");
    if (buffer.length > maxBytes) throw new RequestBodyTooLargeError(maxBytes);
    return buffer;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new RequestBodyTooLargeError(maxBytes);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function toWebRequest(request, { maxBodyBytes = MAX_REQUEST_BODY_BYTES } = {}) {
  const { proto, host } = requestOriginInfo(request);
  const method = (request.method || "GET").toUpperCase();
  const url = new URL(request.url || "/", proto + "://" + host);
  const headers = new Headers();
  for (const [key, value] of Object.entries(request.headers || {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "content-length" || lower === "transfer-encoding" || lower === "connection") continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, String(item));
    else headers.set(key, String(value));
  }
  headers.set("host", host);
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = await readBody(request, maxBodyBytes);
  }
  return new Request(url, init);
}

export async function sendWebResponse(response, webResponse) {
  response.statusCode = webResponse.status;
  const cookies = typeof webResponse.headers.getSetCookie === "function" ? webResponse.headers.getSetCookie() : [];
  webResponse.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    response.setHeader(key, value);
  });
  if (cookies.length) response.setHeader("set-cookie", cookies);
  if (!webResponse.body) {
    response.end();
    return;
  }
  const stream = Readable.fromWeb(webResponse.body);
  stream.on("error", (error) => response.destroy(error));
  await new Promise((resolve) => {
    response.on("close", resolve);
    response.on("finish", resolve);
    stream.pipe(response);
  });
}

export function sendJson(response, status, payload, headers = {}) {
  if (response.headersSent) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  response.end(JSON.stringify(payload));
}
