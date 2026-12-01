import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/auth/crypto.js";
import { generateAgentToken } from "../src/services/tokens.js";
import { type Agent, csrf, createTestApp, signedIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, workspaceUser } from "./helpers/google.js";

let t: TestDb;
let app: Express;
let admin: Agent;
let owner: Agent;
let member: Agent;
let projectId: string;

const DAY = 24 * 3600 * 1000;

beforeAll(async () => {
  t = await createTestDb();
  const google = await createFakeGoogle();
  app = createTestApp(t.db, google, { BOOTSTRAP_ADMIN_EMAIL: "admin@example.com", TOKEN_TTL_DAYS: "30" });
  admin = await signedIn(app, google, workspaceUser("admin@example.com"));
  owner = await signedIn(app, google, workspaceUser("owner@example.com", { name: "Olivia" }));
  member = await signedIn(app, google, workspaceUser("member@example.com", { name: "Manu" }));
  projectId = (await owner.post("/api/projects").set(csrf).send({ name: "Tokens" })).body.id;
  await owner.post(`/api/projects/${projectId}/members`).set(csrf).send({ email: "member@example.com" });
});
afterAll(() => t?.drop());

const create = (agent: Agent, label: string, ttlDays?: number) =>
  agent.post(`/api/projects/${projectId}/tokens`).set(csrf).send({ label, ...(ttlDays ? { ttlDays } : {}) });

describe("agent tokens", () => {
  it("has the documented format", () => {
    const { token, prefix } = generateAgentToken();
    expect(token).toMatch(/^hub_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(token.slice(4, 12)).toBe(prefix);
  });

  it("returns the token once and stores only its hash", async () => {
    const res = await create(member, "manu-laptop-claude-code");
    expect(res.status).toBe(201);
    const { token, id, prefix, expiresAt, status, userName } = res.body;
    expect(token.startsWith(`hub_${prefix}_`)).toBe(true);
    expect(status).toBe("active");
    expect(userName).toBe("Manu");
    // Default lifetime comes from TOKEN_TTL_DAYS.
    expect(Math.abs(new Date(expiresAt).getTime() - (Date.now() + 30 * DAY))).toBeLessThan(60_000);

    const row = await t.db.agentToken.findUniqueOrThrow({ where: { id } });
    expect(Buffer.from(row.tokenHash).equals(Buffer.from(sha256(token)))).toBe(true);
    expect(JSON.stringify(row)).not.toContain(token.slice(13));

    const list = (await member.get(`/api/projects/${projectId}/tokens`)).body as object[];
    expect(JSON.stringify(list)).not.toContain(token);
  });

  it("accepts a custom lifetime within bounds", async () => {
    const res = await create(member, "short", 7);
    expect(Math.abs(new Date(res.body.expiresAt).getTime() - (Date.now() + 7 * DAY))).toBeLessThan(60_000);
    expect((await create(member, "too-long", 366)).status).toBe(400);
    expect((await create(member, "")).status).toBe(400);
  });

  it("shows members their own tokens and owners everyone's", async () => {
    await create(owner, "olivia-desktop");
    const mine = (await member.get(`/api/projects/${projectId}/tokens`)).body as { userName: string }[];
    expect(new Set(mine.map((x) => x.userName))).toEqual(new Set(["Manu"]));
    const all = (await owner.get(`/api/projects/${projectId}/tokens`)).body as { userName: string }[];
    expect(new Set(all.map((x) => x.userName))).toEqual(new Set(["Manu", "Olivia"]));
  });

  it("lets you revoke your own token, and owners revoke anyone's", async () => {
    const mine = (await create(member, "revoke-me")).body;
    const ownersToken = (await create(owner, "owners")).body;

    expect((await member.post(`/api/tokens/${ownersToken.id}/revoke`).set(csrf)).status).toBe(404);

    const revoked = await member.post(`/api/tokens/${mine.id}/revoke`).set(csrf);
    expect(revoked.body.status).toBe("revoked");
    // Idempotent
    expect((await member.post(`/api/tokens/${mine.id}/revoke`).set(csrf)).body.status).toBe("revoked");

    const other = (await create(member, "owner-revokes")).body;
    expect((await owner.post(`/api/tokens/${other.id}/revoke`).set(csrf)).body.status).toBe("revoked");
    expect((await admin.post(`/api/tokens/${ownersToken.id}/revoke`).set(csrf)).body.status).toBe("revoked");
  });

  it("renews your own active or expired token", async () => {
    const tok = (await create(member, "renew-me", 1)).body;
    await t.db.agentToken.update({ where: { id: tok.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await member.get(`/api/projects/${projectId}/tokens`)).body.find((x: { id: string }) => x.id === tok.id).status).toBe(
      "expired",
    );

    const renewed = await member.post(`/api/tokens/${tok.id}/renew`).set(csrf).send({ ttlDays: 10 });
    expect(renewed.status).toBe(200);
    expect(renewed.body.status).toBe("active");
    expect(Math.abs(new Date(renewed.body.expiresAt).getTime() - (Date.now() + 10 * DAY))).toBeLessThan(60_000);

    expect((await owner.post(`/api/tokens/${tok.id}/renew`).set(csrf)).status).toBe(403);
    await member.post(`/api/tokens/${tok.id}/revoke`).set(csrf);
    expect((await member.post(`/api/tokens/${tok.id}/renew`).set(csrf)).status).toBe(403);
  });

  it("requires admins to join before creating tokens", async () => {
    const res = await create(admin, "admin-agent");
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/Join the project/);
  });

  it("audits create, revoke and renew without storing the token", async () => {
    const rows = await t.db.auditLog.findMany({ where: { projectId, action: { startsWith: "token." } } });
    expect(new Set(rows.map((r) => r.action))).toEqual(new Set(["token.create", "token.revoke", "token.renew"]));
    expect(JSON.stringify(rows.map((r) => r.detail))).not.toMatch(/hub_[a-z0-9]{8}_/);
  });
});
