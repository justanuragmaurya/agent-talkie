import { Router } from "express";
import type { HealthResponse } from "@repo/shared";
import type { Db } from "../db/client.js";
import { pingDatabase } from "../db/health.js";

export function healthRouter(deps: { db: Db; version: string }): Router {
  const router = Router();
  router.get("/healthz", async (_req, res) => {
    const dbOk = await pingDatabase(deps.db);
    const body: HealthResponse = {
      status: dbOk ? "ok" : "degraded",
      version: deps.version,
      checks: { database: dbOk ? "ok" : "error" },
    };
    res.status(dbOk ? 200 : 503).set("Cache-Control", "no-store").json(body);
  });
  return router;
}
