import {
  applyCors,
  authorizationClientInfo,
  buildAuthorizationRedirect,
  createAuthorizationCode,
  isPreflight,
  readJsonRequest,
  sendPreflight,
  validateAuthorizationRequest
} from "../../lib/oauth.mjs";
import { authenticateActor } from "../../lib/prototype-store.mjs";
import { oauthError } from "../../lib/errors.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

function queryOf(request) {
  if (request.query && typeof request.query === "object") return request.query;
  try {
    return Object.fromEntries(new URL(request.url || "/", "http://localhost").searchParams.entries());
  } catch {
    return {};
  }
}

// Browser-side authorization endpoint used by the ShowSpace consent UI.
// GET validates the request and returns client info for the consent card.
// POST (signed-in Supabase session required) records the user's allow/deny
// decision and returns the redirect URL (with a one-time code or error).
export default async function handler(request, response) {
  applyCors(response);
  try {
    if (isPreflight(request)) return sendPreflight(response);
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("allow", "GET, POST, OPTIONS");
      sendJson(response, 405, { error: "invalid_request", error_description: "Method not allowed." });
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
    sendApiError(response, error, "api.oauth.authorize", request);
  }
}
