import { authenticateActor, createApiToken, listApiTokens, readJsonBody } from "../../lib/prototype-store.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

// Token management is session-only: connected MCP tokens cannot mint or list
// each other. The plaintext token is returned once on creation and never stored.
export default async function handler(request, response) {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("allow", "GET, POST");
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
    if (request.method === "GET") {
      sendJson(response, 200, { tokens: await listApiTokens(actor.userId) });
      return;
    }
    const created = await createApiToken(actor.userId, readJsonBody(request), actor);
    sendJson(response, 201, created);
  } catch (error) {
    sendApiError(response, error, "api.tokens", request);
  }
}
