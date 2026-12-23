import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SMALL_HTML = "<!doctype html><html><head><title>Local probe</title></head><body><p>Local</p></body></html>";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function waitForLine(stream, pattern, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${pattern}`)), timeoutMs);
    const onData = (chunk) => {
      buffer += chunk;
      if (pattern.test(buffer)) {
        clearTimeout(timer);
        stream.off("data", onData);
        resolve(buffer);
      }
    };
    stream.on("data", onData);
  });
}

function startMcpSession(env) {
  const child = spawn(process.execPath, ["mcp-server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"]
  });
  const pending = new Map();
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  let nextId = 1;
  function request(method, params, timeoutMs = 8000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out calling ${method}. stderr: ${stderr.join("")}`));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
  return { child, request, notify };
}

test("local stdio MCP server publishes, lists, and revokes against npm start", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "showspace-data-"));
  const port = 4300 + Math.floor(Math.random() * 500);
  const server = spawn(process.execPath, ["server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SHOWSPACE_DATA_DIR: dataDir, SHOWSPACE_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const session = startMcpSession({ SHOWSPACE_API_URL: `http://127.0.0.1:${port}/api/prototypes`, SHOWSPACE_API_TOKEN: "" });

  t.after(async () => {
    session.child.kill();
    server.kill();
    await rm(dataDir, { recursive: true, force: true });
  });

  await waitForLine(server.stdout, /ShowSpace is running/);

  const init = await session.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "local-test", version: "1.0.0" }
  });
  assert.equal(init.result.serverInfo.name, "showspace");
  assert.equal(init.result.serverInfo.version, "0.4.0");
  session.notify("notifications/initialized", {});

  const tools = await session.request("tools/list", {});
  assert.deepEqual(
    tools.result.tools.map((tool) => tool.name).sort(),
    ["get_prototype", "list_prototypes", "publish_prototype", "revoke_prototype", "update_prototype"]
  );

  const published = await session.request("tools/call", {
    name: "publish_prototype",
    arguments: { title: "Local prototype", project: "Local project", html: SMALL_HTML }
  });
  assert.equal(published.result.isError, undefined);
  const record = published.result.structuredContent;
  assert.equal(record.title, "Local prototype");
  assert.equal(record.version, 1);
  assert.equal(record.reviewUrl, `http://127.0.0.1:${port}/p/${record.id}`);

  const metadata = await session.request("tools/call", {
    name: "get_prototype",
    arguments: { id: record.id }
  });
  assert.equal(metadata.result.isError, undefined);
  assert.equal(metadata.result.structuredContent.html, undefined);

  const withHtml = await session.request("tools/call", {
    name: "get_prototype",
    arguments: { id: record.id, includeHtml: true }
  });
  assert.equal(withHtml.result.structuredContent.html, SMALL_HTML);

  const updatedHtml = "<!doctype html><html><head><title>Local v2</title></head><body><p>Updated</p></body></html>";
  const updated = await session.request("tools/call", {
    name: "update_prototype",
    arguments: { id: record.id, title: "Local prototype v2", html: updatedHtml, visibility: "public_link" }
  });
  assert.equal(updated.result.isError, undefined);
  assert.equal(updated.result.structuredContent.version, 2);
  assert.equal(updated.result.structuredContent.reviewUrl, record.reviewUrl);
  assert.equal(updated.result.structuredContent.visibility, "public_link");

  const publicUpdated = await fetch(`http://127.0.0.1:${port}/api/prototypes/${record.id}`);
  assert.equal(publicUpdated.status, 200);
  assert.equal((await publicUpdated.json()).html, updatedHtml);

  const listed = await session.request("tools/call", { name: "list_prototypes", arguments: {} });
  assert.equal(listed.result.structuredContent.prototypes[0].id, record.id);
  assert.equal(listed.result.structuredContent.nextCursor, null);

  const publicBefore = await fetch(`http://127.0.0.1:${port}/api/prototypes/${record.id}`);
  assert.equal(publicBefore.status, 200);

  const revoked = await session.request("tools/call", { name: "revoke_prototype", arguments: { id: record.id } });
  assert.equal(revoked.result.isError, undefined);
  assert.deepEqual(revoked.result.structuredContent, { id: record.id, revoked: true });

  const publicAfter = await fetch(`http://127.0.0.1:${port}/api/prototypes/${record.id}`);
  assert.equal(publicAfter.status, 404);

  const oversize = await session.request("tools/call", {
    name: "publish_prototype",
    arguments: { title: "Too big", html: "<!doctype html><html><body>" + "x".repeat(2 * 1024 * 1024) + "</body></html>" }
  });
  assert.equal(oversize.result.isError, true);
  assert.match(oversize.result.content[0].text, /2 MB or smaller/);
  assert.doesNotMatch(oversize.result.content[0].text, /SHOWSPACE_API_TOKEN/);

  const invalidVisibility = await session.request("tools/call", {
    name: "publish_prototype",
    arguments: { title: "Bad visibility", html: SMALL_HTML, visibility: "team" }
  });
  assert.equal(invalidVisibility.result.isError, true);

  const pastExpiry = await session.request("tools/call", {
    name: "publish_prototype",
    arguments: { title: "Past expiry", html: SMALL_HTML, expiresAt: "2020-01-01T00:00:00Z" }
  });
  assert.equal(pastExpiry.result.isError, true);
  assert.match(pastExpiry.result.content[0].text, /future/);

  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const shared = await session.request("tools/call", {
    name: "publish_prototype",
    arguments: { title: "Local workspace prototype", html: SMALL_HTML, visibility: "workspace", expiresAt: future }
  });
  assert.equal(shared.result.isError, undefined);
  assert.equal(shared.result.structuredContent.visibility, "workspace");
  assert.equal(shared.result.structuredContent.expiresAt, future);

  const config = await fetch(`http://127.0.0.1:${port}/api/config`).then((response) => response.json());
  assert.equal(config.authEnabled, false);

  const gallery = await fetch(`http://127.0.0.1:${port}/api/gallery`).then((response) => response.json());
  assert.ok(Array.isArray(gallery.mine) && gallery.mine.length >= 1);
  assert.deepEqual(gallery.shared, []);
});

test("local /mcp endpoint serves the official MCP client without a token", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "showspace-data-"));
  const port = await getFreePort();
  const server = spawn(process.execPath, ["server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SHOWSPACE_DATA_DIR: dataDir, SHOWSPACE_PUBLIC_URL: `http://127.0.0.1:${port}` },
    stdio: ["ignore", "pipe", "pipe"]
  });

  const client = new Client(
    { name: "local-http-test", version: "1.0.0" },
    { versionNegotiation: { mode: "legacy" } }
  );
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));

  t.after(async () => {
    await client.close().catch(() => {});
    server.kill();
    await rm(dataDir, { recursive: true, force: true });
  });

  await waitForLine(server.stdout, /ShowSpace is running/);
  await client.connect(transport);

  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((tool) => tool.name).sort(),
    ["get_prototype", "list_prototypes", "publish_prototype", "revoke_prototype", "update_prototype"]
  );

  const published = await client.callTool({
    name: "publish_prototype",
    arguments: { title: "Local HTTP prototype", project: "Local project", html: SMALL_HTML }
  });
  assert.equal(published.isError, undefined);
  const record = published.structuredContent;
  assert.equal(record.title, "Local HTTP prototype");
  assert.equal(record.reviewUrl, `http://127.0.0.1:${port}/p/${record.id}`);

  const second = await client.callTool({
    name: "publish_prototype",
    arguments: { title: "Local HTTP second", html: SMALL_HTML.replace("Local probe", "Second probe") }
  });
  assert.equal(second.isError, undefined);

  const firstPage = await client.callTool({ name: "list_prototypes", arguments: { limit: 1 } });
  assert.equal(firstPage.structuredContent.prototypes.length, 1);
  assert.ok(firstPage.structuredContent.nextCursor);
  const secondPage = await client.callTool({
    name: "list_prototypes",
    arguments: { limit: 1, cursor: firstPage.structuredContent.nextCursor }
  });
  assert.equal(secondPage.structuredContent.prototypes.length, 1);
  assert.notEqual(secondPage.structuredContent.prototypes[0].id, firstPage.structuredContent.prototypes[0].id);
  assert.equal(secondPage.structuredContent.nextCursor, null);

  await client.callTool({ name: "revoke_prototype", arguments: { id: second.structuredContent.id } });

  const publicBefore = await fetch(`http://127.0.0.1:${port}/api/prototypes/${record.id}`);
  assert.equal(publicBefore.status, 200);
  assert.equal((await publicBefore.json()).html, SMALL_HTML);

  const oversize = await client.callTool({
    name: "publish_prototype",
    arguments: { title: "Too big", html: "<!doctype html><html><body>" + "x".repeat(2 * 1024 * 1024) + "</body></html>" }
  });
  assert.equal(oversize.isError, true);
  assert.match(oversize.content[0].text, /2 MB or smaller/);
  assert.doesNotMatch(oversize.content[0].text, /SHOWSPACE_API_TOKEN/);

  const revoked = await client.callTool({ name: "revoke_prototype", arguments: { id: record.id } });
  assert.equal(revoked.isError, undefined);
  assert.deepEqual(revoked.structuredContent, { id: record.id, revoked: true });

  const publicAfter = await fetch(`http://127.0.0.1:${port}/api/prototypes/${record.id}`);
  assert.equal(publicAfter.status, 404);
});
