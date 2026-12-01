import path from "node:path";
import express, { type ErrorRequestHandler, type Express } from "express";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import type { Logger } from "./logger.js";
import { healthRouter } from "./api/health.js";
import { mountStaticUi } from "./api/static.js";

export interface AppDeps {
  config: Config;
  db: Db;
  logger: Logger;
}

export function createApp({ config, db, logger }: AppDeps): Express {
  const app = express();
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

  // REST API (milestone 1+) mounts here.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  const webDist = config.WEB_DIST_DIR ?? path.resolve(import.meta.dirname, "../../web/dist");
  mountStaticUi(app, webDist, logger);

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    logger.error({ err, method: req.method, path: req.originalUrl.split("?")[0] }, "unhandled error");
    if (res.headersSent) return;
    res.status(500).json({ error: "internal_error" });
  };
  app.use(onError);

  return app;
}
