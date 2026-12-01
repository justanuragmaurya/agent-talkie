import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client.js";
import { createTestApp } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, type FakeGoogle } from "./helpers/google.js";

describe("GET /healthz", () => {
  let t: TestDb;
  let google: FakeGoogle;
  beforeAll(async () => {
    t = await createTestDb();
    google = await createFakeGoogle();
  });
  afterAll(() => t?.drop());

  it("reports ok when the database is reachable", async () => {
    const res = await request(createTestApp(t.db, google)).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", version: "dev", checks: { database: "ok" } });
  });

  it("reports degraded with 503 when the database is down", async () => {
    const db = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    const res = await request(createTestApp(db, google)).get("/healthz");
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe("error");
    await db.$disconnect();
  });
});
