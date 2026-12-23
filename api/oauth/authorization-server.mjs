import { authorizationServerMetadata, applyCors, isPreflight, sendPreflight } from "../../lib/oauth.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

// RFC 8414 authorization-server metadata (also served at the OIDC discovery
// path). Rewritten from /.well-known/oauth-authorization-server and
// /.well-known/openid-configuration.
export default async function handler(request, response) {
  applyCors(response);
  try {
    if (isPreflight(request)) return sendPreflight(response);
    if (request.method !== "GET") {
      response.setHeader("allow", "GET, OPTIONS");
      sendJson(response, 405, { error: "invalid_request", error_description: "Method not allowed." });
      return;
    }
    sendJson(response, 200, authorizationServerMetadata(request));
  } catch (error) {
    sendApiError(response, error, "api.oauth.authorization_server", request);
  }
}
