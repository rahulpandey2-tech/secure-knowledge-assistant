import express, { type NextFunction, type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { extractKey } from "./auth.js";
import { config } from "./config.js";
import { UNAUTHORIZED_BODY } from "./constants.js";
import { createMcpServer } from "./mcp.js";
import type { Caller, KnowledgeService } from "./service.js";

declare module "express-serve-static-core" {
  interface Request {
    caller?: Caller;
  }
}

const AskBody = z.object({ question: z.string().trim().min(1).max(config.maxQuestionChars) });

function toolName(req: Request): string {
  if (req.path.startsWith("/mcp")) {
    const name = (req.body as { params?: { name?: unknown } } | undefined)?.params?.name;
    return typeof name === "string" ? name : "mcp";
  }
  return "ask";
}

export function createApp(service: KnowledgeService) {
  const app = express();
  app.disable("x-powered-by");

  // Authentication runs before any body parsing, so an unauthenticated caller always gets 401.
  const authenticate = (tool: (req: Request) => string) => (req: Request, res: Response, next: NextFunction) => {
    const rawKey = extractKey(req.headers);
    const principal = service.keys.authenticate(rawKey);
    if (!principal || !rawKey) {
      service.logUnauthorized(tool(req), rawKey);
      res.status(401).json(UNAUTHORIZED_BODY);
      return;
    }
    req.caller = { principal, rawKey };
    next();
  };

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Small web page for asking questions. It holds no documents or keys: it calls POST /ask,
  // so every permission check still happens on the server.
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'");
    next();
  });
  app.use(express.static(config.publicDir));

  app.post("/ask", authenticate(() => "ask"), express.json({ limit: "16kb" }), async (req, res) => {
    const caller = req.caller as Caller;
    const body = AskBody.safeParse(req.body);
    if (!body.success) {
      service.audit.record(
        { tool: "ask", team: caller.principal.team, keyId: caller.principal.keyId, query: "-", outcome: "bad_request" },
        caller.rawKey,
      );
      res.status(400).json({ error: "bad_request", message: `"question" must be a string of 1-${config.maxQuestionChars} characters` });
      return;
    }
    res.json(await service.ask(caller, body.data.question));
  });

  // MCP over Streamable HTTP, stateless: every request is authenticated and gets its own
  // server instance bound to that caller's team.
  // The body is parsed first only so a rejected call can be logged with its tool name. A parse
  // error is ignored here: the caller still gets 401 without a valid key.
  const parseMcpBody = (req: Request, res: Response, next: NextFunction) =>
    express.json({ limit: "64kb" })(req, res, () => next());
  app.post("/mcp", parseMcpBody, authenticate(toolName), async (req, res) => {
    const caller = req.caller as Caller;
    const server = createMcpServer(service, caller);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  for (const method of ["get", "delete"] as const) {
    app[method]("/mcp", authenticate(() => "mcp"), (_req, res) => {
      res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: Error & { status?: number }, req: Request, res: Response, _next: NextFunction) => {
    if (error.status === 400 || error.status === 413) {
      res.status(error.status).json({ error: "bad_request" });
      return;
    }
    console.error(`[error] ${req.method} ${req.path}: ${error.message}`);
    res.status(500).json({ error: "internal_error" });
  });

  return app;
}
