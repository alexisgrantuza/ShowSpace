import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { registerPrototypeTools, SERVER_INFO } from "./lib/mcp-tools.mjs";

const API_URL = process.env.SHOWSPACE_API_URL || "http://127.0.0.1:4173/api/prototypes";
const API_TOKEN = process.env.SHOWSPACE_API_TOKEN || "";

async function callApi(path, options) {
  const headers = new Headers(options?.headers || {});
  if (API_TOKEN) headers.set("authorization", "Bearer " + API_TOKEN);
  let response;
  try {
    response = await fetch(API_URL + path, { ...options, headers });
  } catch (error) {
    throw new Error("Could not reach ShowSpace at " + API_URL + ".");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "ShowSpace returned HTTP " + response.status + ".");
    error.status = response.status;
    throw error;
  }
  return payload;
}

const backend = {
  publish: (input) => callApi("", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input)
  }),
  list: () => callApi("", { method: "GET" }),
  revoke: (id) => callApi("/" + encodeURIComponent(id), { method: "DELETE" })
};

function createServer() {
  const server = new McpServer(SERVER_INFO);
  registerPrototypeTools(server, backend);
  return server;
}

void serveStdio(createServer);
