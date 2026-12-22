import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { startMockSupabase } from "./mock-supabase.mjs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import mcpEndpoint from "../api/mcp.mjs";
import prototypeById from "../api/prototypes/[id].mjs";

const OWNER_ONE = "11111111-1111-4111-8111-111111111111";
const OWNER_TWO = "22222222-2222-4222-8222-222222222222";
const TOKEN_ONE = "ss_live_" + "a".repeat(43);
const TOKEN_TWO = "ss_live_" + "b".repeat(43);
const PUBLIC_URL = "https://showspace.test";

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
    tokens: [
      { owner_id: OWNER_ONE, token_hash: sha256(TOKEN_ONE) },
      { owner_id: OWNER_TWO, token_hash: sha256(TOKEN_TWO) }
    ]
  });
  process.env.SUPABASE_URL = supabase.url;
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.SHOWSPACE_PUBLIC_URL = PUBLIC_URL;

  apiServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    try {
      if (url.pathname === "/mcp") {
        await mcpEndpoint(request, response);
        return;
      }
      const match = url.pathname.match(/^\/api\/prototypes\/([^/]+)$/);
      if (match) {
        request.query = { id: decodeURIComponent(match[1]) };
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
  assert.equal(init.json.result.serverInfo.version, "0.3.0");

  const initialized = await postMcp(apiBase, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(initialized.response.status, 202);

  const list = await rpc(apiBase, "tools/list", {});
  assert.equal(list.response.status, 200);
  assert.deepEqual(
    list.json.result.tools.map((tool) => tool.name).sort(),
    ["list_prototypes", "publish_prototype", "revoke_prototype"]
  );
  const publish = list.json.result.tools.find((tool) => tool.name === "publish_prototype");
  assert.ok(publish.inputSchema.properties.html, "publish_prototype should advertise its html input");
});

test("publishes, lists, serves publicly, and revokes through MCP", async () => {
  const published = await callTool(apiBase, "publish_prototype", {
    title: "Probe prototype",
    project: "Probe",
    description: "End-to-end check",
    html: SMALL_HTML
  });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.title, "Probe prototype");
  assert.equal(record.project, "Probe");
  assert.equal(record.reviewUrl, `${PUBLIC_URL}/p/${record.id}`);
  assert.match(published.content[0].text, /Review link: https:\/\/showspace\.test\/p\//);

  const listed = await callTool(apiBase, "list_prototypes", {});
  assert.equal(listed.structuredContent.prototypes.length, 1);
  assert.equal(listed.structuredContent.prototypes[0].id, record.id);

  const publicResponse = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(publicResponse.status, 200);
  const publicRecord = await publicResponse.json();
  assert.equal(publicRecord.html, SMALL_HTML);
  assert.equal(publicRecord.title, "Probe prototype");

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

  const otherList = await callTool(apiBase, "list_prototypes", {}, { token: TOKEN_TWO });
  assert.deepEqual(otherList.structuredContent.prototypes, []);

  const otherRevoke = await callTool(apiBase, "revoke_prototype", { id: record.id }, { token: TOKEN_TWO });
  assert.equal(otherRevoke.isError, true);
  assert.match(otherRevoke.content[0].text, /Prototype not found/);

  const stillPublic = await fetch(`${apiBase}/api/prototypes/${record.id}`);
  assert.equal(stillPublic.status, 200);

  await callTool(apiBase, "revoke_prototype", { id: record.id });
});

test("surfaces validation errors from the API without the config hint", async () => {
  const oversize = await callTool(apiBase, "publish_prototype", {
    title: "Too big",
    html: "<!doctype html><html><body>" + "x".repeat(300 * 1024) + "</body></html>"
  });
  assert.equal(oversize.isError, true);
  assert.match(oversize.content[0].text, /300 KB or smaller/);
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
        ["list_prototypes", "publish_prototype", "revoke_prototype"]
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
