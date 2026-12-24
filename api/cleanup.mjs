import { runCleanup } from "../lib/prototype-store.mjs";
import { sendJson } from "../lib/api-response.mjs";
import { sendApiError } from "../lib/observability.mjs";

function authorized(request, secret) {
  const header = request.headers?.authorization || request.headers?.Authorization || "";
  return String(header).trim() === `Bearer ${secret}`;
}

// Scheduled cleanup endpoint (Vercel Cron sends GET with the CRON_SECRET
// bearer token). Purges revoked/expired prototypes, their Storage objects,
// orphaned Storage objects, old rate-limit usage events, and expired/stale
// OAuth codes, tokens, grants, and unused clients.
export default async function handler(request, response) {
  try {
    if (request.method !== "GET" && request.method !== "POST") {
      response.setHeader("allow", "GET, POST");
      sendJson(response, 405, { error: "Method not allowed." });
      return;
    }
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      sendJson(response, 503, { error: "Cleanup is not configured. Set CRON_SECRET in the server environment." });
      return;
    }
    if (!authorized(request, secret)) {
      response.setHeader("www-authenticate", 'Bearer realm="showspace-cron"');
      sendJson(response, 401, { error: "Unauthorized." });
      return;
    }
    const result = await runCleanup();
    sendJson(response, 200, result);
  } catch (error) {
    sendApiError(response, error, "api.cleanup", request);
  }
}
