import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { createLogger } from "../src/logger.js";
import { startTestDatabase, type TestDatabase } from "./helpers/postgres.js";

const logger = createLogger("silent");

function testConfig(databaseUrl: string) {
  return loadConfig({ HUB_BASE_URL: "http://localhost:3000", DATABASE_URL: databaseUrl, WEB_DIST_DIR: "/nonexistent" });
}

describe("GET /healthz", () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await startTestDatabase();
  });
  afterAll(async () => {
    await tdb?.stop();
  });

  it("reports ok when the database is reachable", async () => {
    const res = await request(createApp({ config: testConfig(tdb.url), db: tdb.db, logger })).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", version: "dev", checks: { database: "ok" } });
  });

  it("reports degraded with 503 when the database is down", async () => {
    const url = "postgres://nobody:nothing@127.0.0.1:1/none";
    const db = createDb(url);
    const res = await request(createApp({ config: testConfig(url), db, logger })).get("/healthz");
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe("error");
    await db.$disconnect();
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await request(createApp({ config: testConfig(tdb.url), db: tdb.db, logger })).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not_found" });
  });
});
