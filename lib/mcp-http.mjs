import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import {
  ApiError,
  createPrototype,
  getOwnedPrototype,
  listOwnedPage,
  revokePrototype,
  updatePrototype
} from "./prototype-store.mjs";
import { registerPrototypeTools, SERVER_INFO } from "./mcp-tools.mjs";

function createStoreBackend(ownerId, publicRequest, actor) {
  return {
    publish: (input) => createPrototype(ownerId, input, publicRequest, actor),
    update: (id, patch) => updatePrototype(ownerId, id, patch, publicRequest, actor),
    get: (id, options) => getOwnedPrototype(ownerId, id, options, publicRequest),
    list: (options) => listOwnedPage(ownerId, options || {}, publicRequest),
    revoke: async (id) => {
      const revoked = await revokePrototype(ownerId, id, actor);
      if (!revoked) throw new ApiError(404, "Prototype not found.");
    }
  };
}

// Web-standard fetch handler for an MCP endpoint. The hosted /mcp route and
// the local server both use it: hosted requests pass an ownerId resolved from
// the bearer token (every tool call is scoped to that owner), while the local
// server passes its file-store backend directly.
export function createShowSpaceMcpHandler({ ownerId, actor, publicRequest, backend } = {}) {
  let resolvedBackend = backend;
  if (!resolvedBackend) {
    if (!ownerId) throw new Error("createShowSpaceMcpHandler requires an ownerId or a backend.");
    resolvedBackend = createStoreBackend(ownerId, publicRequest, actor);
  }
  return createMcpHandler(() => {
    const server = new McpServer(SERVER_INFO);
    registerPrototypeTools(server, resolvedBackend);
    return server;
  });
}
