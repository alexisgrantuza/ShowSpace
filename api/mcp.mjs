import { authenticateRequest } from "../lib/prototype-store.mjs";
import { createShowSpaceMcpHandler } from "../lib/mcp-http.mjs";
import {
  RequestBodyTooLargeError,
  publicRequestLike,
  sendJson,
  sendWebResponse,
  toWebRequest
} from "../lib/node-http-adapter.mjs";

// Hosted Streamable HTTP MCP endpoint, rewritten from /mcp (see vercel.json).
// Stateless: every request is authenticated with a ShowSpace bearer token and
// served by a fresh MCP server scoped to that token's owner.
export default async function handler(request, response) {
  try {
    const ownerId = await authenticateRequest(request);
    if (!ownerId) {
      response.setHeader("www-authenticate", 'Bearer realm="showspace"');
      sendJson(response, 401, {
        error: "invalid_token",
        error_description: "A valid ShowSpace API token is required."
      });
      return;
    }
    const webRequest = await toWebRequest(request);
    const mcpHandler = createShowSpaceMcpHandler({ ownerId, publicRequest: publicRequestLike(request) });
    const webResponse = await mcpHandler.fetch(webRequest);
    await sendWebResponse(response, webResponse);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      sendJson(response, 413, { error: "Request is too large." });
      return;
    }
    const status = typeof error?.status === "number" ? error.status : 500;
    console.error("ShowSpace MCP request failed:", error instanceof Error ? error.message : error);
    if (!response.headersSent) {
      sendJson(response, status, { error: error instanceof Error ? error.message : "ShowSpace could not complete the request." });
    } else {
      response.destroy(error);
    }
  }
}
