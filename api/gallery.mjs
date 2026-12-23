import {
  authenticateRequest,
  listOwnedPrototypes,
  listSharedPrototypes
} from "../lib/prototype-store.mjs";
import { sendJson } from "../lib/api-response.mjs";
import { sendApiError } from "../lib/observability.mjs";

// Signed-in gallery: the user's prototypes plus workspace-visible prototypes
// shared by other signed-in ShowSpace users.
export default async function handler(request, response) {
  try {
    if (request.method !== "GET") {
      response.setHeader("allow", "GET");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    const viewerId = await authenticateRequest(request);
    if (!viewerId) {
      sendJson(response, 401, { error: "Sign in to view your ShowSpace gallery." });
      return;
    }
    const [mine, shared] = await Promise.all([
      listOwnedPrototypes(viewerId, request),
      listSharedPrototypes(viewerId, request)
    ]);
    sendJson(response, 200, { mine, shared });
  } catch (error) {
    sendApiError(response, error, "api.gallery", request);
  }
}
