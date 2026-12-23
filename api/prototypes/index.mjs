import { authenticateActor, createPrototype, listOwnedPage, listOwnedPrototypes, parseListQuery, readJsonBody } from "../../lib/prototype-store.mjs";
import { sendJson } from "../../lib/api-response.mjs";
import { sendApiError } from "../../lib/observability.mjs";

function queryOf(request) {
  if (request.query && typeof request.query === "object") return request.query;
  try {
    return Object.fromEntries(new URL(request.url || "/", "http://localhost").searchParams.entries());
  } catch {
    return {};
  }
}

export default async function handler(request, response) {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("allow", "GET, POST");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    const actor = await authenticateActor(request);
    if (!actor) {
      sendJson(response, 401, { error: "Sign in or provide a valid ShowSpace API token." });
      return;
    }
    if (request.method === "GET") {
      const query = queryOf(request);
      if (query.limit !== undefined || query.cursor !== undefined) {
        const { limit, cursor } = parseListQuery(query);
        sendJson(response, 200, await listOwnedPage(actor.userId, { limit, cursor }, request));
        return;
      }
      sendJson(response, 200, await listOwnedPrototypes(actor.userId, request));
      return;
    }
    const record = await createPrototype(actor.userId, readJsonBody(request), request, actor);
    sendJson(response, 201, record);
  } catch (error) {
    sendApiError(response, error, "api.prototypes", request);
  }
}
