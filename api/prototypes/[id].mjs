import {
  authenticateActor,
  getPublicPrototype,
  readJsonBody,
  revokePrototype,
  updatePrototype
} from "../../lib/prototype-store.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

function idOf(request) {
  if (request.query?.id) return String(request.query.id);
  try {
    const pathname = new URL(request.url || "/", "http://localhost").pathname;
    return decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    return "";
  }
}

export default async function handler(request, response) {
  try {
    const id = idOf(request);
    if (request.method === "GET") {
      const hasAuth = Boolean(request.headers?.authorization || request.headers?.Authorization);
      const actor = hasAuth ? await authenticateActor(request) : null;
      const record = await getPublicPrototype(id, request, actor?.userId || null);
      sendJson(response, record ? 200 : 404, record || { error: "Prototype not found." });
      return;
    }
    if (request.method === "PATCH") {
      const actor = await authenticateActor(request);
      if (!actor) {
        sendJson(response, 401, { error: "Sign in or provide a valid ShowSpace API token." });
        return;
      }
      const record = await updatePrototype(actor.userId, id, readJsonBody(request), request, actor);
      sendJson(response, 200, record);
      return;
    }
    if (request.method === "DELETE") {
      const actor = await authenticateActor(request);
      if (!actor) {
        sendJson(response, 401, { error: "Sign in or provide a valid ShowSpace API token." });
        return;
      }
      const revoked = await revokePrototype(actor.userId, id, actor);
      sendJson(response, revoked ? 200 : 404, revoked ? { id, revoked: true } : { error: "Prototype not found." });
      return;
    }
    response.setHeader("allow", "GET, PATCH, DELETE");
    sendJson(response, 405, { error: "Method not allowed." });
  } catch (error) {
    sendApiError(response, error, "api.prototype", request);
  }
}
