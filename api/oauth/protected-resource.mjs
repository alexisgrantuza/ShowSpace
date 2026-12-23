import { protectedResourceMetadata } from "../../lib/oauth.mjs";
import { applyCors, isPreflight, sendPreflight } from "../../lib/oauth.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

// RFC 9728 protected-resource metadata. Rewritten from both
// /.well-known/oauth-protected-resource and its /mcp path variant.
export default async function handler(request, response) {
  applyCors(response);
  try {
    if (isPreflight(request)) return sendPreflight(response);
    if (request.method !== "GET") {
      response.setHeader("allow", "GET, OPTIONS");
      sendJson(response, 405, { error: "invalid_request", error_description: "Method not allowed." });
      return;
    }
    sendJson(response, 200, protectedResourceMetadata(request));
  } catch (error) {
    sendApiError(response, error, "api.oauth.protected_resource", request);
  }
}
