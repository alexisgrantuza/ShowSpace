import { authenticateActor } from "../lib/prototype-store.mjs";
import { createShowSpaceMcpHandler } from "../lib/mcp-http.mjs";
import {
  RequestBodyTooLargeError,
  publicRequestLike,
  sendJson,
  sendWebResponse,
  toWebRequest
} from "../lib/node-http-adapter.mjs";
import { logEvent, logError, sendApiError } from "../lib/observability.mjs";
import { mcpChallengeHeader } from "../lib/oauth.mjs";

// Hosted Streamable HTTP MCP endpoint, rewritten from /mcp (see vercel.json).
// Stateless: every request is authenticated with a ShowSpace bearer token and
// served by a fresh MCP server scoped to that token's owner.
export default async function handler(request, response) {
  try {
    const actor = await authenticateActor(request);
    if (!actor) {
      const hasAuth = Boolean(String(request.headers?.authorization || request.headers?.Authorization || "").trim());
      response.setHeader("www-authenticate", mcpChallengeHeader(request, { invalidToken: hasAuth }));
      sendJson(response, 401, {
        error: "invalid_token",
        error_description: "Connect with OAuth or authenticate with a valid ShowSpace personal API token."
      });
      return;
    }
    const webRequest = await toWebRequest(request);
    const mcpHandler = createShowSpaceMcpHandler({
      ownerId: actor.userId,
      actor,
      publicRequest: publicRequestLike(request)
    });
    const webResponse = await mcpHandler.fetch(webRequest);
    await sendWebResponse(response, webResponse);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      logEvent("warn", "api.mcp", { status: 413, message: error.message });
      if (!response.headersSent) sendJson(response, 413, { error: "Request is too large." });
      return;
    }
    if (response.headersSent) {
      logError("api.mcp", error, { method: request.method, path: "/mcp" });
      response.destroy(error);
      return;
    }
    sendApiError(response, error, "api.mcp", request);
  }
}
