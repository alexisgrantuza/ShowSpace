import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { startMockSupabase } from "./mock-supabase.mjs";
import mcpEndpoint from "../api/mcp.mjs";
import configEndpoint from "../api/config.mjs";
import healthEndpoint from "../api/health.mjs";
import galleryEndpoint from "../api/gallery.mjs";
import prototypesEndpoint from "../api/prototypes/index.mjs";
import prototypeById from "../api/prototypes/[id].mjs";
import tokensEndpoint from "../api/tokens/index.mjs";
import tokenById from "../api/tokens/[id].mjs";
import cleanupEndpoint from "../api/cleanup.mjs";
import oauthEndpoint from "../api/oauth.mjs";

const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_A = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJhIn0.session-oauth-a";
const SESSION_B = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJiIn0.session-oauth-b";
const PERSONAL_TOKEN = "ss_live_" + "p".repeat(43);
const PUBLIC_URL = "https://showspace.test";
const CRON_SECRET = "local-cron-secret";
const REDIRECT_URI = "http://127.0.0.1:1455/callback";
const SMALL_HTML = "<!doctype html><html><head><title>OAuth probe</title></head><body><h1>Hello OAuth</h1></body></html>";
// Mirrors vercel.json: every public OAuth path rewrites to the single
// /api/oauth function with an endpoint query parameter.
const OAUTH_REWRITES = new Map([
  ["/api/oauth/register", "register"],
  ["/api/oauth/authorize", "authorize"],
  ["/api/oauth/token", "token"],
  ["/.well-known/oauth-protected-resource", "protected-resource"],
  ["/.well-known/oauth-protected-resource/mcp", "protected-resource"],
  ["/.well-known/oauth-authorization-server", "authorization-server"],
  ["/.well-known/openid-configuration", "authorization-server"]
]);

let supabase;
let apiServer;
let apiBase;
let nextRpcId = 1;

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function newPkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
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

async function postMcp(body, { token = "" } = {}) {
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
    { jsonrpc: "2.0", id: nextRpcId++, method: "tools/call", params: { name, arguments: args } },
    options
  );
  assert.equal(response.status, 200);
  assert.ok(json?.result, "tools/call should return a JSON-RPC result: " + JSON.stringify(json));
  return json.result;
}

async function call(path, { method = "GET", headers = {}, body, form } = {}) {
  const init = { method, headers: { ...headers } };
  if (form !== undefined) {
    init.headers["content-type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    if (!init.headers["content-type"]) init.headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const response = await fetch(apiBase + path, init);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, status: response.status, headers: response.headers, json, text };
}

function session(token) {
  return { authorization: "Bearer " + token };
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

async function registerClient(overrides = {}) {
  return call("/api/oauth/register", {
    method: "POST",
    body: {
      client_name: "Codex Desktop",
      redirect_uris: [REDIRECT_URI],
      ...overrides
    }
  });
}

function authorizeParams({ clientId, redirectUri = REDIRECT_URI, challenge, state = "state-123", extra = {} }) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    ...extra
  };
}

async function exchangeToken(fields, { json = false } = {}) {
  if (json) {
    return call("/api/oauth/token", { method: "POST", body: fields });
  }
  return call("/api/oauth/token", { method: "POST", form: fields });
}

async function authorizeClient({ sessionToken = SESSION_A, clientId, redirectUri = REDIRECT_URI, challenge, state, extra = {} }) {
  const params = authorizeParams({ clientId, redirectUri, challenge, state, extra });
  const allow = await call("/api/oauth/authorize", {
    method: "POST",
    headers: session(sessionToken),
    body: { ...params, decision: "allow" }
  });
  const code = allow.json?.redirectUrl ? new URL(allow.json.redirectUrl).searchParams.get("code") : null;
  return { params, allow, code };
}

async function createGrant({
  sessionToken = SESSION_A,
  clientName = "Codex Test",
  redirectUri = REDIRECT_URI,
  scope,
  resource,
  jsonToken = false,
  tokenOverrides = {}
} = {}) {
  const client = await registerClient({ client_name: clientName, redirect_uris: [redirectUri] });
  assert.equal(client.status, 201, "client registration failed: " + client.text);
  const { verifier, challenge } = newPkce();
  const extra = {};
  if (scope !== undefined) extra.scope = scope;
  if (resource !== undefined) extra.resource = resource;
  const { allow, code } = await authorizeClient({
    sessionToken,
    clientId: client.json.client_id,
    redirectUri,
    challenge,
    extra
  });
  assert.equal(allow.status, 200, "authorize failed: " + allow.text);
  assert.match(code || "", /^ss_code_/);
  const token = await exchangeToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: client.json.client_id,
    code_verifier: verifier,
    ...tokenOverrides
  }, { json: jsonToken });
  assert.equal(token.status, 200, "token exchange failed: " + token.text);
  const grant = supabase.state.oauthGrants
    .filter((row) => row.client_id === client.json.client_id && row.owner_id === (sessionToken === SESSION_A ? OWNER_A : OWNER_B))
    .at(-1);
  return {
    client: client.json,
    redirectUri,
    verifier,
    challenge,
    code,
    allow,
    token: token.json,
    tokenResponse: token,
    grant
  };
}

before(async () => {
  supabase = await startMockSupabase({
    secretKey: "sb_secret_test",
    anonKey: "sb_publishable_test",
    tokens: [
      { owner_id: OWNER_A, token_hash: sha256(PERSONAL_TOKEN), label: "Personal fallback" }
    ],
    sessions: [
      { access_token: SESSION_A, id: OWNER_A, email: "a@showspace.test" },
      { access_token: SESSION_B, id: OWNER_B, email: "b@showspace.test" }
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
      const route = async (handler) => {
        if (url.pathname.startsWith("/api/") && (request.method === "POST" || request.method === "PATCH")) {
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          const text = Buffer.concat(chunks).toString("utf8");
          request.body = text ? JSON.parse(text) : undefined;
        }
        await handler(request, response);
      };

      if (url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/oauth")) {
        request.query = Object.fromEntries(url.searchParams.entries());
      }
      if (url.pathname === "/mcp") {
        await mcpEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/oauth" || OAUTH_REWRITES.has(url.pathname)) {
        const endpoint = OAUTH_REWRITES.get(url.pathname) || url.searchParams.get("endpoint") || "";
        request.query = { ...Object.fromEntries(url.searchParams.entries()), endpoint };
        // The consolidated OAuth handler parses its own body (JSON or form-urlencoded).
        await oauthEndpoint(request, response);
        return;
      }
      if (url.pathname === "/api/config") return void (await route(configEndpoint));
      if (url.pathname === "/api/health") return void (await route(healthEndpoint));
      if (url.pathname === "/api/cleanup") return void (await route(cleanupEndpoint));
      if (url.pathname === "/api/gallery") return void (await route(galleryEndpoint));
      if (url.pathname === "/api/tokens") return void (await route(tokensEndpoint));
      if (url.pathname === "/api/prototypes") return void (await route(prototypesEndpoint));
      const tokenMatch = url.pathname.match(/^\/api\/tokens\/([^/]+)$/);
      if (tokenMatch) {
        await route(async (req, res) => {
          req.query.id = decodeURIComponent(tokenMatch[1]);
          await tokenById(req, res);
        });
        return;
      }
      const prototypeMatch = url.pathname.match(/^\/api\/prototypes\/([^/]+)$/);
      if (prototypeMatch) {
        await route(async (req, res) => {
          req.query.id = decodeURIComponent(prototypeMatch[1]);
          await prototypeById(req, res);
        });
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

test("serves OAuth discovery metadata, CORS, and the MCP resource_metadata challenge", async () => {
  const protectedResource = await call("/.well-known/oauth-protected-resource");
  assert.equal(protectedResource.status, 200);
  assert.equal(protectedResource.headers.get("access-control-allow-origin"), "*");
  assert.equal(protectedResource.headers.get("cache-control"), "no-store");
  assert.deepEqual(protectedResource.json, {
    resource: `${PUBLIC_URL}/mcp`,
    authorization_servers: [PUBLIC_URL],
    scopes_supported: ["mcp:tools"],
    bearer_methods_supported: ["header"],
    resource_name: "ShowSpace MCP"
  });

  const resourcePathVariant = await call("/.well-known/oauth-protected-resource/mcp");
  assert.equal(resourcePathVariant.status, 200);
  assert.deepEqual(resourcePathVariant.json, protectedResource.json);

  for (const path of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
    const metadata = await call(path);
    assert.equal(metadata.status, 200, path);
    assert.equal(metadata.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(metadata.json, {
      issuer: PUBLIC_URL,
      authorization_endpoint: `${PUBLIC_URL}/oauth/authorize`,
      token_endpoint: `${PUBLIC_URL}/api/oauth/token`,
      registration_endpoint: `${PUBLIC_URL}/api/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["mcp:tools"]
    });
  }

  const direct = await call("/api/oauth?endpoint=protected-resource");
  assert.equal(direct.status, 200);
  assert.deepEqual(direct.json, protectedResource.json);

  const unknownEndpoint = await call("/api/oauth?endpoint=unknown");
  assert.equal(unknownEndpoint.status, 404);

  for (const path of ["/api/oauth/register", "/api/oauth/authorize", "/api/oauth/token"]) {
    const preflight = await call(path, { method: "OPTIONS" });
    assert.equal(preflight.status, 204, path);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.match(preflight.headers.get("access-control-allow-methods") || "", /POST/);
  }

  const missingAuth = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(missingAuth.response.status, 401);
  const challenge = missingAuth.response.headers.get("www-authenticate") || "";
  assert.match(challenge, /^Bearer\b/);
  assert.match(challenge, /realm="showspace"/);
  assert.ok(challenge.includes(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`));
  assert.match(challenge, /scope="mcp:tools"/);
  assert.doesNotMatch(challenge, /error=/);
  assert.equal(missingAuth.json.error, "invalid_token");
  assert.match(missingAuth.json.error_description, /OAuth/);

  const invalidAuth = await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { token: "not-a-token" });
  assert.equal(invalidAuth.response.status, 401);
  const invalidChallenge = invalidAuth.response.headers.get("www-authenticate") || "";
  assert.ok(invalidChallenge.includes(`resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`));
  assert.match(invalidChallenge, /error="invalid_token"/);
});

test("registers public clients and enforces redirect URI and metadata rules", async () => {
  const valid = await registerClient({
    client_name: "Codex Desktop",
    redirect_uris: [REDIRECT_URI, "http://localhost:4321/cb", "https://client.example.test/callback"],
    scope: "mcp:tools"
  });
  assert.equal(valid.status, 201);
  assert.match(valid.json.client_id, /^ss_client_[A-Za-z0-9_-]{16,}$/);
  assert.equal(valid.json.client_name, "Codex Desktop");
  assert.equal(valid.json.token_endpoint_auth_method, "none");
  assert.deepEqual(valid.json.redirect_uris, [REDIRECT_URI, "http://localhost:4321/cb", "https://client.example.test/callback"]);
  assert.deepEqual(valid.json.grant_types, ["authorization_code", "refresh_token"]);
  assert.deepEqual(valid.json.response_types, ["code"]);
  assert.equal(valid.json.scope, "mcp:tools");
  assert.equal(typeof valid.json.client_id_issued_at, "number");

  const stored = supabase.state.oauthClients.find((row) => row.client_id === valid.json.client_id);
  assert.ok(stored, "registered client should be stored");
  assert.equal(stored.token_endpoint_auth_method, "none");

  const cases = [
    [{ redirect_uris: ["http://example.test/callback"] }, "invalid_redirect_uri"],
    [{ redirect_uris: ["https://client.example.test/callback#fragment"] }, "invalid_redirect_uri"],
    [{ redirect_uris: ["https://user:pass@client.example.test/callback"] }, "invalid_redirect_uri"],
    [{ redirect_uris: [] }, "invalid_redirect_uri"],
    [{ redirect_uris: "https://client.example.test/callback" }, "invalid_redirect_uri"],
    [{ token_endpoint_auth_method: "client_secret_basic" }, "invalid_client_metadata"],
    [{ grant_types: ["refresh_token"] }, "invalid_client_metadata"],
    [{ response_types: ["token"] }, "invalid_client_metadata"],
    [{ scope: "openid" }, "invalid_client_metadata"]
  ];
  for (const [overrides, errorCode] of cases) {
    const result = await registerClient(overrides);
    assert.equal(result.status, 400, JSON.stringify(overrides));
    assert.equal(result.json.error, errorCode, JSON.stringify(overrides));
    assert.ok(result.json.error_description);
  }

  const malformed = await call("/api/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json"
  });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.json.error, "invalid_client_metadata");
});

test("caps dynamic client registrations per hour", async () => {
  const savedClients = supabase.state.oauthClients.splice(0);
  try {
    await withEnv("SHOWSPACE_OAUTH_REGISTRATIONS_PER_HOUR", "2", async () => {
      const first = await registerClient({ client_name: "Cap 1" });
      const second = await registerClient({ client_name: "Cap 2" });
      assert.equal(first.status, 201, first.text);
      assert.equal(second.status, 201, second.text);

      const capped = await registerClient({ client_name: "Cap 3" });
      assert.equal(capped.status, 429, capped.text);
      assert.equal(capped.json.error, "temporarily_unavailable");
      assert.equal(capped.headers.get("retry-after"), "3600");
      assert.ok(capped.json.error_description);
      assert.equal(supabase.state.oauthClients.length, 2);
    });
  } finally {
    supabase.state.oauthClients.splice(0, supabase.state.oauthClients.length, ...savedClients);
  }
});

test("resolves CIMD clients over HTTPS and rejects unsafe or mismatched metadata", async () => {
  const { challenge } = newPkce();
  const realFetch = globalThis.fetch;
  let metadataFetches = 0;
  const metadataRequests = [];

  const metadataFor = (clientId, overrides = {}) => JSON.stringify({
    client_id: clientId,
    client_name: "Metadata Client",
    redirect_uris: ["https://client.example.test/callback"],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: "mcp:tools",
    ...overrides
  });

  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://client.example.test/")) {
      metadataFetches += 1;
      metadataRequests.push({ url, method: init?.method, redirect: init?.redirect });
      if (url.endsWith("/valid.json")) {
        return new Response(metadataFor(url), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/mismatch.json")) {
        return new Response(
          metadataFor(url, { client_id: "https://evil.example.test/client.json" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/huge.json")) {
        return new Response(
          JSON.stringify({
            client_name: "Huge",
            redirect_uris: ["https://client.example.test/callback"],
            pad: "a".repeat(70 * 1024)
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    }
    return realFetch(input, init);
  };

  try {
    const clientId = "https://client.example.test/valid.json";
    const params = authorizeParams({
      clientId,
      redirectUri: "https://client.example.test/callback",
      challenge
    });
    const valid = await call("/api/oauth/authorize?" + new URLSearchParams(params).toString());
    assert.equal(valid.status, 200, valid.text);
    assert.equal(valid.json.client.clientId, clientId);
    assert.equal(valid.json.client.clientName, "Metadata Client");
    assert.equal(valid.json.client.redirectUri, "https://client.example.test/callback");
    assert.equal(valid.json.client.redirectHost, "client.example.test");
    assert.equal(valid.json.scope, "mcp:tools");
    assert.equal(metadataRequests.length, 1);
    assert.equal(metadataRequests[0].method, "GET");
    assert.equal(metadataRequests[0].redirect, "error");

    const mismatch = await call("/api/oauth/authorize?" + new URLSearchParams(authorizeParams({
      clientId: "https://client.example.test/mismatch.json",
      redirectUri: "https://client.example.test/callback",
      challenge
    })).toString());
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.json.error, "invalid_client");

    const huge = await call("/api/oauth/authorize?" + new URLSearchParams(authorizeParams({
      clientId: "https://client.example.test/huge.json",
      redirectUri: "https://client.example.test/callback",
      challenge
    })).toString());
    assert.equal(huge.status, 400);
    assert.equal(huge.json.error, "invalid_client");

    const beforeBlocked = metadataFetches;
    for (const blockedId of [
      "https://localhost/client.json",
      "https://127.0.0.1/client.json",
      "https://[::1]/client.json",
      "http://client.example.test/valid.json"
    ]) {
      const blocked = await call("/api/oauth/authorize?" + new URLSearchParams(authorizeParams({
        clientId: blockedId,
        redirectUri: "https://client.example.test/callback",
        challenge
      })).toString());
      assert.equal(blocked.status, 400, blockedId);
      assert.equal(blocked.json.error, "invalid_client", blockedId);
    }
    assert.equal(metadataFetches, beforeBlocked, "blocked metadata hosts must not be fetched");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("validates authorization requests and never redirects unknown clients or redirect URIs", async () => {
  const client = (await registerClient({ client_name: "Validation Client" })).json;
  const { challenge } = newPkce();

  const valid = await call("/api/oauth/authorize?" + new URLSearchParams(authorizeParams({
    clientId: client.client_id,
    challenge,
    extra: { resource: `${PUBLIC_URL}/mcp/` }
  })).toString());
  assert.equal(valid.status, 200, valid.text);
  assert.equal(valid.json.client.clientId, client.client_id);
  assert.equal(valid.json.client.clientName, "Validation Client");
  assert.equal(valid.json.client.redirectUri, REDIRECT_URI);
  assert.equal(valid.json.client.redirectHost, "127.0.0.1:1455");
  assert.equal(valid.json.scope, "mcp:tools");
  assert.equal(valid.json.resource, `${PUBLIC_URL}/mcp`);

  const failures = [
    [
      { ...authorizeParams({ clientId: "ss_client_" + "z".repeat(24), challenge }) },
      "invalid_client"
    ],
    [
      authorizeParams({ clientId: client.client_id, redirectUri: "http://127.0.0.1:9999/other", challenge }),
      "invalid_request"
    ],
    [
      authorizeParams({ clientId: client.client_id, redirectUri: `${REDIRECT_URI}/../other`, challenge }),
      "invalid_request"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge, extra: { response_type: "token" } }),
      "unsupported_response_type"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge: "" }),
      "invalid_request"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge: "too-short" }),
      "invalid_request"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge, extra: { code_challenge_method: "plain" } }),
      "invalid_request"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge, extra: { scope: "openid" } }),
      "invalid_scope"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge, extra: { resource: "https://evil.example.test/mcp" } }),
      "invalid_target"
    ],
    [
      authorizeParams({ clientId: client.client_id, challenge, state: "s".repeat(1025) }),
      "invalid_request"
    ]
  ];
  for (const [params, errorCode] of failures) {
    const result = await call("/api/oauth/authorize?" + new URLSearchParams(params).toString());
    assert.equal(result.status, 400, JSON.stringify(params));
    assert.equal(result.json.error, errorCode, JSON.stringify(params) + " -> " + result.text);
    assert.ok(result.json.error_description);
    assert.equal(result.response.headers.get("location"), null);
  }

  const validParams = authorizeParams({ clientId: client.client_id, challenge });
  const unauthenticated = await call("/api/oauth/authorize", {
    method: "POST",
    body: { ...validParams, decision: "allow" }
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.json.error, "access_denied");
  assert.match(unauthenticated.headers.get("www-authenticate") || "", /^Bearer\b/);

  const tokenActor = await call("/api/oauth/authorize", {
    method: "POST",
    headers: session(PERSONAL_TOKEN),
    body: { ...validParams, decision: "allow" }
  });
  assert.equal(tokenActor.status, 403);
  assert.equal(tokenActor.json.error, "access_denied");

  const badDecision = await call("/api/oauth/authorize", {
    method: "POST",
    headers: session(SESSION_A),
    body: { ...validParams, decision: "maybe" }
  });
  assert.equal(badDecision.status, 400);
  assert.equal(badDecision.json.error, "invalid_request");

  // Regression: the consent UI calls the consolidated function directly with
  // endpoint in the same query string as the OAuth params. Concatenating
  // location.search after "?endpoint=authorize" used to produce a second "?"
  // inside the endpoint value, making the dispatcher return 404 not_found.
  const directParams = new URLSearchParams(authorizeParams({ clientId: client.client_id, challenge }));
  directParams.set("endpoint", "authorize");
  const directUrl = "/api/oauth?" + directParams.toString();
  const direct = await call(directUrl);
  assert.equal(direct.status, 200, direct.text);
  assert.equal(direct.json.client.clientId, client.client_id);
  assert.equal(direct.json.scope, "mcp:tools");

  const malformed = await call("/api/oauth?endpoint=authorize" + "?" + new URLSearchParams(validParams).toString());
  assert.equal(malformed.status, 404);
  assert.equal(malformed.json.error, "not_found");
  assert.equal(malformed.json.error_description, "Unknown OAuth endpoint.");
});

test("issues authorization codes on allow/deny and enforces PKCE, client, resource, and replay checks", async () => {
  const client = (await registerClient({ client_name: "PKCE Client" })).json;
  const { verifier, challenge } = newPkce();

  // Deny returns an access_denied redirect with state and no code.
  const deny = await call("/api/oauth/authorize", {
    method: "POST",
    headers: session(SESSION_A),
    body: { ...authorizeParams({ clientId: client.client_id, challenge, state: "deny-state" }), decision: "deny" }
  });
  assert.equal(deny.status, 200);
  const deniedUrl = new URL(deny.json.redirectUrl);
  assert.equal(deniedUrl.origin + deniedUrl.pathname, REDIRECT_URI);
  assert.equal(deniedUrl.searchParams.get("error"), "access_denied");
  assert.equal(deniedUrl.searchParams.get("state"), "deny-state");
  assert.ok(deniedUrl.searchParams.get("error_description"));
  assert.equal(deniedUrl.searchParams.get("code"), null);

  // Allow issues a one-time code with state preserved.
  const first = await authorizeClient({
    clientId: client.client_id,
    challenge,
    state: "allow-state"
  });
  assert.equal(first.allow.status, 200);
  const allowedUrl = new URL(first.allow.json.redirectUrl);
  assert.equal(allowedUrl.searchParams.get("state"), "allow-state");
  assert.match(first.code, /^ss_code_[A-Za-z0-9_-]+$/);

  // PKCE failures and mismatched client/redirect/resource do not consume the code.
  const wrongVerifier = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: newPkce().verifier
  });
  assert.equal(wrongVerifier.status, 400);
  assert.equal(wrongVerifier.json.error, "invalid_grant");
  assert.match(wrongVerifier.json.error_description, /PKCE/);

  const wrongClient = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: REDIRECT_URI,
    client_id: "ss_client_" + "q".repeat(24),
    code_verifier: verifier
  });
  assert.equal(wrongClient.status, 400);
  assert.equal(wrongClient.json.error, "invalid_grant");

  const wrongRedirect = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: "http://127.0.0.1:9999/callback",
    client_id: client.client_id,
    code_verifier: verifier
  });
  assert.equal(wrongRedirect.status, 400);
  assert.equal(wrongRedirect.json.error, "invalid_grant");

  const wrongResource = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: verifier,
    resource: "https://evil.example.test/mcp"
  });
  assert.equal(wrongResource.status, 400);
  assert.equal(wrongResource.json.error, "invalid_target");

  const exchanged = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: verifier,
    resource: `${PUBLIC_URL}/mcp/`
  });
  assert.equal(exchanged.status, 200, exchanged.text);
  assert.equal(exchanged.headers.get("access-control-allow-origin"), "*");
  assert.equal(exchanged.headers.get("pragma"), "no-cache");
  assert.match(exchanged.json.access_token, /^ss_oauth_[A-Za-z0-9_-]+$/);
  assert.match(exchanged.json.refresh_token, /^ss_refresh_[A-Za-z0-9_-]+$/);
  assert.equal(exchanged.json.token_type, "Bearer");
  assert.equal(exchanged.json.expires_in, 3600);
  assert.equal(exchanged.json.refresh_token_expires_in, 2592000);
  assert.equal(exchanged.json.scope, "mcp:tools");

  const storedCode = supabase.state.oauthCodes.find((row) => row.code_hash === sha256(first.code));
  assert.ok(storedCode);
  assert.ok(!JSON.stringify(storedCode).includes(first.code), "authorization codes must be stored hashed");
  assert.ok(storedCode.used_at);
  const storedAccess = supabase.state.oauthTokens.find((row) => row.token_hash === sha256(exchanged.json.access_token));
  assert.ok(storedAccess);
  assert.equal(storedAccess.token_type, "access");
  assert.ok(!JSON.stringify(supabase.state.oauthTokens).includes(exchanged.json.access_token));
  assert.ok(!JSON.stringify(supabase.state.oauthTokens).includes(exchanged.json.refresh_token));

  const replay = await exchangeToken({
    grant_type: "authorization_code",
    code: first.code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: verifier
  });
  assert.equal(replay.status, 400);
  assert.equal(replay.json.error, "invalid_grant");

  const unknownCode = await exchangeToken({
    grant_type: "authorization_code",
    code: "ss_code_" + "x".repeat(43),
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: verifier
  });
  assert.equal(unknownCode.status, 400);
  assert.equal(unknownCode.json.error, "invalid_grant");

  // JSON token requests are accepted as well as form-urlencoded.
  const secondPkce = newPkce();
  const second = await authorizeClient({ clientId: client.client_id, challenge: secondPkce.challenge });
  const jsonExchange = await exchangeToken({
    grant_type: "authorization_code",
    code: second.code,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: secondPkce.verifier
  }, { json: true });
  assert.equal(jsonExchange.status, 200, jsonExchange.text);
  assert.match(jsonExchange.json.access_token, /^ss_oauth_/);

  const missingGrantType = await exchangeToken({ code: "ss_code_" + "y".repeat(43) });
  assert.equal(missingGrantType.status, 400);
  assert.equal(missingGrantType.json.error, "invalid_request");

  const badGrantType = await exchangeToken({ grant_type: "password" });
  assert.equal(badGrantType.status, 400);
  assert.equal(badGrantType.json.error, "unsupported_grant_type");

  const expiredCode = await call("/api/oauth/authorize", {
    method: "POST",
    headers: session(SESSION_A),
    body: { ...authorizeParams({ clientId: client.client_id, challenge }), decision: "allow" }
  });
  const expiredValue = new URL(expiredCode.json.redirectUrl).searchParams.get("code");
  const expiredRow = supabase.state.oauthCodes.find((row) => row.code_hash === sha256(expiredValue));
  expiredRow.expires_at = new Date(Date.now() - 1000).toISOString();
  const expiredExchange = await exchangeToken({
    grant_type: "authorization_code",
    code: expiredValue,
    redirect_uri: REDIRECT_URI,
    client_id: client.client_id,
    code_verifier: verifier
  });
  assert.equal(expiredExchange.status, 400);
  assert.equal(expiredExchange.json.error, "invalid_grant");
});

test("accepts OAuth access tokens on MCP with owner scoping, audit logs, and session-only token management", async () => {
  const grantA = await createGrant({ sessionToken: SESSION_A, clientName: "Codex Grant A" });
  const grantB = await createGrant({ sessionToken: SESSION_B, clientName: "Codex Grant B" });

  const grantRow = grantA.grant;
  assert.ok(grantRow, "grant row should exist");
  assert.equal(grantRow.client_name, "Codex Grant A");
  assert.equal(grantRow.resource, `${PUBLIC_URL}/mcp`);
  assert.equal(grantRow.expires_at.length > 0, true);

  const accessRow = supabase.state.oauthTokens.find(
    (row) => row.grant_id === grantRow.id && row.token_type === "access"
  );
  assert.ok(accessRow);
  assert.equal(accessRow.last_used_at, null);

  const published = await callTool(
    "publish_prototype",
    { title: "OAuth publish", project: "OAuth", html: SMALL_HTML },
    { token: grantA.token.access_token }
  );
  assert.equal(published.isError, undefined, JSON.stringify(published));
  const record = published.structuredContent;
  assert.equal(record.visibility, "private");
  assert.equal(record.reviewUrl, `${PUBLIC_URL}/p/${record.id}`);

  assert.ok(
    supabase.state.oauthTokens.find((row) => row.id === accessRow.id).last_used_at,
    "access token last_used_at should be touched"
  );

  const listA = await callTool("list_prototypes", {}, { token: grantA.token.access_token });
  assert.equal(listA.isError, undefined);
  assert.ok(listA.structuredContent.prototypes.some((item) => item.id === record.id));

  const listB = await callTool("list_prototypes", {}, { token: grantB.token.access_token });
  assert.equal(listB.isError, undefined);
  assert.equal(listB.structuredContent.prototypes.some((item) => item.id === record.id), false);

  const getB = await callTool(
    "get_prototype",
    { id: record.id },
    { token: grantB.token.access_token }
  );
  assert.equal(getB.isError, true);

  const ownerGallery = await call("/api/gallery", { headers: session(grantA.token.access_token) });
  assert.equal(ownerGallery.status, 200, ownerGallery.text);
  assert.ok(ownerGallery.json.mine.some((item) => item.id === record.id));

  const tokenManagerDenied = await call("/api/tokens", { headers: session(grantA.token.access_token) });
  assert.equal(tokenManagerDenied.status, 403);
  const revokeDenied = await call(`/api/tokens/${grantRow.id}`, {
    method: "DELETE",
    headers: session(grantA.token.access_token)
  });
  assert.equal(revokeDenied.status, 403);

  const createAudit = supabase.state.audit.find(
    (entry) => entry.action === "token.create" && entry.actor_id === grantRow.id
  );
  assert.ok(createAudit, "token.create audit entry should exist");
  assert.equal(createAudit.actor_type, "oauth");
  assert.equal(createAudit.owner_id, OWNER_A);
  assert.equal(createAudit.metadata.via, "oauth");
  assert.equal(createAudit.metadata.clientId, grantA.client.client_id);
  assert.equal(createAudit.metadata.clientName, "Codex Grant A");
  assert.equal(createAudit.metadata.grantId, grantRow.id);
  assert.equal(createAudit.metadata.scope, "mcp:tools");
  assert.equal(createAudit.metadata.resource, `${PUBLIC_URL}/mcp`);

  const publishAudit = supabase.state.audit.find(
    (entry) => entry.action === "publish" && entry.prototype_id === record.id
  );
  assert.ok(publishAudit);
  assert.equal(publishAudit.actor_type, "oauth");
  assert.equal(publishAudit.actor_id, grantRow.id);

  const revoked = await callTool(
    "revoke_prototype",
    { id: record.id },
    { token: grantA.token.access_token }
  );
  assert.equal(revoked.isError, undefined);
});

test("rotates refresh tokens, rejects reuse, and revokes OAuth grants through the token manager", async () => {
  const grant = await createGrant({ sessionToken: SESSION_A, clientName: "Refresh Client" });
  const clientId = grant.client.client_id;
  const grantRow = grant.grant;

  const refreshed = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: grant.token.refresh_token,
    client_id: clientId
  });
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.match(refreshed.json.access_token, /^ss_oauth_/);
  assert.match(refreshed.json.refresh_token, /^ss_refresh_/);
  assert.notEqual(refreshed.json.access_token, grant.token.access_token);
  assert.notEqual(refreshed.json.refresh_token, grant.token.refresh_token);
  assert.equal(refreshed.json.expires_in, 3600);
  assert.equal(refreshed.json.refresh_token_expires_in, 2592000);
  assert.equal(refreshed.json.scope, "mcp:tools");

  const oldRefreshRow = supabase.state.oauthTokens.find((row) => row.token_hash === sha256(grant.token.refresh_token));
  assert.ok(oldRefreshRow.revoked_at, "rotated refresh token should be revoked");

  const replay = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: grant.token.refresh_token,
    client_id: clientId
  });
  assert.equal(replay.status, 400);
  assert.equal(replay.json.error, "invalid_grant");

  const wrongClient = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: refreshed.json.refresh_token,
    client_id: "ss_client_" + "b".repeat(24)
  });
  assert.equal(wrongClient.status, 400);
  assert.equal(wrongClient.json.error, "invalid_grant");

  const wrongResource = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: refreshed.json.refresh_token,
    client_id: clientId,
    resource: "https://evil.example.test/mcp"
  });
  assert.equal(wrongResource.status, 400);
  assert.equal(wrongResource.json.error, "invalid_target");

  const rotatedAgain = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: refreshed.json.refresh_token,
    client_id: clientId
  });
  assert.equal(rotatedAgain.status, 200, rotatedAgain.text);
  assert.notEqual(rotatedAgain.json.refresh_token, refreshed.json.refresh_token);

  const published = await callTool(
    "publish_prototype",
    { title: "Refreshed publish", html: SMALL_HTML },
    { token: rotatedAgain.json.access_token }
  );
  assert.equal(published.isError, undefined, JSON.stringify(published));
  const publishedId = published.structuredContent.id;

  const listed = await call("/api/tokens", { headers: session(SESSION_A) });
  assert.equal(listed.status, 200);
  const oauthEntry = listed.json.tokens.find((item) => item.id === grantRow.id);
  assert.ok(oauthEntry, "OAuth grant should appear in the token manager");
  assert.equal(oauthEntry.kind, "oauth");
  assert.equal(oauthEntry.label, "Refresh Client (OAuth)");
  assert.equal(oauthEntry.clientId, clientId);
  assert.equal(oauthEntry.active, true);
  assert.equal(oauthEntry.revoked, false);
  const personalEntry = listed.json.tokens.find((item) => item.label === "Personal fallback");
  assert.ok(personalEntry);
  assert.equal(personalEntry.kind, "token");

  const otherUserRevoke = await call(`/api/tokens/${grantRow.id}`, {
    method: "DELETE",
    headers: session(SESSION_B)
  });
  assert.equal(otherUserRevoke.status, 404);

  const revoked = await call(`/api/tokens/${grantRow.id}`, {
    method: "DELETE",
    headers: session(SESSION_A)
  });
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.json, { id: grantRow.id, revoked: true });

  const revokedGrant = supabase.state.oauthGrants.find((row) => row.id === grantRow.id);
  assert.ok(revokedGrant.revoked_at);
  const activeTokensForGrant = supabase.state.oauthTokens.filter(
    (row) => row.grant_id === grantRow.id && !row.revoked_at
  );
  assert.equal(activeTokensForGrant.length, 0, "revoking a grant should revoke all its tokens");

  // A revoked grant must fail authentication at the endpoint itself.
  const rawMcp = await postMcp(
    { jsonrpc: "2.0", id: nextRpcId++, method: "tools/list" },
    { token: rotatedAgain.json.access_token }
  );
  assert.equal(rawMcp.response.status, 401);
  assert.match(rawMcp.response.headers.get("www-authenticate") || "", /error="invalid_token"/);

  const revokedRefresh = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: rotatedAgain.json.refresh_token,
    client_id: clientId
  });
  assert.equal(revokedRefresh.status, 400);
  assert.equal(revokedRefresh.json.error, "invalid_grant");

  const afterRevoke = await call("/api/tokens", { headers: session(SESSION_A) });
  const revokedEntry = afterRevoke.json.tokens.find((item) => item.id === grantRow.id);
  assert.ok(revokedEntry);
  assert.equal(revokedEntry.active, false);
  assert.equal(revokedEntry.revoked, true);

  const revokeAudit = supabase.state.audit.find(
    (entry) => entry.action === "token.revoke" && entry.metadata?.grantId === grantRow.id
  );
  assert.ok(revokeAudit, "token.revoke audit entry for the OAuth grant should exist");
  assert.equal(revokeAudit.owner_id, OWNER_A);
  assert.equal(revokeAudit.actor_type, "session");
  assert.equal(revokeAudit.metadata.via, "oauth");
  assert.equal(revokeAudit.metadata.clientId, clientId);
  assert.equal(revokeAudit.metadata.label, "Refresh Client (OAuth)");

  // Revoked prototype cleanup: leave no active prototype from this test.
  const cleanupPrototype = await call(`/api/prototypes/${publishedId}`, {
    method: "DELETE",
    headers: session(SESSION_A)
  });
  assert.equal(cleanupPrototype.status, 200, cleanupPrototype.text);
});

test("cleanup removes expired OAuth codes, tokens, and grants", async () => {
  const now = Date.now();
  const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;

  supabase.state.oauthCodes.push(
    { id: "code-expired", code_hash: "hash-code-expired", expires_at: iso(-hour), used_at: null, created_at: iso(-2 * hour) },
    { id: "code-used-stale", code_hash: "hash-code-used-stale", expires_at: iso(5 * 60 * 1000), used_at: iso(-2 * day), created_at: iso(-3 * day) },
    { id: "code-used-fresh", code_hash: "hash-code-used-fresh", client_id: "ss_client_cleanup_code", expires_at: iso(5 * 60 * 1000), used_at: iso(-hour), created_at: iso(-2 * hour) }
  );
  supabase.state.oauthTokens.push(
    { id: "token-expired", grant_id: "grant-cleanup", token_hash: "hash-token-expired", expires_at: iso(-hour), revoked_at: null },
    { id: "token-revoked-stale", grant_id: "grant-cleanup", token_hash: "hash-token-revoked-stale", expires_at: iso(day), revoked_at: iso(-2 * day) },
    { id: "token-active", grant_id: "grant-cleanup", token_hash: "hash-token-active", expires_at: iso(hour), revoked_at: null }
  );
  supabase.state.oauthGrants.push(
    { id: "grant-expired", client_id: "ss_client_cleanup_expired", expires_at: iso(-hour), revoked_at: null },
    { id: "grant-revoked-stale", client_id: "ss_client_cleanup_revoked", expires_at: iso(day), revoked_at: iso(-2 * day) },
    { id: "grant-active", client_id: "ss_client_cleanup_active", expires_at: iso(day), revoked_at: null }
  );
  supabase.state.oauthClients.push(
    { client_id: "ss_client_cleanup_orphan_stale", client_name: "Stale orphan", redirect_uris: [REDIRECT_URI], created_at: iso(-8 * day) },
    { client_id: "ss_client_cleanup_active", client_name: "Stale with grant", redirect_uris: [REDIRECT_URI], created_at: iso(-8 * day) },
    { client_id: "ss_client_cleanup_code", client_name: "Stale with code", redirect_uris: [REDIRECT_URI], created_at: iso(-8 * day) },
    { client_id: "ss_client_cleanup_fresh", client_name: "Fresh unused", redirect_uris: [REDIRECT_URI], created_at: iso(-hour) }
  );

  const result = await call("/api/cleanup", { headers: session(CRON_SECRET) });
  assert.equal(result.status, 200, result.text);
  assert.ok(result.json.deletedOAuthCodes >= 2, "expected at least 2 expired/stale OAuth codes deleted");
  assert.ok(result.json.deletedOAuthTokens >= 2, "expected at least 2 expired/stale OAuth tokens deleted");
  assert.ok(result.json.deletedOAuthGrants >= 2, "expected at least 2 expired/stale OAuth grants deleted");
  assert.equal(result.json.deletedOAuthClients, 1);
  assert.equal(typeof result.json.deletedOAuthCodes, "number");
  assert.equal(typeof result.json.deletedOAuthTokens, "number");
  assert.equal(typeof result.json.deletedOAuthGrants, "number");
  assert.equal(typeof result.json.deletedOAuthClients, "number");

  const hasCode = (id) => supabase.state.oauthCodes.some((row) => row.id === id);
  const hasToken = (id) => supabase.state.oauthTokens.some((row) => row.id === id);
  const hasGrant = (id) => supabase.state.oauthGrants.some((row) => row.id === id);
  const hasClient = (id) => supabase.state.oauthClients.some((row) => row.client_id === id);

  assert.equal(hasCode("code-expired"), false);
  assert.equal(hasCode("code-used-stale"), false);
  assert.equal(hasCode("code-used-fresh"), true);
  assert.equal(hasToken("token-expired"), false);
  assert.equal(hasToken("token-revoked-stale"), false);
  assert.equal(hasToken("token-active"), true);
  assert.equal(hasGrant("grant-expired"), false);
  assert.equal(hasGrant("grant-revoked-stale"), false);
  assert.equal(hasGrant("grant-active"), true);
  assert.equal(hasClient("ss_client_cleanup_orphan_stale"), false);
  assert.equal(hasClient("ss_client_cleanup_active"), true);
  assert.equal(hasClient("ss_client_cleanup_code"), true);
  assert.equal(hasClient("ss_client_cleanup_fresh"), true);
});
