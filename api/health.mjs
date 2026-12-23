import { getPublicConfig } from "../lib/supabase.mjs";
import { SERVER_INFO } from "../lib/mcp-tools.mjs";
import { sendJson } from "../lib/api-response.mjs";

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("allow", "GET");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  const publicConfig = getPublicConfig();
  const storageConfigured = Boolean(
    process.env.SUPABASE_URL && (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  );
  sendJson(response, 200, {
    ok: true,
    name: SERVER_INFO.name,
    version: SERVER_INFO.version,
    storageConfigured,
    authConfigured: publicConfig.authEnabled,
    time: new Date().toISOString()
  });
}
