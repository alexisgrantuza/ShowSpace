import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";

const API_URL = process.env.SHOWSPACE_API_URL || "http://127.0.0.1:4173/api/prototypes";

async function callApi(path, options) {
  const response = await fetch(API_URL + path, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "ShowSpace returned HTTP " + response.status + ".");
  }
  return payload;
}

function createServer() {
  const server = new McpServer({ name: "showspace", version: "0.2.0" });

  server.registerTool(
    "publish_prototype",
    {
      title: "Publish a prototype to ShowSpace",
      description: "Publish a self-contained HTML prototype you created from the current project into ShowSpace. Use project context already available to you, keep the preview fictional or approved for sharing, and return the review URL.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(120).describe("Short, human-readable prototype title."),
        project: z.string().trim().max(120).optional().describe("Project or product name shown in the ShowSpace gallery."),
        description: z.string().trim().max(500).optional().describe("Brief summary shown to reviewers."),
        html: z.string().min(1).describe("Complete, self-contained HTML document for the prototype.")
      })
    },
    async ({ title, project, description, html }) => {
      try {
        const record = await callApi("", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title, project, description, html })
        });
        return {
          content: [{ type: "text", text: "Published " + record.title + " to ShowSpace. Review link: " + record.reviewUrl }],
          structuredContent: record
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: "Could not publish to ShowSpace: " + error.message + " Make sure ShowSpace is running with npm start." }],
          isError: true
        };
      }
    }
  );

  server.registerTool(
    "list_prototypes",
    {
      title: "List ShowSpace prototypes",
      description: "List prototypes already published into the current local ShowSpace workspace.",
      inputSchema: z.object({})
    },
    async () => {
      try {
        const records = await callApi("", { method: "GET" });
        return {
          content: [{ type: "text", text: JSON.stringify(records, null, 2) }],
          structuredContent: { prototypes: records }
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: "Could not read ShowSpace: " + error.message + " Make sure ShowSpace is running with npm start." }],
          isError: true
        };
      }
    }
  );

  return server;
}

void serveStdio(createServer);
