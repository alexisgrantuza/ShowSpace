import {
  ApiError,
  authenticateRequest,
  createPrototype,
  listOwnedPrototypes,
  readJsonBody,
  sendJson
} from "../../lib/prototype-store.mjs";

export default async function handler(request, response) {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("allow", "GET, POST");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    const ownerId = await authenticateRequest(request);
    if (!ownerId) {
      sendJson(response, 401, { error: "Sign in or provide a valid ShowSpace API token." });
      return;
    }
    if (request.method === "GET") {
      sendJson(response, 200, await listOwnedPrototypes(ownerId, request));
      return;
    }
    const record = await createPrototype(ownerId, readJsonBody(request), request);
    sendJson(response, 201, record);
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    sendJson(response, status, { error: error instanceof Error ? error.message : "ShowSpace could not complete the request." });
  }
}
