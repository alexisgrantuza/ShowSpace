import { applyCors, handleTokenRequest, isPreflight, readOAuthParams, sendPreflight } from "../../lib/oauth.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

// OAuth 2.1 token endpoint: authorization_code + PKCE exchange and refresh
// token rotation. Accepts application/x-www-form-urlencoded or JSON.
export default async function handler(request, response) {
  applyCors(response);
  try {
    if (isPreflight(request)) return sendPreflight(response);
    if (request.method !== "POST") {
      response.setHeader("allow", "POST, OPTIONS");
      sendJson(response, 405, { error: "invalid_request", error_description: "Method not allowed." });
      return;
    }
    const params = await readOAuthParams(request);
    const payload = await handleTokenRequest(params, request);
    response.setHeader("pragma", "no-cache");
    sendJson(response, 200, payload);
  } catch (error) {
    sendApiError(response, error, "api.oauth.token", request);
  }
}
