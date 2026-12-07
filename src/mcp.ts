import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NOT_FOUND_MESSAGE } from "./constants.js";
import type { Caller, KnowledgeService } from "./service.js";

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const json = (value: unknown) => text(JSON.stringify(value, null, 2));

/**
 * Builds an MCP server bound to one authenticated caller. The three tools take no team
 * argument: the team is fixed here, from the caller's API key.
 */
export function createMcpServer(service: KnowledgeService, caller: Caller): McpServer {
  const server = new McpServer({ name: "secure-knowledge-assistant", version: "1.0.0" });

  server.registerTool(
    "search_knowledge",
    {
      title: "Search company knowledge",
      description:
        "Search the company documents available to you. Returns the most relevant sections with document, version and section identifiers for citation. Returns a generic not-found message when nothing relevant is available.",
      inputSchema: {
        query: z.string().min(1).max(1000).describe("What you want to find out, in plain words"),
        top_k: z.number().int().min(1).max(5).optional().describe("Maximum number of sections to return (default 5)"),
      },
    },
    async ({ query, top_k }) => {
      const outcome = await service.searchKnowledge(caller, query, top_k ?? 5);
      return outcome.status === "ok" ? json({ results: outcome.results }) : text(NOT_FOUND_MESSAGE);
    },
  );

  server.registerTool(
    "get_document_section",
    {
      title: "Get a document section",
      description:
        "Fetch the full text of one section of a document you can access, using the doc_id and section_id from search_knowledge or list_sources. Returns the same generic not-found message for sections that do not exist and sections you cannot access.",
      inputSchema: {
        doc_id: z.string().min(1).max(200).describe("Document identifier, e.g. hr-leave-policy"),
        section_id: z.string().min(1).max(200).describe("Section identifier, e.g. annual-leave or 5.3"),
      },
    },
    async ({ doc_id, section_id }) => {
      const outcome = service.getDocumentSection(caller, doc_id, section_id);
      return outcome.status === "ok" ? json(outcome.section) : text(NOT_FOUND_MESSAGE);
    },
  );

  server.registerTool(
    "list_sources",
    {
      title: "List available documents",
      description:
        "List every document available to you with its version, date and sections. Only the latest version of each document is listed.",
      inputSchema: {},
    },
    async () => json({ sources: service.listSources(caller) }),
  );

  return server;
}
