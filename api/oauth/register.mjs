import { applyCors, isPreflight, readJsonRequest, registerClient, sendPreflight } from "../../lib/oauth.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

// RFC 7591 dynamic client registration for public MCP clients (PKCE, no
// client secret). Returns 201 with the new client_id.
export default async function handler(request, response) {
  applyCors(response);
  try {
    if (isPreflight(request)) return sendPreflight(response);
    if (request.method !== "POST") {
      response.setHeader("allow", "POST, OPTIONS");
      sendJson(response, 405, { error: "invalid_request", error_description: "Method not allowed." });
      return;
    }
    const body = await readJsonRequest(request, { errorCode: "invalid_client_metadata" });
    const registered = await registerClient(body);
    sendJson(response, 201, registered);
  } catch (error) {
    sendApiError(response, error, "api.oauth.register", request);
  }
}
