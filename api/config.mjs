import { getPublicConfig } from "../lib/prototype-store.mjs";
import { sendJson } from "../lib/api-response.mjs";

// Public Supabase Auth settings for the browser (URL + publishable/anon key).
// The service key never leaves server environment variables.
export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("allow", "GET");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  sendJson(response, 200, getPublicConfig());
}
