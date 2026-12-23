import * as z from "zod/v4";

const CONFIG_HINT = " Check SHOWSPACE_API_URL and SHOWSPACE_API_TOKEN in the MCP configuration.";
export const SERVER_INFO = { name: "showspace", version: "0.3.0" };

const publishInputSchema = z.object({
  title: z.string().trim().min(1).max(120).describe("Short, human-readable prototype title."),
  project: z.string().trim().max(120).optional().describe("Project or product name shown in the ShowSpace gallery."),
  description: z.string().trim().max(500).optional().describe("Brief summary shown to reviewers."),
  html: z.string().min(1).describe("Complete, self-contained HTML document for the prototype."),
  visibility: z.enum(["private", "workspace", "public_link"]).optional().describe(
    "Who can open the prototype. Defaults to private (owner only). Use workspace to share with signed-in ShowSpace users, or public_link to let anyone with the link open it. Only choose a wider visibility when the user asks to share."
  ),
  expiresAt: z.string().optional().describe(
    "Optional ISO-8601 timestamp after which the review link stops working, for example 2026-12-31T18:00:00Z."
  )
});

// Only connection-level failures get the MCP configuration hint. Rejections
// from the ShowSpace API (validation, size, auth, missing prototype) already
// carry their own message and should be surfaced to the model as-is.
function failure(message, error, hint) {
  const detail = error instanceof Error ? error.message : String(error);
  const isRemoteRejection = typeof error?.status === "number" && error.status < 500;
  return {
    content: [{ type: "text", text: message + detail + (isRemoteRejection ? "" : hint) }],
    isError: true
  };
}

export function registerPrototypeTools(server, backend) {
  server.registerTool(
    "publish_prototype",
    {
      title: "Publish a prototype to ShowSpace",
      description: "Publish a self-contained HTML prototype you created from the current project into ShowSpace. Use project context already available to you, keep the preview fictional or approved for sharing, and return the review URL. Prototypes are private by default; ask before setting workspace or public_link visibility.",
      inputSchema: publishInputSchema
    },
    async ({ title, project, description, html, visibility, expiresAt }) => {
      try {
        const record = await backend.publish({ title, project, description, html, visibility, expiresAt });
        const access = record.visibility === "public_link"
          ? " Anyone with the review link can open it. Review link: " + record.reviewUrl
          : record.visibility === "workspace"
            ? " Shared with signed-in ShowSpace users. Review link: " + record.reviewUrl
            : " Private to your ShowSpace account. Review link: " + record.reviewUrl;
        return {
          content: [{ type: "text", text: "Published " + record.title + " to ShowSpace." + access }],
          structuredContent: record
        };
      } catch (error) {
        return failure("Could not publish to ShowSpace: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "list_prototypes",
    {
      title: "List ShowSpace prototypes",
      description: "List prototypes published by the connected ShowSpace API token.",
      inputSchema: z.object({})
    },
    async () => {
      try {
        const records = await backend.list();
        return {
          content: [{ type: "text", text: JSON.stringify(records, null, 2) }],
          structuredContent: { prototypes: records }
        };
      } catch (error) {
        return failure("Could not read ShowSpace: ", error, CONFIG_HINT);
      }
    }
  );

  server.registerTool(
    "revoke_prototype",
    {
      title: "Revoke a ShowSpace prototype link",
      description: "Revoke a prototype owned by the connected ShowSpace API token so its review link stops working.",
      inputSchema: z.object({
        id: z.string().uuid().describe("Prototype ID returned when the prototype was published.")
      })
    },
    async ({ id }) => {
      try {
        await backend.revoke(id);
        return {
          content: [{ type: "text", text: "Revoked the ShowSpace review link for prototype " + id + "." }],
          structuredContent: { id, revoked: true }
        };
      } catch (error) {
        return failure("Could not revoke the ShowSpace prototype: ", error, CONFIG_HINT);
      }
    }
  );
}
