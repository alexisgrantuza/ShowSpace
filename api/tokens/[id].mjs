import { authenticateActor, revokeApiToken } from "../../lib/prototype-store.mjs";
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
    if (request.method !== "DELETE") {
      response.setHeader("allow", "DELETE");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    const actor = await authenticateActor(request);
    if (!actor) {
      sendJson(response, 401, { error: "Sign in to manage ShowSpace API tokens." });
      return;
    }
    if (actor.actorType !== "session") {
      sendJson(response, 403, { error: "Token management requires a signed-in ShowSpace session, not an API token." });
      return;
    }
    const id = idOf(request);
    const revoked = await revokeApiToken(actor.userId, id, actor);
    sendJson(response, revoked ? 200 : 404, revoked ? { id, revoked: true } : { error: "Token not found." });
  } catch (error) {
    sendApiError(response, error, "api.tokens.id", request);
  }
}
