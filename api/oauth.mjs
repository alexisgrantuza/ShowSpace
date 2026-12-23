import {
  applyCors,
  authorizationClientInfo,
  authorizationServerMetadata,
  buildAuthorizationRedirect,
  createAuthorizationCode,
  handleTokenRequest,
  isPreflight,
  protectedResourceMetadata,
  readJsonRequest,
  readOAuthParams,
  registerClient,
  sendPreflight,
  validateAuthorizationRequest
} from "../lib/oauth.mjs";
import { authenticateActor } from "../lib/prototype-store.mjs";
import { oauthError } from "../lib/errors.mjs";
import { sendJson } from "../lib/api-response.mjs";
import { sendApiError } from "../lib/observability.mjs";

// Single serverless function serving all OAuth endpoints (kept consolidated so
// the deployment stays within the Hobby plan's 12-function limit):
//   /api/oauth/register                      (POST)  dynamic client registration
//   /api/oauth/authorize                     (GET/POST) consent validation/decision
//   /api/oauth/token                         (POST)  code exchange + refresh rotation
//   /.well-known/oauth-protected-resource[/mcp]       protected-resource metadata
//   /.well-known/oauth-authorization-server  and
//   /.well-known/openid-configuration                 authorization-server metadata
// vercel.json rewrites those paths to /api/oauth?endpoint=<name>.

const ENDPOINTS = new Set([
  "protected-resource",
  "authorization-server",
  "register",
  "authorize",
  "token"
]);

function endpointOf(request) {
  const fromQuery = request.query && typeof request.query === "object" ? request.query.endpoint : undefined;
  if (typeof fromQuery === "string" && fromQuery) return fromQuery;
  try {
    return new URL(request.url || "/", "http://localhost").searchParams.get("endpoint") || "";
  } catch {
    return "";
  }
}

function queryOf(request) {
  let raw;
  if (request.query && typeof request.query === "object") {
    raw = { ...request.query };
  } else {
    try {
      raw = Object.fromEntries(new URL(request.url || "/", "http://localhost").searchParams.entries());
    } catch {
      raw = {};
    }
  }
  delete raw.endpoint;
  return raw;
}

function allowOnly(response, methods, error = "Method not allowed.") {
  response.setHeader("allow", methods);
  sendJson(response, 405, { error: "invalid_request", error_description: error });
}

export default async function handler(request, response) {
  const endpoint = endpointOf(request);
  applyCors(response);
  if (!ENDPOINTS.has(endpoint)) {
    sendJson(response, 404, { error: "not_found", error_description: "Unknown OAuth endpoint." });
    return;
  }
  try {
    if (isPreflight(request)) return sendPreflight(response);

    if (endpoint === "protected-resource" || endpoint === "authorization-server") {
      if (request.method !== "GET") {
        allowOnly(response, "GET, OPTIONS");
        return;
      }
      sendJson(
        response,
        200,
        endpoint === "protected-resource"
          ? protectedResourceMetadata(request)
          : authorizationServerMetadata(request)
      );
      return;
    }

    if (endpoint === "register") {
      if (request.method !== "POST") {
        allowOnly(response, "POST, OPTIONS");
        return;
      }
      const body = await readJsonRequest(request, { errorCode: "invalid_client_metadata" });
      sendJson(response, 201, await registerClient(body));
      return;
    }

    if (endpoint === "token") {
      if (request.method !== "POST") {
        allowOnly(response, "POST, OPTIONS");
        return;
      }
      const params = await readOAuthParams(request);
      const payload = await handleTokenRequest(params, request);
      response.setHeader("pragma", "no-cache");
      sendJson(response, 200, payload);
      return;
    }

    if (request.method !== "GET" && request.method !== "POST") {
      allowOnly(response, "GET, POST, OPTIONS");
      return;
    }
    if (request.method === "GET") {
      const auth = await validateAuthorizationRequest(queryOf(request), request);
      sendJson(response, 200, authorizationClientInfo(auth));
      return;
    }
    const actor = await authenticateActor(request);
    if (!actor) {
      response.setHeader("www-authenticate", 'Bearer realm="showspace"');
      throw oauthError(401, "access_denied", "Sign in to ShowSpace to authorize this client.");
    }
    if (actor.actorType !== "session") {
      throw oauthError(403, "access_denied", "A signed-in ShowSpace browser session is required to authorize a client.");
    }
    const body = await readJsonRequest(request);
    const decision = body.decision;
    if (decision !== "allow" && decision !== "deny") {
      throw oauthError(400, "invalid_request", "decision must be allow or deny.");
    }
    const params = { ...queryOf(request), ...body };
    const auth = await validateAuthorizationRequest(params, request);
    if (decision === "deny") {
      sendJson(response, 200, {
        redirectUrl: buildAuthorizationRedirect(auth, {
          error: "access_denied",
          errorDescription: "The user denied the authorization request."
        })
      });
      return;
    }
    const code = await createAuthorizationCode(auth, actor.userId);
    sendJson(response, 200, { redirectUrl: buildAuthorizationRedirect(auth, { code }) });
  } catch (error) {
    const scope = `api.oauth.${endpoint.replace(/-/g, "_")}`;
    sendApiError(response, error, scope, request);
  }
}
