import {
  ApiError,
  authenticateRequest,
  getPublicPrototype,
  revokePrototype,
  sendJson
} from "../../lib/prototype-store.mjs";

export default async function handler(request, response) {
  try {
    const id = String(request.query?.id || "");
    if (request.method === "GET") {
      const hasAuth = Boolean(request.headers?.authorization || request.headers?.Authorization);
      const viewerId = hasAuth ? await authenticateRequest(request) : null;
      const record = await getPublicPrototype(id, request, viewerId);
      sendJson(response, record ? 200 : 404, record || { error: "Prototype not found." });
      return;
    }
    if (request.method === "DELETE") {
      const ownerId = await authenticateRequest(request);
      if (!ownerId) {
        sendJson(response, 401, { error: "Sign in or provide a valid ShowSpace API token." });
        return;
      }
      const revoked = await revokePrototype(ownerId, id);
      sendJson(response, revoked ? 200 : 404, revoked ? { id, revoked: true } : { error: "Prototype not found." });
      return;
    }
    response.setHeader("allow", "GET, DELETE");
    sendJson(response, 405, { error: "Method not allowed." });
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    sendJson(response, status, { error: error instanceof Error ? error.message : "ShowSpace could not complete the request." });
  }
}
