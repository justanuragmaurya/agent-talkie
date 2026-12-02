import path from "node:path";
import express, { type Express } from "express";
import { agentKitRouter } from "./api/agentKit.js";
import { healthRouter } from "./api/health.js";
import { errorHandler } from "./api/errors.js";
import { apiRouter } from "./api/router.js";
import { mountStaticUi } from "./api/static.js";
import { AgentTokenVerifier } from "./auth/agentTokens.js";
import type { GoogleAuth } from "./auth/google.js";
import { loadSession } from "./auth/middleware.js";
import { authRouter } from "./auth/routes.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import type { EventHub } from "./events/listener.js";
import type { Logger } from "./logger.js";
import { mcpRouter } from "./mcp/route.js";
import type { MemoryBackends } from "./services/memory.js";

export interface AppDeps {
  config: Config;
  db: Db;
  logger: Logger;
  google: GoogleAuth;
  /** Defaults to a verifier with the 30-second cache from plan 7.3. */
  tokenVerifier?: AgentTokenVerifier;
  /** LISTEN/NOTIFY fan-out for live updates; without it /events answers 503. */
  events?: EventHub;
  /** Embeddings and vector index; without them memory search is keyword-only. */
  memory?: MemoryBackends;
}

export function createApp({ config, db, logger, google, tokenVerifier, events, memory = {} }: AppDeps): Express {
  const app = express();
  const secureCookies = config.HUB_BASE_URL.startsWith("https:");
  app.disable("x-powered-by");
  // Caddy sits in front of the hub on the private Compose network.
  app.set("trust proxy", "loopback, uniquelocal");

  app.use((req, res, next) => {
    const start = performance.now();
    res.on("finish", () => {
      logger.debug(
        { method: req.method, path: req.originalUrl.split("?")[0], status: res.statusCode, ms: Math.round(performance.now() - start) },
        "request",
      );
    });
    next();
  });

  app.use(healthRouter({ db, version: config.HUB_VERSION }));
  app.use(agentKitRouter());
  app.use(
    authRouter({
      config,
      db,
      google,
      logger,
      sessionSecret: config.SESSION_SECRET,
      allowedDomains: config.ALLOWED_GOOGLE_DOMAINS,
    }),
  );
  app.use("/api", loadSession(db, secureCookies), apiRouter({ config, db, events: events ?? null, memory }));
  app.use(mcpRouter({ config, db, logger, memory, verifier: tokenVerifier ?? new AgentTokenVerifier(db, { logger }) }));

  const webDist = config.WEB_DIST_DIR ?? path.resolve(import.meta.dirname, "../../web/dist");
  mountStaticUi(app, webDist, logger);

  app.use(errorHandler(logger));
  return app;
}
