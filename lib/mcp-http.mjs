import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import {
  ApiError,
  createPrototype,
  listOwnedPrototypes,
  revokePrototype
} from "./prototype-store.mjs";
import { registerPrototypeTools, SERVER_INFO } from "./mcp-tools.mjs";

function createStoreBackend(ownerId, publicRequest) {
  return {
    publish: (input) => createPrototype(ownerId, input, publicRequest),
    list: () => listOwnedPrototypes(ownerId, publicRequest),
    revoke: async (id) => {
      const revoked = await revokePrototype(ownerId, id);
      if (!revoked) throw new ApiError(404, "Prototype not found.");
    }
  };
}

// Web-standard fetch handler for an MCP endpoint. The hosted /mcp route and
// the local server both use it: hosted requests pass an ownerId resolved from
// the bearer token (every tool call is scoped to that owner), while the local
// server passes its file-store backend directly.
export function createShowSpaceMcpHandler({ ownerId, publicRequest, backend } = {}) {
  let resolvedBackend = backend;
  if (!resolvedBackend) {
    if (!ownerId) throw new Error("createShowSpaceMcpHandler requires an ownerId or a backend.");
    resolvedBackend = createStoreBackend(ownerId, publicRequest);
  }
  return createMcpHandler(() => {
    const server = new McpServer(SERVER_INFO);
    registerPrototypeTools(server, resolvedBackend);
    return server;
  });
}
