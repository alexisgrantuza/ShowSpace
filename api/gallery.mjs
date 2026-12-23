import {
  ApiError,
  authenticateRequest,
  listOwnedPrototypes,
  listSharedPrototypes,
  sendJson
} from "../lib/prototype-store.mjs";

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
    const status = error instanceof ApiError ? error.status : 500;
    sendJson(response, status, { error: error instanceof Error ? error.message : "ShowSpace could not load the gallery." });
  }
}
