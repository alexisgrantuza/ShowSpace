import * as z from "zod/v4";
import { ResourceTemplate } from "@modelcontextprotocol/server";
import { LIMITS } from "./validation.mjs";
import { logEvent } from "./observability.mjs";

const CONFIG_HINT = " Check SHOWSPACE_API_URL and SHOWSPACE_API_TOKEN in the MCP configuration.";
export const SERVER_INFO = { name: "showspace", version: "0.4.0" };

const VISIBILITY_SCHEMA = z.enum(["private", "workspace", "public_link"]);
const HTML_DESCRIPTION = `Complete, self-contained HTML document for the prototype (maximum ${LIMITS.MAX_HTML_BYTES / (1024 * 1024)} MB). Include CSS and JavaScript inline.`;

const prototypeSchema = z.object({
  id: z.string().describe("Stable prototype ID."),
  title: z.string().describe("Human-readable title."),
  project: z.string().describe("Project name shown in the ShowSpace gallery."),
  description: z.string().describe("Short summary shown to reviewers."),
  visibility: VISIBILITY_SCHEMA.describe("Who can open the review link."),
  expiresAt: z.string().nullable().describe("ISO-8601 expiration timestamp, or null when the link does not expire."),
  createdAt: z.string().describe("ISO-8601 creation timestamp."),
  updatedAt: z.string().describe("ISO-8601 timestamp of the latest change."),
  version: z.number().describe("Content version; increases each time the HTML changes."),
  reviewUrl: z.string().describe("Stable ShowSpace review URL.")
});

const publishInputSchema = z.object({
  title: z.string().trim().min(1).max(LIMITS.MAX_TITLE).describe("Short, human-readable prototype title."),
  project: z.string().trim().max(LIMITS.MAX_PROJECT).optional().describe("Project or product name shown in the ShowSpace gallery."),
  description: z.string().trim().max(LIMITS.MAX_DESCRIPTION).optional().describe("Brief summary shown to reviewers."),
  html: z.string().min(1).describe(HTML_DESCRIPTION),
  visibility: VISIBILITY_SCHEMA.optional().describe(
    "Who can open the prototype. Defaults to private (owner only). Use workspace to share with signed-in ShowSpace users, or public_link to let anyone with the link open it. Only choose a wider visibility when the user asks to share."
  ),
  expiresAt: z.string().optional().describe(
    "Optional ISO-8601 timestamp after which the review link stops working, for example 2026-12-31T18:00:00Z."
  ),
  idempotencyKey: z.string().trim().min(1).max(LIMITS.MAX_IDEMPOTENCY_KEY).optional().describe(
    "Optional retry key. Retrying publish_prototype with the same key returns the already-created prototype instead of creating a duplicate."
  )
});

const updateInputSchema = z.object({
  id: z.string().uuid().describe("Prototype ID to update. The review URL stays the same."),
  title: z.string().trim().min(1).max(LIMITS.MAX_TITLE).optional().describe("New title; omit to keep the current one."),
  project: z.string().trim().max(LIMITS.MAX_PROJECT).optional().describe("New project name; omit to keep the current one."),
  description: z.string().trim().max(LIMITS.MAX_DESCRIPTION).optional().describe("New summary; omit to keep the current one."),
  html: z.string().min(1).optional().describe("Replacement HTML document. Supplying new HTML creates a new version under the same review URL."),
  visibility: VISIBILITY_SCHEMA.optional().describe("New visibility. Only widen sharing when the user asks."),
  expiresAt: z.string().nullable().optional().describe("New ISO-8601 expiration timestamp, or null to remove the expiration.")
});

const getInputSchema = z.object({
  id: z.string().uuid().describe("Prototype ID to inspect."),
  includeHtml: z.boolean().optional().describe("Set true to include the current HTML document in the result. Defaults to false (metadata only).")
});

const listInputSchema = z.object({
  limit: z.number().int().min(1).max(LIMITS.LIST_LIMIT_MAX).optional().describe(
    `Page size, 1-${LIMITS.LIST_LIMIT_MAX}. Defaults to ${LIMITS.LIST_LIMIT_DEFAULT}.`
  ),
  cursor: z.string().optional().describe("Opaque nextCursor returned by a previous list_prototypes call.")
});

const revokeInputSchema = z.object({
  id: z.string().uuid().describe("Prototype ID returned when the prototype was published.")
});

const prototypeListSchema = z.object({
  prototypes: z.array(prototypeSchema),
  nextCursor: z.string().nullable().describe("Pass as cursor to read the next page; null when there are no more results.")
});

const revokeOutputSchema = z.object({
  id: z.string(),
  revoked: z.boolean()
});

// Only connection-level and auth failures get the MCP configuration hint.
// Validation, size, quota, rate-limit, and not-found errors from the ShowSpace
// API already carry their real reason and should be surfaced as-is.
function failure(tool, prefix, error, hint) {
  const detail = error instanceof Error ? error.message : String(error);
  const status = typeof error?.status === "number" ? error.status : 0;
  const configHint = !status || status === 401 || status === 403 ? hint : "";
  logEvent("warn", "mcp.tool_error", {
    tool,
    status: status || undefined,
    code: error?.code,
    message: detail
  });
  return {
    content: [{ type: "text", text: prefix + detail + configHint }],
    isError: true
  };
}

function accessSummary(record) {
  if (record.visibility === "public_link") return "Anyone with the review link can open it.";
  if (record.visibility === "workspace") return "Shared with signed-in ShowSpace users.";
  return "Private to your ShowSpace account.";
}

export function registerPrototypeTools(server, backend) {
  server.registerTool(
    "publish_prototype",
    {
      title: "Publish a prototype to ShowSpace",
      description: [
        "Publish a complete, self-contained HTML prototype to ShowSpace and return a stable review URL.",
        "Workflow:",
        "1. Build the prototype from the current project context, then call publish_prototype once.",
        "2. Give it a clear short title, an optional project name and one-sentence description.",
        "3. Default visibility is private (owner only). Only use workspace or public_link when the user explicitly asks to share.",
        "4. Tell the user the returned reviewUrl. To revise an existing prototype, call update_prototype with its id instead of publishing again so the link stays stable and no duplicate is created.",
        "5. Never publish secrets, credentials, customer data, or private source code; keep preview data fictional or approved for sharing."
      ].join(" "),
      inputSchema: publishInputSchema,
      outputSchema: prototypeSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async (input) => {
      try {
        const record = await backend.publish(input);
        return {
          content: [{
            type: "text",
            text: `Published version ${record.version} of ${record.title} to ShowSpace. ${accessSummary(record)} Review link: ${record.reviewUrl}`
          }],
          structuredContent: record
        };
      } catch (error) {
        return failure("publish_prototype", "Could not publish to ShowSpace: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "update_prototype",
    {
      title: "Update a ShowSpace prototype",
      description: [
        "Update an existing ShowSpace prototype by id while keeping the same review URL.",
        "Use this when the user asks for changes to a prototype you already published instead of publishing a new one.",
        "Provide only the fields that change. Supplying replacement html creates a new version; omit html for metadata-only changes.",
        "Visibility still defaults to private on first publish; only widen it when the user asks. Set expiresAt to null to remove an existing expiration."
      ].join(" "),
      inputSchema: updateInputSchema,
      outputSchema: prototypeSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ id, ...patch }) => {
      try {
        const record = await backend.update(id, patch);
        return {
          content: [{
            type: "text",
            text: `Updated ${record.title} to version ${record.version}. The review link is unchanged: ${record.reviewUrl} ${accessSummary(record)}`
          }],
          structuredContent: record
        };
      } catch (error) {
        return failure("update_prototype", "Could not update the ShowSpace prototype: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "get_prototype",
    {
      title: "Get a ShowSpace prototype",
      description: [
        "Read metadata for one prototype owned by this connection, including its version and review URL.",
        "Pass includeHtml=true to also retrieve the current HTML document, for example before modifying it with update_prototype.",
        "This tool is read-only."
      ].join(" "),
      inputSchema: getInputSchema,
      outputSchema: prototypeSchema.extend({ html: z.string().optional() }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ id, includeHtml }) => {
      try {
        const record = await backend.get(id, { includeHtml: Boolean(includeHtml) });
        return {
          content: [{ type: "text", text: JSON.stringify(record, null, 2) }],
          structuredContent: record
        };
      } catch (error) {
        return failure("get_prototype", "Could not read the ShowSpace prototype: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "list_prototypes",
    {
      title: "List ShowSpace prototypes",
      description: [
        "List active prototypes owned by this ShowSpace connection, newest first.",
        "Results are paginated: call with no arguments for the first page, then pass the returned nextCursor as cursor (and optionally limit) to read further pages.",
        "Use this to find an existing prototype id before updating or revoking it. This tool is read-only."
      ].join(" "),
      inputSchema: listInputSchema,
      outputSchema: prototypeListSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ limit, cursor } = {}) => {
      try {
        const page = await backend.list({ limit, cursor });
        const payload = {
          prototypes: Array.isArray(page?.prototypes) ? page.prototypes : [],
          nextCursor: page?.nextCursor || null
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload
        };
      } catch (error) {
        return failure("list_prototypes", "Could not read ShowSpace: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "revoke_prototype",
    {
      title: "Revoke a ShowSpace prototype link",
      description: [
        "Revoke a prototype owned by this connection so its review link stops working immediately.",
        "This is destructive: only call it when the user asks to remove or revoke the prototype. The id remains in audit history but the review URL returns not found."
      ].join(" "),
      inputSchema: revokeInputSchema,
      outputSchema: revokeOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ id }) => {
      try {
        await backend.revoke(id);
        return {
          content: [{ type: "text", text: "Revoked the ShowSpace review link for prototype " + id + "." }],
          structuredContent: { id, revoked: true }
        };
      } catch (error) {
        return failure("revoke_prototype", "Could not revoke the ShowSpace prototype: ", error, CONFIG_HINT);
      }
    }
  );

  // Optional resource (T-8): lets MCP clients reference a prototype by a
  // showspace:// URI without another tool call.
  server.registerResource(
    "prototype",
    new ResourceTemplate("showspace://prototypes/{id}", { list: undefined }),
    {
      title: "ShowSpace prototype",
      description: "Metadata and stable review URL for a ShowSpace prototype owned by this connection.",
      mimeType: "application/json"
    },
    async (uri, variables) => {
      const id = typeof variables?.id === "string" ? variables.id : "";
      const record = await backend.get(id, { includeHtml: false });
      return {
        contents: [{
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(record, null, 2)
        }]
      };
    }
  );
}
