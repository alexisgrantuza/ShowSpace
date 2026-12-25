import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : null);
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

test("set-password finds an account by email and updates its password without email", async () => {
  const calls = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/auth/v1/admin/users") {
      calls.push({ method: request.method, path: url.pathname, headers: request.headers, body: null });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ users: [{ id: "user-1", email: "owner@example.com" }] }));
      return;
    }
    if (request.method === "PUT" && url.pathname === "/auth/v1/admin/users/user-1") {
      const body = await readJson(request);
      calls.push({ method: request.method, path: url.pathname, headers: request.headers, body });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "user-1", email: "owner@example.com" }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ msg: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const password = "test password 123";
  try {
    const child = spawn(process.execPath, ["scripts/set-password.mjs", "owner@example.com"], {
      cwd: ROOT,
      env: {
        ...process.env,
        SUPABASE_URL: `http://127.0.0.1:${port}`,
        SUPABASE_SECRET_KEY: "test-admin-key",
        SHOWSPACE_NEW_PASSWORD: password
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", resolve);
    });
    assert.equal(code, 0, stderr);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].headers.apikey, "test-admin-key");
    assert.equal(calls[0].headers.authorization, "Bearer test-admin-key");
    assert.equal(calls[1].method, "PUT");
    assert.equal(calls[1].path, "/auth/v1/admin/users/user-1");
    assert.deepEqual(calls[1].body, { password });
    assert.match(stdout, /Password updated for owner@example\.com/);
    assert.match(stdout, /No email was sent/);
    assert.equal(stdout.includes(password), false);
    assert.equal(stderr, "");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
