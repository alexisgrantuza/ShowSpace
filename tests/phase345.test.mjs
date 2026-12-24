import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { startMockSupabase } from "./mock-supabase.mjs";
import mcpEndpoint from "../api/mcp.mjs";
import configEndpoint from "../api/config.mjs";
import galleryEndpoint from "../api/gallery.mjs";
import prototypesEndpoint from "../api/prototypes/index.mjs";
import prototypeById from "../api/prototypes/[id].mjs";
import tokensEndpoint from "../api/tokens/index.mjs";
import tokenById from "../api/tokens/[id].mjs";
import healthEndpoint from "../api/health.mjs";
import cleanupEndpoint from "../api/cleanup.mjs";

const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWNER_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OWNER_D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const TOKEN_A = "ss_live_" + "a".repeat(43);
const TOKEN_B = "ss_live_" + "b".repeat(43);
const TOKEN_C = "ss_live_" + "c".repeat(43);
const SESSION_A = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJhIn0.session-a";
const SESSION_B = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJiIn0.session-b";
const SESSION_C = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJjIn0.session-c";
const SESSION_D = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJkIn0.session-d";
const PUBLIC_URL = "https://showspace.test";
const CRON_SECRET = "local-cron-secret";

let supabase;
let apiServer;
let apiBase;
let nextId = 1;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function htmlFor(label) {
  return `<!doctype html><html><head><title>${label}</title></head><body><p>${label}</p></body></html>`;
}

function parseMcpBody(response, text) {
  const type = response.headers.get("content-type") || "";
  if (!type.includes("text/event-stream")) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (data) {
      try {
        messages.push(JSON.parse(data));
      } catch {
        // Ignore keep-alive frames.
      }
    }
  }
  return messages.find((message) => message.id !== undefined) || messages[messages.length - 1] || null;
}

async function postMcp(body, { token = TOKEN_A } = {}) {
  const response = await fetch(apiBase + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: "Bearer " + token } : {})
    },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  const text = await response.text();
  return { response, text, json: parseMcpBody(response, text) };
}

async function callTool(name, args, options) {
  const { response, json } = await postMcp(
    { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } },
    options
  );
  assert.equal(response.status, 200);
  assert.ok(json?.result, "tools/call should return a JSON-RPC result: " + JSON.stringify(json));
  return json.result;
}

async function api(path, { method = "GET", token = TOKEN_A, body } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(apiBase + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, status: response.status, json, text };
}

async function withEnv(name, value, fn) {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

before(async () => {
  supabase = await startMockSupabase({
    secretKey: "sb_secret_test",
    anonKey: "sb_publishable_test",
    tokens: [
      { owner_id: OWNER_A, token_hash: sha256(TOKEN_A) },
      { owner_id: OWNER_B, token_hash: sha256(TOKEN_B) },
      { owner_id: OWNER_C, token_hash: sha256(TOKEN_C) }
    ],
    sessions: [
      { access_token: SESSION_A, id: OWNER_A, email: "a@showspace.test" },
      { access_token: SESSION_B, id: OWNER_B, email: "b@showspace.test" },
      { access_token: SESSION_C, id: OWNER_C, email: "c@showspace.test" },
      { access_token: SESSION_D, id: OWNER_D, email: "d@showspace.test" }
    ]
  });
  process.env.SUPABASE_URL = supabase.url;
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.SUPABASE_ANON_KEY = "sb_publishable_test";
  process.env.SHOWSPACE_PUBLIC_URL = PUBLIC_URL;
  process.env.SHOWSPACE_RATE_LIMIT_WRITES = "1000";
  process.env.CRON_SECRET = CRON_SECRET;

  apiServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    try {
      if (url.pathname === "/mcp") {
        await mcpEndpoint(request, response);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        request.query = Object.fromEntries(url.searchParams.entries());
        if (request.method === "POST" || request.method === "PATCH") {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const text = Buffer.concat(chunks).toString("utf8");
          request.body = text ? JSON.parse(text) : undefined;
        }
      }
      if (url.pathname === "/api/config") return void await configEndpoint(request, response);
      if (url.pathname === "/api/health") return void await healthEndpoint(request, response);
      if (url.pathname === "/api/cleanup") return void await cleanupEndpoint(request, response);
      if (url.pathname === "/api/gallery") return void await galleryEndpoint(request, response);
      if (url.pathname === "/api/tokens") return void await tokensEndpoint(request, response);
      if (url.pathname === "/api/prototypes") return void await prototypesEndpoint(request, response);
      const tokenMatch = url.pathname.match(/^\/api\/tokens\/([^/]+)$/);
      if (tokenMatch) {
        request.query.id = decodeURIComponent(tokenMatch[1]);
        await tokenById(request, response);
        return;
      }
      const prototypeMatch = url.pathname.match(/^\/api\/prototypes\/([^/]+)$/);
      if (prototypeMatch) {
        request.query.id = decodeURIComponent(prototypeMatch[1]);
        await prototypeById(request, response);
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "Not found." }));
    } catch (error) {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  });
  await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
  apiBase = `http://127.0.0.1:${apiServer.address().port}`;
});

after(async () => {
  await new Promise((resolve) => apiServer.close(resolve));
  await supabase.close();
});

test("publishes a 2 MB prototype and rejects anything larger", async () => {
  const prefix = "<!doctype html><html><body>";
  const suffix = "</body></html>";
  const exact = prefix + "x".repeat(2 * 1024 * 1024 - prefix.length - suffix.length) + suffix;
  assert.equal(Buffer.byteLength(exact, "utf8"), 2 * 1024 * 1024);

  const published = await callTool("publish_prototype", { title: "Exact 2 MB", html: exact });
  assert.equal(published.isError, undefined);
  assert.equal(published.structuredContent.version, 1);
  const stored = supabase.state.prototypes.find((row) => row.id === published.structuredContent.id);
  assert.equal(stored.content_bytes, 2 * 1024 * 1024);
  assert.equal(stored.html, null);

  const withHtml = await callTool("get_prototype", { id: published.structuredContent.id, includeHtml: true });
  assert.equal(withHtml.structuredContent.html, exact);

  const tooBig = exact.replace("</body></html>", "x</body></html>");
  const rejected = await callTool("publish_prototype", { title: "One byte over", html: tooBig });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /2 MB or smaller/);
  assert.doesNotMatch(rejected.content[0].text, /SHOWSPACE_API_TOKEN/);

  await callTool("revoke_prototype", { id: published.structuredContent.id });
});

test("dedupe is scoped by visibility and idempotencyKey returns the original", async () => {
  const first = await callTool("publish_prototype", {
    title: "Dedupe probe",
    html: htmlFor("dedupe"),
    visibility: "private"
  });
  const repeated = await callTool("publish_prototype", {
    title: "Dedupe probe",
    html: htmlFor("dedupe"),
    visibility: "private"
  });
  assert.equal(repeated.structuredContent.id, first.structuredContent.id);

  const wider = await callTool("publish_prototype", {
    title: "Dedupe probe",
    html: htmlFor("dedupe"),
    visibility: "workspace"
  });
  assert.notEqual(wider.structuredContent.id, first.structuredContent.id);
  assert.equal(wider.structuredContent.visibility, "workspace");

  const keyed = await callTool("publish_prototype", {
    title: "Idempotent probe",
    html: htmlFor("idempotent"),
    idempotencyKey: "retry-key-1"
  });
  const keyedRetry = await callTool("publish_prototype", {
    title: "Idempotent probe with changed payload",
    html: htmlFor("idempotent changed"),
    idempotencyKey: "retry-key-1"
  });
  assert.equal(keyedRetry.structuredContent.id, keyed.structuredContent.id);
  assert.equal(keyedRetry.structuredContent.title, "Idempotent probe");

  const owned = supabase.state.prototypes.filter((row) => row.owner_id === OWNER_A && !row.revoked_at);
  assert.equal(owned.filter((row) => row.title === "Dedupe probe").length, 2);
  assert.equal(owned.filter((row) => row.idempotency_key === "retry-key-1").length, 1);

  for (const record of [first, wider, keyed]) {
    await callTool("revoke_prototype", { id: record.structuredContent.id });
  }
});

test("updates metadata and HTML through MCP and REST, and clears expiration", async () => {
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const published = await callTool("publish_prototype", {
    title: "Patch probe",
    html: htmlFor("patch-v1"),
    expiresAt: future,
    visibility: "public_link"
  });
  const record = published.structuredContent;

  const cleared = await api(`/api/prototypes/${record.id}`, {
    method: "PATCH",
    body: { expiresAt: null, description: "Patched over REST" }
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.expiresAt, null);
  assert.equal(cleared.json.version, 1);
  assert.equal(cleared.json.description, "Patched over REST");

  const sameHtmlUpdate = await callTool("update_prototype", {
    id: record.id,
    html: htmlFor("patch-v1")
  });
  assert.equal(sameHtmlUpdate.isError, undefined);
  assert.equal(sameHtmlUpdate.structuredContent.version, 1);

  const newHtml = htmlFor("patch-v2");
  const versionBump = await callTool("update_prototype", { id: record.id, html: newHtml });
  assert.equal(versionBump.structuredContent.version, 2);
  assert.equal(versionBump.structuredContent.reviewUrl, record.reviewUrl);

  const versions = supabase.state.versions
    .filter((row) => row.prototype_id === record.id)
    .map((row) => row.version)
    .sort();
  assert.deepEqual(versions, [1, 2]);

  const emptyPatch = await api(`/api/prototypes/${record.id}`, { method: "PATCH", body: {} });
  assert.equal(emptyPatch.status, 400);
  assert.match(emptyPatch.json.error, /at least one field/);

  const emptyPatchMcp = await callTool("update_prototype", { id: record.id });
  assert.equal(emptyPatchMcp.isError, true);

  const otherOwnerPatch = await api(`/api/prototypes/${record.id}`, {
    method: "PATCH",
    token: TOKEN_B,
    body: { title: "Hijack" }
  });
  assert.equal(otherOwnerPatch.status, 404);

  await callTool("revoke_prototype", { id: record.id });
});

test("paginates owned prototypes through REST and MCP with opaque cursors", async () => {
  const created = [];
  for (let index = 0; index < 3; index += 1) {
    const published = await callTool("publish_prototype", {
      title: `Page probe ${index}`,
      html: htmlFor(`page-${index}`)
    });
    assert.equal(published.isError, undefined);
    created.push(published.structuredContent.id);
  }

  const first = await api("/api/prototypes?limit=2");
  assert.equal(first.status, 200);
  assert.equal(first.json.prototypes.length, 2);
  assert.ok(first.json.nextCursor);
  const second = await api(`/api/prototypes?limit=2&cursor=${encodeURIComponent(first.json.nextCursor)}`);
  assert.equal(second.status, 200);
  const restIds = [...first.json.prototypes, ...second.json.prototypes].map((item) => item.id);
  assert.deepEqual(restIds.sort(), created.slice().sort());
  assert.equal(second.json.nextCursor, null);

  const mcpIds = [];
  let cursor;
  for (let page = 0; page < 10; page += 1) {
    const listed = await callTool("list_prototypes", cursor ? { limit: 1, cursor } : { limit: 1 });
    assert.equal(listed.isError, undefined);
    mcpIds.push(...listed.structuredContent.prototypes.map((item) => item.id));
    cursor = listed.structuredContent.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(mcpIds.slice().sort(), created.slice().sort());

  for (const item of created) {
    const stillThere = supabase.state.prototypes.some((row) => row.id === item && !row.revoked_at);
    assert.ok(stillThere);
  }

  const badLimit = await api("/api/prototypes?limit=0");
  assert.equal(badLimit.status, 400);
  const badCursor = await api("/api/prototypes?cursor=not-a-cursor");
  assert.equal(badCursor.status, 400);
  const badLimitMcp = await callTool("list_prototypes", { limit: 101 });
  assert.equal(badLimitMcp.isError, true);

  for (const id of created) await callTool("revoke_prototype", { id });
});

test("enforces the prototype quota and frees slots when prototypes are revoked", async () => {
  await withEnv("SHOWSPACE_MAX_PROTOTYPES", "2", async () => {
    const one = await callTool("publish_prototype", { title: "Quota 1", html: htmlFor("quota-1") }, { token: TOKEN_B });
    const two = await callTool("publish_prototype", { title: "Quota 2", html: htmlFor("quota-2") }, { token: TOKEN_B });
    assert.equal(one.isError, undefined);
    assert.equal(two.isError, undefined);

    const overMcp = await callTool("publish_prototype", { title: "Quota 3", html: htmlFor("quota-3") }, { token: TOKEN_B });
    assert.equal(overMcp.isError, true);
    assert.match(overMcp.content[0].text, /Prototype quota reached/);
    assert.doesNotMatch(overMcp.content[0].text, /SHOWSPACE_API_TOKEN/);

    const overRest = await api("/api/prototypes", {
      method: "POST",
      token: TOKEN_B,
      body: { title: "Quota 4", html: htmlFor("quota-4") }
    });
    assert.equal(overRest.status, 429);
    assert.equal(overRest.json.code, "quota_exceeded");

    await callTool("revoke_prototype", { id: one.structuredContent.id }, { token: TOKEN_B });
    const freed = await callTool("publish_prototype", { title: "Quota 5", html: htmlFor("quota-5") }, { token: TOKEN_B });
    assert.equal(freed.isError, undefined);

    for (const id of [two.structuredContent.id, freed.structuredContent.id]) {
      await callTool("revoke_prototype", { id }, { token: TOKEN_B });
    }
  });
});

test("enforces the storage quota", async () => {
  const body = htmlFor("storage-quota");
  const size = Buffer.byteLength(body, "utf8");
  await withEnv("SHOWSPACE_STORAGE_QUOTA_BYTES", String(size + 10), async () => {
    const first = await api("/api/prototypes", {
      method: "POST",
      token: SESSION_B,
      body: { title: "Storage quota 1", html: body }
    });
    assert.equal(first.status, 201);

    const second = await api("/api/prototypes", {
      method: "POST",
      token: SESSION_B,
      body: { title: "Storage quota 2", html: htmlFor("storage-quota-2") }
    });
    assert.equal(second.status, 429);
    assert.equal(second.json.code, "storage_quota_exceeded");

    await api(`/api/prototypes/${first.json.id}`, { method: "DELETE", token: SESSION_B });
  });
});

test("counts retained Storage versions toward the storage quota", async () => {
  const one = htmlFor("version-1");
  const two = htmlFor("version-2");
  const three = htmlFor("version-3");
  const size = Buffer.byteLength(one, "utf8");
  assert.equal(Buffer.byteLength(two, "utf8"), size);
  assert.equal(Buffer.byteLength(three, "utf8"), size);
  // Room for two objects, but not the third retained version.
  await withEnv("SHOWSPACE_STORAGE_QUOTA_BYTES", String(size * 2 + 10), async () => {
    const created = await api("/api/prototypes", {
      method: "POST",
      token: SESSION_B,
      body: { title: "Version quota", html: one }
    });
    assert.equal(created.status, 201, created.text);
    const id = created.json.id;

    const updated = await api(`/api/prototypes/${id}`, {
      method: "PATCH",
      token: SESSION_B,
      body: { html: two }
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.json.version, 2);

    const rejected = await api(`/api/prototypes/${id}`, {
      method: "PATCH",
      token: SESSION_B,
      body: { html: three }
    });
    assert.equal(rejected.status, 429, rejected.text);
    assert.equal(rejected.json.code, "storage_quota_exceeded");

    await api(`/api/prototypes/${id}`, { method: "DELETE", token: SESSION_B });
  });
});

test("rate limits writes with 429, retry-after, and rate_limited code", async () => {
  await withEnv("SHOWSPACE_RATE_LIMIT_WRITES", "2", async () => {
    const first = await callTool("publish_prototype", { title: "Rate 1", html: htmlFor("rate-1") }, { token: TOKEN_C });
    const second = await callTool("publish_prototype", { title: "Rate 2", html: htmlFor("rate-2") }, { token: TOKEN_C });
    assert.equal(first.isError, undefined);
    assert.equal(second.isError, undefined);

    const limited = await api("/api/prototypes", {
      method: "POST",
      token: TOKEN_C,
      body: { title: "Rate 3", html: htmlFor("rate-3") }
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.code, "rate_limited");
    assert.equal(limited.response.headers.get("retry-after"), "60");

    const limitedMcp = await callTool(
      "publish_prototype",
      { title: "Rate 4", html: htmlFor("rate-4") },
      { token: TOKEN_C }
    );
    assert.equal(limitedMcp.isError, true);
    assert.match(limitedMcp.content[0].text, /Too many prototype writes/);

    const updateLimited = await api(`/api/prototypes/${first.structuredContent.id}`, {
      method: "PATCH",
      token: TOKEN_C,
      body: { description: "Blocked by rate limit" }
    });
    assert.equal(updateLimited.status, 429);
    assert.equal(updateLimited.json.code, "rate_limited");
  });
});

test("manages API tokens from sessions only, tracks last use, and revokes them", async () => {
  const anonymous = await api("/api/tokens", { token: "" });
  assert.equal(anonymous.status, 401);

  const tokenActorCreate = await api("/api/tokens", {
    method: "POST",
    token: TOKEN_A,
    body: { label: "Should fail" }
  });
  assert.equal(tokenActorCreate.status, 403);

  const invalid = await api("/api/tokens", {
    method: "POST",
    token: SESSION_D,
    body: { label: "" }
  });
  assert.equal(invalid.status, 400);

  const pastExpiry = await api("/api/tokens", {
    method: "POST",
    token: SESSION_D,
    body: { label: "Past", expiresAt: "2020-01-01T00:00:00Z" }
  });
  assert.equal(pastExpiry.status, 400);

  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const created = await api("/api/tokens", {
    method: "POST",
    token: SESSION_D,
    body: { label: "Codex laptop", expiresAt: future }
  });
  assert.equal(created.status, 201);
  const token = created.json.token;
  assert.match(token, /^ss_live_[A-Za-z0-9_-]{40,}$/);
  assert.equal(created.json.label, "Codex laptop");
  assert.equal(created.json.expiresAt, future);
  assert.equal(created.json.active, true);
  assert.equal(created.json.revoked, false);

  const stored = supabase.state.tokens.find((row) => row.id === created.json.id);
  assert.equal(stored.token_hash, sha256(token));
  assert.ok(!JSON.stringify(stored).includes(token), "plaintext token must never be stored");

  const listed = await api("/api/tokens", { token: SESSION_D });
  assert.equal(listed.status, 200);
  const listedItem = listed.json.tokens.find((item) => item.id === created.json.id);
  assert.ok(listedItem);
  assert.equal(listedItem.token, undefined);
  assert.equal(listedItem.lastUsedAt, null);

  const tokenActorList = await api("/api/tokens", { token });
  assert.equal(tokenActorList.status, 403);

  const published = await callTool(
    "publish_prototype",
    { title: "Token publish", html: htmlFor("token-publish") },
    { token }
  );
  assert.equal(published.isError, undefined);

  const afterUse = await api("/api/tokens", { token: SESSION_D });
  assert.ok(afterUse.json.tokens.find((item) => item.id === created.json.id).lastUsedAt);

  const revokedPrototype = await callTool(
    "revoke_prototype",
    { id: published.structuredContent.id },
    { token }
  );
  assert.equal(revokedPrototype.isError, undefined);

  const otherRevoke = await api(`/api/tokens/${created.json.id}`, { method: "DELETE", token: SESSION_A });
  assert.equal(otherRevoke.status, 404);

  const tokenActorRevoke = await api(`/api/tokens/${created.json.id}`, { method: "DELETE", token });
  assert.equal(tokenActorRevoke.status, 403);

  const revoked = await api(`/api/tokens/${created.json.id}`, { method: "DELETE", token: SESSION_D });
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.json, { id: created.json.id, revoked: true });

  const afterRevokeList = await api("/api/tokens", { token: SESSION_D });
  const revokedItem = afterRevokeList.json.tokens.find((item) => item.id === created.json.id);
  assert.equal(revokedItem.revoked, true);
  assert.equal(revokedItem.active, false);
  assert.ok(revokedItem.revokedAt);

  const rejected = await postMcp({ jsonrpc: "2.0", id: 99, method: "tools/list" }, { token });
  assert.equal(rejected.response.status, 401);

  const second = await api("/api/tokens", {
    method: "POST",
    token: SESSION_D,
    body: { label: "Expiring token", expiresAt: future }
  });
  assert.equal(second.status, 201);
  const secondStored = supabase.state.tokens.find((row) => row.id === second.json.id);
  secondStored.expires_at = "2020-01-01T00:00:00.000Z";
  const expiredAttempt = await postMcp({ jsonrpc: "2.0", id: 100, method: "tools/list" }, { token: second.json.token });
  assert.equal(expiredAttempt.response.status, 401);

  const tokenAudit = supabase.state.audit.filter((row) => row.owner_id === OWNER_D);
  assert.ok(tokenAudit.some((row) => row.action === "token.create" && row.actor_type === "session"));
  assert.ok(tokenAudit.some((row) => row.action === "token.revoke"));
  assert.ok(supabase.state.audit.some((row) => row.action === "publish" && row.actor_type === "token"));
});

test("maps a missing Storage bucket to 503 storage_not_configured and supports legacy inline rows", async () => {
  supabase.state.buckets.clear();
  try {
    const missing = await api("/api/prototypes", {
      method: "POST",
      token: SESSION_A,
      body: { title: "Bucket missing", html: htmlFor("bucket-missing") }
    });
    assert.equal(missing.status, 503);
    assert.equal(missing.json.code, "storage_not_configured");

    const missingMcp = await callTool("publish_prototype", {
      title: "Bucket missing MCP",
      html: htmlFor("bucket-missing-mcp")
    });
    assert.equal(missingMcp.isError, true);
    assert.match(missingMcp.content[0].text, /Storage is not configured/);
    assert.doesNotMatch(missingMcp.content[0].text, /SHOWSPACE_API_TOKEN/);
  } finally {
    supabase.state.buckets.add(supabase.bucket);
  }

  const legacyHtml = htmlFor("legacy-inline");
  const legacyId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  supabase.state.prototypes.push({
    id: legacyId,
    owner_id: OWNER_A,
    title: "Legacy inline prototype",
    project: "Legacy",
    description: "",
    html: legacyHtml,
    storage_key: null,
    content_sha256: sha256(legacyHtml),
    content_bytes: Buffer.byteLength(legacyHtml, "utf8"),
    version: 1,
    visibility: "public_link",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    expires_at: null,
    revoked_at: null,
    idempotency_key: null
  });

  const legacyResponse = await api(`/api/prototypes/${legacyId}`, { token: "" });
  assert.equal(legacyResponse.status, 200);
  assert.equal(legacyResponse.json.html, legacyHtml);

  const migrated = await api(`/api/prototypes/${legacyId}`, {
    method: "PATCH",
    token: SESSION_A,
    body: { html: htmlFor("legacy-migrated-v2") }
  });
  assert.equal(migrated.status, 200);
  assert.equal(migrated.json.version, 2);
  const legacyRow = supabase.state.prototypes.find((row) => row.id === legacyId);
  assert.equal(legacyRow.html, null);
  assert.ok(legacyRow.storage_key);

  await api(`/api/prototypes/${legacyId}`, { method: "DELETE", token: SESSION_A });
});

test("cleanup purges revoked and expired rows, orphaned objects, and old usage events", async () => {
  const active = await callTool("publish_prototype", { title: "Cleanup active", html: htmlFor("cleanup-active") });
  const revoked = await callTool("publish_prototype", { title: "Cleanup revoked", html: htmlFor("cleanup-revoked") });
  assert.equal(active.isError, undefined);
  assert.equal(revoked.isError, undefined);
  await callTool("revoke_prototype", { id: revoked.structuredContent.id });

  const expiredId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  supabase.state.prototypes.push({
    id: expiredId,
    owner_id: OWNER_A,
    title: "Cleanup expired",
    project: "Cleanup",
    description: "",
    html: null,
    storage_key: `${OWNER_A}/${expiredId}/v1.html`,
    content_sha256: sha256(htmlFor("cleanup-expired")),
    content_bytes: 10,
    version: 1,
    visibility: "private",
    created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
    expires_at: new Date(Date.now() - 60 * 1000).toISOString(),
    revoked_at: null,
    idempotency_key: null
  });
  supabase.state.storage.set(`${OWNER_A}/${expiredId}/v1.html`, {
    body: htmlFor("cleanup-expired"),
    size: 10,
    contentType: "text/html",
    eTag: "expired",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  supabase.state.storage.set("orphan/leftover.html", {
    body: "orphan",
    size: 6,
    contentType: "text/html",
    eTag: "orphan",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });

  const oldUsageId = "99999999-9999-4999-8999-999999999999";
  supabase.state.usage.push({
    id: oldUsageId,
    owner_id: OWNER_A,
    action: "publish",
    bytes: 1,
    created_at: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
  });
  const recentUsage = supabase.state.usage.find((row) => row.owner_id === OWNER_A && row.created_at > new Date(Date.now() - 60 * 60 * 1000).toISOString());
  assert.ok(recentUsage);

  const cleanup = await api("/api/cleanup", { token: CRON_SECRET });
  assert.equal(cleanup.status, 200);
  assert.equal(cleanup.json.ok, true);
  assert.ok(cleanup.json.purgedPrototypes >= 2);
  assert.ok(cleanup.json.deletedStorageObjects >= 2);
  assert.ok(cleanup.json.orphanedStorageObjects >= 1);
  assert.ok(cleanup.json.deletedUsageEvents >= 1);

  assert.equal(supabase.state.prototypes.some((row) => row.id === expiredId), false);
  assert.equal(supabase.state.prototypes.some((row) => row.id === revoked.structuredContent.id), false);
  assert.equal(supabase.state.prototypes.some((row) => row.id === active.structuredContent.id), true);
  assert.equal(supabase.state.storage.has("orphan/leftover.html"), false);
  assert.equal(supabase.state.storage.has(`${OWNER_A}/${expiredId}/v1.html`), false);
  assert.equal(supabase.state.storage.has(`${OWNER_A}/${active.structuredContent.id}/v1.html`), true);
  assert.equal(supabase.state.usage.some((row) => row.id === oldUsageId), false);
  assert.ok(supabase.state.usage.length > 0 && !supabase.state.usage.some((row) => row.id === oldUsageId));

  const previousSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  try {
    const unconfigured = await api("/api/cleanup", { token: "anything" });
    assert.equal(unconfigured.status, 503);
  } finally {
    process.env.CRON_SECRET = previousSecret;
  }

  await callTool("revoke_prototype", { id: active.structuredContent.id });
});

test("health reflects storage configuration state", async () => {
  const healthy = await api("/api/health", { token: "" });
  assert.equal(healthy.status, 200);
  assert.equal(healthy.json.ok, true);
  assert.equal(healthy.json.version, "0.4.0");
  assert.equal(healthy.json.storageConfigured, true);
  assert.equal(healthy.json.authConfigured, true);

  const previous = process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const degraded = await api("/api/health", { token: "" });
    assert.equal(degraded.status, 200);
    assert.equal(degraded.json.storageConfigured, false);
  } finally {
    process.env.SUPABASE_SECRET_KEY = previous;
  }
});
