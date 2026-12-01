import { hostHeaderValidation, requireBearerAuth } from "@modelcontextprotocol/express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import express, { Router } from "express";
import { type AgentTokenVerifier, agentFromAuth } from "../auth/agentTokens.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { Logger } from "../logger.js";
import type { MemoryBackends } from "../services/memory.js";
import { createMcpServer } from "./server.js";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/**
 * POST /mcp: Streamable HTTP, stateless (plan 8.1). Each request gets a
 * fresh McpServer bound to the caller's token, so no session state lives in
 * the process and it can scale horizontally.
 */
export function mcpRouter(deps: { config: Config; db: Db; logger: Logger; verifier: AgentTokenVerifier; memory: MemoryBackends }): Router {
  const { config, db, logger, verifier, memory } = deps;
  const hostname = new URL(config.HUB_BASE_URL).hostname;
  const allowedHosts = LOOPBACK.includes(hostname) ? LOOPBACK : [hostname];

  const router = Router();
  router.all(
    "/mcp",
    // DNS rebinding protection: only our own hostname.
    hostHeaderValidation(allowedHosts),
    express.json({ limit: "256kb" }),
    requireBearerAuth({ verifier, requiredScopes: ["mcp"] }),
    async (req, res) => {
      const agent = agentFromAuth(req.auth);
      const server = createMcpServer({ db, logger, memory }, agent);
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    },
  );
  return router;
}
