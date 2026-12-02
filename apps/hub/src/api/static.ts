import { existsSync } from "node:fs";
import path from "node:path";
import express, { type Express } from "express";
import type { Logger } from "../logger.js";

/** Paths owned by the server; never answered with the SPA's index.html. */
const SERVER_PREFIXES = ["/api", "/auth", "/mcp", "/healthz", "/agent-kit"];

/**
 * Serve the built UI from `dir`, with index.html as the fallback for client
 * routes. Does nothing if the directory has not been built (e.g. in dev,
 * where Vite serves the UI).
 */
export function mountStaticUi(app: Express, dir: string, logger: Logger): void {
  const index = path.join(dir, "index.html");
  if (!existsSync(index)) {
    logger.info({ dir }, "web UI not built; not serving static files");
    return;
  }
  app.use(express.static(dir, { index: false, maxAge: "1h" }));
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (SERVER_PREFIXES.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return next();
    res.set("Cache-Control", "no-cache").sendFile(index);
  });
}
