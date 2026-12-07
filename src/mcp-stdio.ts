import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcp.js";
import { KnowledgeService } from "./service.js";

// MCP over stdio for desktop clients (e.g. Claude Desktop). The team comes from the API key
// in KNOWLEDGE_API_KEY, exactly as it does for the HTTP transport. Nothing may be written to
// stdout except MCP messages, so all diagnostics go to stderr.
const rawKey = process.env.KNOWLEDGE_API_KEY;
const service = await KnowledgeService.create();
const principal = service.keys.authenticate(rawKey);
if (!principal || !rawKey) {
  service.logUnauthorized("mcp-stdio", rawKey);
  console.error("KNOWLEDGE_API_KEY is missing, invalid or revoked.");
  process.exit(1);
}

const server = createMcpServer(service, { principal, rawKey });
await server.connect(new StdioServerTransport());
console.error(`Secure Knowledge Assistant MCP server ready (team: ${principal.team})`);
