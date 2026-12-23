import http from "node:http";
import { randomUUID } from "node:crypto";

const RESERVED_PARAMS = new Set(["select", "order", "limit", "offset", "columns"]);

function selectFields(rows, columns) {
  if (!columns || columns === "*") return rows;
  const fields = columns.split(",").map((field) => field.trim()).filter(Boolean);
  return rows.map((row) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null])));
}

function matchesFilters(row, params) {
  for (const [key, value] of params.entries()) {
    if (RESERVED_PARAMS.has(key)) continue;
    if (value === "is.null") {
      if (row[key] !== null && row[key] !== undefined) return false;
    } else if (value.startsWith("eq.")) {
      if (String(row[key]) !== value.slice(3)) return false;
    } else if (value.startsWith("neq.")) {
      if (String(row[key]) === value.slice(4)) return false;
    } else {
      throw new Error(`Unsupported filter in mock Supabase: ${key}=${value}`);
    }
  }
  return true;
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (!chunks.length) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Minimal in-memory stand-in for the Supabase PostgREST and Auth endpoints
// that lib/prototype-store.mjs uses. Only the filters/verbs ShowSpace relies
// on are implemented; anything else fails loudly instead of pretending.
export async function startMockSupabase({
  secretKey = "sb_secret_test",
  anonKey = "sb_publishable_test",
  tokens = [],
  sessions = []
} = {}) {
  const state = {
    tokens: tokens.map((token) => ({ id: randomUUID(), label: "test", created_at: new Date().toISOString(), revoked_at: null, ...token })),
    prototypes: [],
    sessions: new Map((sessions || []).map((session) => [session.access_token, { id: session.id, email: session.email || "user@example.test" }]))
  };

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");

      if (url.pathname === "/auth/v1/user") {
        const apiKey = request.headers.apikey;
        if (apiKey !== secretKey && apiKey !== anonKey) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ message: "Invalid API key" }));
          return;
        }
        const authorization = String(request.headers.authorization || "");
        const match = /^Bearer\s+(.+)$/i.exec(authorization);
        const user = match ? state.sessions.get(match[1]) : null;
        if (!user) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ message: "Invalid JWT" }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(user));
        return;
      }

      if (request.headers.apikey !== secretKey) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "Invalid API key" }));
        return;
      }
      const match = url.pathname.match(/^\/rest\/v1\/showspace_(api_tokens|prototypes)$/);
      const tableName = match ? (match[1] === "api_tokens" ? "tokens" : "prototypes") : "";
      const table = tableName ? state[tableName] : null;
      if (!table) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "Unknown table" }));
        return;
      }

      const select = url.searchParams.get("select") || "*";
      const order = url.searchParams.get("order");
      const limit = Number(url.searchParams.get("limit") || 0);
      let rows = table.filter((row) => matchesFilters(row, url.searchParams));

      if (order) {
        const [column, direction] = order.split(".");
        rows = rows.slice().sort((a, b) => {
          const left = String(a[column] ?? "");
          const right = String(b[column] ?? "");
          return direction === "desc" ? right.localeCompare(left) : left.localeCompare(right);
        });
      }
      if (limit > 0) rows = rows.slice(0, limit);

      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(selectFields(rows, select)));
        return;
      }

      if (request.method === "POST") {
        const body = await readJsonBody(request);
        const inserted = (Array.isArray(body) ? body : [body]).map((row) => ({
          id: randomUUID(),
          created_at: new Date().toISOString(),
          visibility: "private",
          expires_at: null,
          revoked_at: null,
          ...row
        }));
        table.push(...inserted);
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify(selectFields(inserted, select)));
        return;
      }
      if (order) {
        const [column, direction] = order.split(".");
        rows = rows.slice().sort((a, b) => {
          const left = String(a[column] ?? "");
          const right = String(b[column] ?? "");
          return direction === "desc" ? right.localeCompare(left) : left.localeCompare(right);
        });
      }
      if (limit > 0) rows = rows.slice(0, limit);

      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(selectFields(rows, select)));
        return;
      }

      if (request.method === "POST") {
        const body = await readJsonBody(request);
        const inserted = (Array.isArray(body) ? body : [body]).map((row) => ({
          id: randomUUID(),
          created_at: new Date().toISOString(),
          ...row
        }));
        table.push(...inserted);
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify(selectFields(inserted, select)));
        return;
      }

      if (request.method === "PATCH") {
        const body = await readJsonBody(request);
        for (const row of rows) Object.assign(row, body);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(selectFields(rows, select)));
        return;
      }

      response.writeHead(405, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "Method not supported by mock Supabase" }));
    } catch (error) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: error instanceof Error ? error.message : String(error) }));
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    secretKey,
    anonKey,
    state,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}
