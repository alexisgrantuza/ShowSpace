import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { startMockSupabase } from "./mock-supabase.mjs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import mcpEndpoint from "../api/mcp.mjs";
import configEndpoint from "../api/config.mjs";
import galleryEndpoint from "../api/gallery.mjs";
import prototypesEndpoint from "../api/prototypes/index.mjs";
import prototypeById from "../api/prototypes/[id].mjs";
import tokensEndpoint from "../api/tokens/index.mjs";
import tokenById from "../api/tokens/[id].mjs";
import healthEndpoint from "../api/health.mjs";
import cleanupEndpoint from "../api/cleanup.mjs";

const OWNER_ONE = "11111111-1111-4111-8111-111111111111";
const OWNER_TWO = "22222222-2222-4222-8222-222222222222";
const TOKEN_ONE = "ss_live_" + "a".repeat(43);
const TOKEN_TWO = "ss_live_" + "b".repeat(43);
// Bearer values shaped like Supabase access tokens; the mock maps them to users.
const SESSION_ONE = "eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.session-one";
const SESSION_TWO = "eyJhbGciOiJub25lIn0.eyJzdWIiOiIyIn0.session-two";
const PUBLIC_URL = "https://showspace.test";
const FIVE_TOOLS = [
  "get_prototype",
  "list_prototypes",
  "publish_prototype",
  "revoke_prototype",
  "update_prototype"
];

const SMALL_HTML = "<!doctype html><html><head><title>Probe</title></head><body><h1>Hello</h1></body></html>";

let supabase;
let apiServer;
let apiBase;
let preParsedServer;
let preParsedBase;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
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
        // Ignore keep-alive or partial frames.
      }
    }
  }
  return messages.find((message) => message.id !== undefined) || messages[messages.length - 1] || null;
}

async function postMcp(base, body, { token = TOKEN_ONE, headers = {} } = {}) {
  const response = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...headers
    },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
  const text = await response.text();
  return { response, text, json: parseMcpBody(response, text) };
}

let nextId = 1;
function rpc(base, method, params, options) {
  return postMcp(base, { jsonrpc: "2.0", id: nextId++, method, params }, options);
}

async function callTool(base, name, args, options) {
  const { response, json } = await rpc(base, "tools/call", { name, arguments: args }, options);
  assert.equal(response.status, 200);
  assert.ok(json?.result, "tools/call should return a JSON-RPC result: " + JSON.stringify(json));
  return json.result;
}

before(async () => {
  supabase = await startMockSupabase({
    secretKey: "sb_secret_test",
    anonKey: "sb_publishable_test",
    tokens: [
      { owner_id: OWNER_ONE, token_hash: sha256(TOKEN_ONE) },
      { owner_id: OWNER_TWO, token_hash: sha256(TOKEN_TWO) }
    ],
    sessions: [
      { access_token: SESSION_ONE, id: OWNER_ONE, email: "one@showspace.test" },
      { access_token: SESSION_TWO, id: OWNER_TWO, email: "two@showspace.test" }
    ]
  });
  process.env.SUPABASE_URL = supabase.url;
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.SUPABASE_ANON_KEY = "sb_publishable_test";
  process.env.SHOWSPACE_PUBLIC_URL = PUBLIC_URL;
  process.env.SHOWSPACE_RATE_LIMIT_WRITES = "1000";
  process.env.CRON_SECRET = "local-cron-secret";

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
      if (url.pathname === "/api/config") {
        await configEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/health") {
        await healthEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/cleanup") {
        await cleanupEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/gallery") {
        await galleryEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/tokens") {
        await tokensEndpoint(request, response);
        return;
      }
      const tokenMatch = url.pathname.match(/^\/api\/tokens\/([^/]+)$/);
      if (tokenMatch) {
        request.query.id = decodeURIComponent(tokenMatch[1]);
        await tokenById(request, response);
        return;
      }
      if (url.pathname === "/api/prototypes") {
        await prototypesEndpoint(request, response);
        return;
      }
      const match = url.pathname.match(/^\/api\/prototypes\/([^/]+)$/);
      if (match) {
        request.query.id = decodeURIComponent(match[1]);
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

  // Simulates Vercel's Node runtime, which consumes the stream and pre-parses
  // JSON request bodies into request.body before invoking the function.
  preParsedServer = http.createServer(async (request, response) => {
    if (request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      request.body = text ? JSON.parse(text) : undefined;
    }
    await mcpEndpoint(request, response);
  });
  await new Promise((resolve) => preParsedServer.listen(0, "127.0.0.1", resolve));
  preParsedBase = `http://127.0.0.1:${preParsedServer.address().port}`;
});

after(async () => {
  await new Promise((resolve) => preParsedServer.close(resolve));
  await new Promise((resolve) => apiServer.close(resolve));
  await supabase.close();
});

test("rejects missing, malformed, and unknown bearer tokens with 401", async () => {
  const missing = await postMcp(apiBase, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: "" });
  assert.equal(missing.response.status, 401);
  assert.match(missing.response.headers.get("www-authenticate") || "", /^Bearer\b/);
  assert.equal(missing.json.error, "invalid_token");

  const malformed = await postMcp(apiBase, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: "not-a-token" });
  assert.equal(malformed.response.status, 401);

  const unknown = await postMcp(apiBase, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { token: "ss_live_" + "z".repeat(43) });
  assert.equal(unknown.response.status, 401);
});

test("serves MCP initialize and tools/list over Streamable HTTP", async () => {
  const init = await rpc(apiBase, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "showspace-test", version: "1.0.0" }
  });
  assert.equal(init.response.status, 200);
  assert.equal(init.json.result.serverInfo.name, "showspace");
  assert.equal(init.json.result.serverInfo.version, "0.4.0");

  const initialized = await postMcp(apiBase, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(initialized.response.status, 202);

  const list = await rpc(apiBase, "tools/list", {});
  assert.equal(list.response.status, 200);
  assert.deepEqual(
    list.json.result.tools.map((tool) => tool.name).sort(),
    FIVE_TOOLS
  );
  const publish = list.json.result.tools.find((tool) => tool.name === "publish_prototype");
  assert.ok(publish.inputSchema.properties.html, "publish_prototype should advertise its html input");
  const getTool = list.json.result.tools.find((tool) => tool.name === "get_prototype");
  assert.equal(getTool.annotations.readOnlyHint, true);
  const revokeTool = list.json.result.tools.find((tool) => tool.name === "revoke_prototype");
  assert.equal(revokeTool.annotations.destructiveHint, true);
});

test("publishes a public link, lists, serves publicly, and revokes through MCP", async () => {
  const published = await callTool(apiBase, "publish_prototype", {
    title: "Probe prototype",
    project: "Probe",
    description: "End-to-end check",
    html: SMALL_HTML,
    visibility: "public_link"
  });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.title, "Probe prototype");
  assert.equal(record.project, "Probe");
  assert.equal(record.visibility, "public_link");
  assert.equal(record.reviewUrl, `${PUBLIC_URL}/p/${record.id}`);
  assert.match(published.content[0].text, /Anyone with the review link can open it/);
  assert.match(published.content[0].text, /Review link: https:\/\/showspace\.test\/p\//);

  const listed = await callTool(apiBase, "list_prototypes", {});
  assert.equal(listed.structuredContent.prototypes.length, 1);
  assert.equal(listed.structuredContent.prototypes[0].id, record.id);

  const publicResponse = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(publicResponse.status, 200);
  const publicRecord = await publicResponse.json();
  assert.equal(publicRecord.html, SMALL_HTML);
  assert.equal(publicRecord.title, "Probe prototype");
  assert.equal(publicRecord.visibility, "public_link");

  const revoked = await callTool(apiBase, "revoke_prototype", { id: record.id });
  assert.equal(revoked.isError, undefined);
  assert.deepEqual(revoked.structuredContent, { id: record.id, revoked: true });

  const afterRevoke = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(afterRevoke.status, 404);

  const listedAfter = await callTool(apiBase, "list_prototypes", {});
  assert.deepEqual(listedAfter.structuredContent.prototypes, []);
});

test("scopes every tool to the token owner", async () => {
  const published = await callTool(apiBase, "publish_prototype", { title: "Owner one only", html: SMALL_HTML });
  const record = published.structuredContent;
  assert.equal(record.visibility, "private");

  const otherList = await callTool(apiBase, "list_prototypes", {}, { token: TOKEN_TWO });
  assert.deepEqual(otherList.structuredContent.prototypes, []);

  const otherRevoke = await callTool(apiBase, "revoke_prototype", { id: record.id }, { token: TOKEN_TWO });
  assert.equal(otherRevoke.isError, true);
  assert.match(otherRevoke.content[0].text, /Prototype not found/);

  const anonymous = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(anonymous.status, 404);

  const ownerSession = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(ownerSession.status, 200);
  assert.equal((await ownerSession.json()).html, SMALL_HTML);

  await callTool(apiBase, "revoke_prototype", { id: record.id });
});

test("surfaces validation errors from the API without the config hint", async () => {
  const oversize = await callTool(apiBase, "publish_prototype", {
    title: "Too big",
    html: "<!doctype html><html><body>" + "x".repeat(2 * 1024 * 1024) + "</body></html>"
  });
  assert.equal(oversize.isError, true);
  assert.match(oversize.content[0].text, /2 MB or smaller/);
  assert.doesNotMatch(oversize.content[0].text, /SHOWSPACE_API_TOKEN/);

  const incomplete = await callTool(apiBase, "publish_prototype", { title: "Fragment", html: "<div>just a fragment</div>" });
  assert.equal(incomplete.isError, true);
  assert.match(incomplete.content[0].text, /complete HTML document/);
  assert.doesNotMatch(incomplete.content[0].text, /SHOWSPACE_API_TOKEN/);
});

test("answers GET on the stateless endpoint with 405", async () => {
  const response = await fetch(apiBase + "/mcp", {
    method: "GET",
    headers: { authorization: "Bearer " + TOKEN_ONE, accept: "text/event-stream" }
  });
  assert.equal(response.status, 405);
  const body = await response.json();
  assert.equal(body.jsonrpc, "2.0");
});

test("works when Vercel pre-parses the JSON body before the handler runs", async () => {
  const init = await rpc(preParsedBase, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "showspace-test", version: "1.0.0" }
  });
  assert.equal(init.response.status, 200);
  assert.equal(init.json.result.serverInfo.name, "showspace");

  const published = await callTool(preParsedBase, "publish_prototype", { title: "Pre-parsed body", html: SMALL_HTML });
  assert.equal(published.isError, undefined);
  assert.equal(published.structuredContent.title, "Pre-parsed body");
  await callTool(preParsedBase, "revoke_prototype", { id: published.structuredContent.id });
});

for (const mode of ["legacy", "auto"]) {
  test(`official MCP client (${mode} negotiation) publishes, lists, and revokes`, async () => {
    const client = new Client(
      { name: "showspace-test-client", version: "1.0.0" },
      { versionNegotiation: { mode } }
    );
    const transport = new StreamableHTTPClientTransport(new URL(apiBase + "/mcp"), {
      authProvider: { token: async () => TOKEN_ONE }
    });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      assert.deepEqual(
        tools.tools.map((tool) => tool.name).sort(),
        FIVE_TOOLS
      );

      const published = await client.callTool({
        name: "publish_prototype",
        arguments: { title: `Client ${mode}`, html: SMALL_HTML }
      });
      assert.equal(published.isError, undefined);
      const record = published.structuredContent;
      assert.equal(record.title, `Client ${mode}`);
      assert.equal(record.reviewUrl, `${PUBLIC_URL}/p/${record.id}`);

      const listed = await client.callTool({ name: "list_prototypes", arguments: {} });
      assert.ok(listed.structuredContent.prototypes.some((item) => item.id === record.id));

      const revoked = await client.callTool({ name: "revoke_prototype", arguments: { id: record.id } });
      assert.deepEqual(revoked.structuredContent, { id: record.id, revoked: true });
    } finally {
      await client.close().catch(() => {});
    }
  });
}

test("new prototypes default to private and are visible only to their owner", async () => {
  const published = await callTool(apiBase, "publish_prototype", { title: "Private default", html: SMALL_HTML });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.visibility, "private");
  assert.equal(record.expiresAt, null);
  assert.match(published.content[0].text, /Private to your ShowSpace account/);

  const anonymous = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(anonymous.status, 404);

  const otherSession = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    headers: { authorization: "Bearer " + SESSION_TWO }
  });
  assert.equal(otherSession.status, 404);

  const otherToken = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    headers: { authorization: "Bearer " + TOKEN_TWO }
  });
  assert.equal(otherToken.status, 404);

  const ownerSession = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(ownerSession.status, 200);
  assert.equal((await ownerSession.json()).html, SMALL_HTML);

  const ownerGallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(ownerGallery.status, 200);
  const ownerPayload = await ownerGallery.json();
  assert.ok(ownerPayload.mine.some((item) => item.id === record.id));
  assert.ok(!ownerPayload.shared.some((item) => item.id === record.id));

  const otherGallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_TWO }
  });
  const otherPayload = await otherGallery.json();
  assert.ok(!otherPayload.mine.some((item) => item.id === record.id));
  assert.ok(!otherPayload.shared.some((item) => item.id === record.id));

  await callTool(apiBase, "revoke_prototype", { id: record.id });
});

test("workspace prototypes are readable by signed-in users and appear in shared galleries", async () => {
  const published = await callTool(apiBase, "publish_prototype", {
    title: "Workspace probe",
    html: SMALL_HTML,
    visibility: "workspace"
  });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.visibility, "workspace");
  assert.match(published.content[0].text, /Shared with signed-in ShowSpace users/);

  const anonymous = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(anonymous.status, 404);

  const otherSession = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    headers: { authorization: "Bearer " + SESSION_TWO }
  });
  assert.equal(otherSession.status, 200);
  assert.equal((await otherSession.json()).html, SMALL_HTML);

  const ownerGallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  const ownerPayload = await ownerGallery.json();
  assert.ok(ownerPayload.mine.some((item) => item.id === record.id));
  assert.ok(!ownerPayload.shared.some((item) => item.id === record.id));

  const otherGallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_TWO }
  });
  const otherPayload = await otherGallery.json();
  assert.ok(!otherPayload.mine.some((item) => item.id === record.id));
  assert.ok(otherPayload.shared.some((item) => item.id === record.id));

  await callTool(apiBase, "revoke_prototype", { id: record.id });
});

test("validates visibility and expiration, and hides expired prototypes", async () => {
  const badVisibility = await callTool(apiBase, "publish_prototype", {
    title: "Bad visibility",
    html: SMALL_HTML,
    visibility: "team"
  });
  assert.equal(badVisibility.isError, true);
  assert.match(badVisibility.content[0].text, /visibility.*private.*workspace.*public_link/is);

  const pastExpiry = await callTool(apiBase, "publish_prototype", {
    title: "Past expiry",
    html: SMALL_HTML,
    expiresAt: "2020-01-01T00:00:00Z"
  });
  assert.equal(pastExpiry.isError, true);
  assert.match(pastExpiry.content[0].text, /future/);

  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const published = await callTool(apiBase, "publish_prototype", {
    title: "Expiring probe",
    html: SMALL_HTML,
    visibility: "public_link",
    expiresAt: future
  });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.visibility, "public_link");
  assert.equal(record.expiresAt, future);

  const beforeExpiry = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(beforeExpiry.status, 200);

  const stored = supabase.state.prototypes.find((row) => row.id === record.id);
  assert.ok(stored);
  stored.expires_at = "2020-01-01T00:00:00.000Z";

  const afterExpiry = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(afterExpiry.status, 404);

  const gallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  const payload = await gallery.json();
  assert.ok(!payload.mine.some((item) => item.id === record.id));
  assert.ok(!payload.shared.some((item) => item.id === record.id));

  const listed = await callTool(apiBase, "list_prototypes", {});
  assert.ok(!listed.structuredContent.prototypes.some((item) => item.id === record.id));
});

test("config exposes public auth settings and REST endpoints accept Supabase sessions", async () => {
  const configResponse = await fetch(`${apiBase}/api/config`);
  assert.equal(configResponse.status, 200);
  const publicConfig = await configResponse.json();
  assert.deepEqual(publicConfig, {
    supabaseUrl: supabase.url,
    supabaseAnonKey: "sb_publishable_test",
    authEnabled: true
  });
  assert.ok(!JSON.stringify(publicConfig).includes("sb_secret_test"));

  const unauthenticated = await fetch(`${apiBase}/api/prototypes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "No session", html: SMALL_HTML })
  });
  assert.equal(unauthenticated.status, 401);

  const anonymousGallery = await fetch(`${apiBase}/api/gallery`);
  assert.equal(anonymousGallery.status, 401);

  const invalidSession = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.unknown-session" }
  });
  assert.equal(invalidSession.status, 401);

  const created = await fetch(`${apiBase}/api/prototypes`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + SESSION_ONE },
    body: JSON.stringify({ title: "Session publish", html: SMALL_HTML })
  });
  assert.equal(created.status, 201);
  const record = await created.json();
  assert.equal(record.visibility, "private");

  const listed = await fetch(`${apiBase}/api/prototypes`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(listed.status, 200);
  const owned = await listed.json();
  assert.ok(owned.some((item) => item.id === record.id));

  const gallery = await fetch(`${apiBase}/api/gallery`, {
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(gallery.status, 200);
  assert.ok((await gallery.json()).mine.some((item) => item.id === record.id));

  const deleted = await fetch(`${apiBase}/api/prototypes/${record.id}`, {
    method: "DELETE",
    headers: { authorization: "Bearer " + SESSION_ONE }
  });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { id: record.id, revoked: true });
});
test("updates a prototype in place, versions the HTML, and reads it through MCP", async () => {
  const published = await callTool(apiBase, "publish_prototype", { title: "Update probe", html: SMALL_HTML });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.version, 1);

  const metadataOnly = await callTool(apiBase, "get_prototype", { id: record.id });
  assert.equal(metadataOnly.isError, undefined);
  assert.equal(metadataOnly.structuredContent.html, undefined);
  assert.equal(metadataOnly.structuredContent.version, 1);

  const withHtml = await callTool(apiBase, "get_prototype", { id: record.id, includeHtml: true });
  assert.equal(withHtml.structuredContent.html, SMALL_HTML);

  const updatedHtml = "<!doctype html><html><head><title>Probe v2</title></head><body><h1>Updated</h1></body></html>";
  const updated = await callTool(apiBase, "update_prototype", {
    id: record.id,
    title: "Update probe v2",
    html: updatedHtml,
    visibility: "public_link"
  });
  assert.equal(updated.isError, undefined);
  assert.equal(updated.structuredContent.title, "Update probe v2");
  assert.equal(updated.structuredContent.version, 2);
  assert.equal(updated.structuredContent.visibility, "public_link");
  assert.equal(updated.structuredContent.reviewUrl, record.reviewUrl);

  const publicResponse = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(publicResponse.status, 200);
  const publicRecord = await publicResponse.json();
  assert.equal(publicRecord.html, updatedHtml);
  assert.equal(publicRecord.title, "Update probe v2");

  const metadataUpdate = await callTool(apiBase, "update_prototype", {
    id: record.id,
    description: "Metadata only change"
  });
  assert.equal(metadataUpdate.isError, undefined);
  assert.equal(metadataUpdate.structuredContent.version, 2);
  assert.equal(metadataUpdate.structuredContent.description, "Metadata only change");

  const versions = supabase.state.versions.filter((row) => row.prototype_id === record.id);
  assert.deepEqual(versions.map((row) => row.version).sort(), [1, 2]);
  assert.ok(supabase.state.storage.has(`${OWNER_ONE}/${record.id}/v2.html`));

  const resource = await rpc(apiBase, "resources/read", { uri: `showspace://prototypes/${record.id}` });
  assert.equal(resource.response.status, 200);
  assert.match(resource.json.result.contents[0].text, /Update probe v2/);

  const otherGet = await callTool(apiBase, "get_prototype", { id: record.id }, { token: TOKEN_TWO });
  assert.equal(otherGet.isError, true);
  assert.match(otherGet.content[0].text, /Prototype not found/);

  await callTool(apiBase, "revoke_prototype", { id: record.id });
});

test("health reports version and storage configuration; cleanup requires CRON_SECRET", async () => {
  const health = await fetch(`${apiBase}/api/health`);
  assert.equal(health.status, 200);
  const payload = await health.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.name, "showspace");
  assert.equal(payload.version, "0.4.0");
  assert.equal(payload.storageConfigured, true);
  assert.equal(payload.authConfigured, true);

  const unauthorized = await fetch(`${apiBase}/api/cleanup`);
  assert.equal(unauthorized.status, 401);
  const wrong = await fetch(`${apiBase}/api/cleanup`, { headers: { authorization: "Bearer wrong-secret" } });
  assert.equal(wrong.status, 401);

  const cleanup = await fetch(`${apiBase}/api/cleanup`, {
    headers: { authorization: "Bearer local-cron-secret" }
  });
  assert.equal(cleanup.status, 200);
  const result = await cleanup.json();
  assert.equal(result.ok, true);
  assert.ok(result.purgedPrototypes >= 1, "revoked and expired prototypes should be purged");
  assert.equal(supabase.state.prototypes.some((row) => row.revoked_at), false);
  const strayObjects = [...supabase.state.storage.keys()].filter((key) => {
    const [, id] = key.split("/");
    return !supabase.state.prototypes.some((row) => row.id === id);
  });
  assert.deepEqual(strayObjects, []);

  const healthWithMethod = await fetch(`${apiBase}/api/health`, { method: "POST" });
  assert.equal(healthWithMethod.status, 405);
});
