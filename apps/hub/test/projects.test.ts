import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { slugify } from "../src/services/projects.js";
import { type Agent, csrf, createTestApp, signedIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, workspaceUser } from "./helpers/google.js";

let t: TestDb;
let app: Express;
let admin: Agent;
let owner: Agent;
let member: Agent;
let outsider: Agent;
let memberId: string;

beforeAll(async () => {
  t = await createTestDb();
  const google = await createFakeGoogle();
  app = createTestApp(t.db, google, { BOOTSTRAP_ADMIN_EMAIL: "admin@example.com" });
  admin = await signedIn(app, google, workspaceUser("admin@example.com"));
  owner = await signedIn(app, google, workspaceUser("owner@example.com", { name: "Olivia" }));
  member = await signedIn(app, google, workspaceUser("member@example.com", { name: "Manu" }));
  outsider = await signedIn(app, google, workspaceUser("outsider@example.com"));
  memberId = (await member.get("/api/me")).body.id;
});
afterAll(() => t?.drop());

async function newProject(name: string, extra: object = {}) {
  const res = await owner.post("/api/projects").set(csrf).send({ name, ...extra });
  expect(res.status).toBe(201);
  return res.body as { id: string; slug: string };
}

describe("projects", () => {
  it("creates a project with the creator as owner and a general channel", async () => {
    const res = await owner.post("/api/projects").set(csrf).send({ name: "AWS RL env", description: "Envs" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ slug: "aws-rl-env", name: "AWS RL env", myRole: "owner", canManage: true, memberCount: 1 });
    const channels = await t.db.channel.findMany({ where: { projectId: res.body.id } });
    expect(channels.map((c) => c.slug)).toEqual(["general"]);
  });

  it("refuses a duplicate slug", async () => {
    await newProject("Dup");
    const res = await owner.post("/api/projects").set(csrf).send({ name: "Another", slug: "dup" });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/"dup" is taken/);
  });

  it("validates input", async () => {
    const res = await owner.post("/api/projects").set(csrf).send({ name: "", slug: "Bad Slug" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_request");
  });

  it("requires the CSRF header and our Origin on writes", async () => {
    expect((await owner.post("/api/projects").send({ name: "x" })).status).toBe(403);
    expect((await owner.post("/api/projects").set({ ...csrf, Origin: "https://evil.com" }).send({ name: "x" })).status).toBe(403);
  });

  it("lists only your projects; admins see all", async () => {
    const p = await newProject("Visible");
    const mine = (await owner.get("/api/projects")).body as { id: string }[];
    expect(mine.map((x) => x.id)).toContain(p.id);
    expect((await outsider.get("/api/projects")).body).toEqual([]);
    const all = (await admin.get("/api/projects")).body as { id: string; myRole: string | null; canManage: boolean }[];
    expect(all.find((x) => x.id === p.id)).toMatchObject({ myRole: null, canManage: true });
  });

  it("hides projects from non-members as not found", async () => {
    const p = await newProject("Secret");
    expect((await outsider.get(`/api/projects/${p.id}`)).status).toBe(404);
    expect((await outsider.get(`/api/projects/${p.id}/members`)).status).toBe(404);
    expect((await outsider.get(`/api/projects/${p.id}/tokens`)).status).toBe(404);
    expect((await outsider.post(`/api/projects/${p.id}/tokens`).set(csrf).send({ label: "x" })).status).toBe(404);
    expect((await outsider.get("/api/projects/not-a-uuid")).status).toBe(404);
  });

  it("lets owners and admins edit and archive; members cannot", async () => {
    const p = await newProject("Editable");
    await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com" });

    expect((await member.patch(`/api/projects/${p.id}`).set(csrf).send({ name: "Nope" })).status).toBe(403);
    expect((await member.post(`/api/projects/${p.id}/archive`).set(csrf)).status).toBe(403);

    const edited = await owner.patch(`/api/projects/${p.id}`).set(csrf).send({ description: "Updated" });
    expect(edited.body.description).toBe("Updated");
    expect((await admin.patch(`/api/projects/${p.id}`).set(csrf).send({ name: "By admin" })).body.name).toBe("By admin");

    const archived = await owner.post(`/api/projects/${p.id}/archive`).set(csrf);
    expect(archived.body.archivedAt).not.toBeNull();
    expect((await owner.patch(`/api/projects/${p.id}`).set(csrf).send({ name: "Late" })).status).toBe(403);
    expect((await member.post(`/api/projects/${p.id}/tokens`).set(csrf).send({ label: "late" })).status).toBe(403);
  });

  it("makes slugs from names", () => {
    expect(slugify("  Café Ops: Q4!! ")).toBe("cafe-ops-q4");
    expect(slugify("!!!")).toBe("project");
  });
});

describe("members", () => {
  it("adds, lists and removes members", async () => {
    const p = await newProject("Team");
    const added = await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "MEMBER@example.com" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ userId: memberId, role: "member", name: "Manu" });

    const list = (await member.get(`/api/projects/${p.id}/members`)).body as { email: string; role: string }[];
    expect(list.map((m) => [m.email, m.role])).toEqual([
      ["owner@example.com", "owner"],
      ["member@example.com", "member"],
    ]);

    expect((await owner.delete(`/api/projects/${p.id}/members/${memberId}`).set(csrf)).status).toBe(204);
    expect((await member.get(`/api/projects/${p.id}`)).status).toBe(404);
  });

  it("refuses unknown emails with a next step", async () => {
    const p = await newProject("Unknowns");
    const res = await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "new@example.com" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Ask them to sign in once/);
  });

  it("only owners and admins manage members, but anyone can leave", async () => {
    const p = await newProject("Managed");
    await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com" });
    const ownerId = (await owner.get("/api/me")).body.id;
    expect((await member.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "outsider@example.com" })).status).toBe(403);
    expect((await member.delete(`/api/projects/${p.id}/members/${ownerId}`).set(csrf)).status).toBe(403);
    expect((await member.delete(`/api/projects/${p.id}/members/${memberId}`).set(csrf)).status).toBe(204);
    expect((await admin.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com" })).status).toBe(201);
  });

  it("keeps at least one owner", async () => {
    const p = await newProject("Owned");
    const ownerId = (await owner.get("/api/me")).body.id;
    expect((await owner.delete(`/api/projects/${p.id}/members/${ownerId}`).set(csrf)).status).toBe(409);
    expect((await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "owner@example.com", role: "member" })).status).toBe(409);

    await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com", role: "owner" });
    expect((await owner.delete(`/api/projects/${p.id}/members/${ownerId}`).set(csrf)).status).toBe(204);
  });

  it("revokes a removed member's tokens for the project", async () => {
    const p = await newProject("Revocation");
    await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com" });
    const tok = await member.post(`/api/projects/${p.id}/tokens`).set(csrf).send({ label: "manu-laptop" });
    await owner.delete(`/api/projects/${p.id}/members/${memberId}`).set(csrf);
    const row = await t.db.agentToken.findUniqueOrThrow({ where: { id: tok.body.id } });
    expect(row.revokedAt).not.toBeNull();
  });
});

describe("channels", () => {
  it("lists general by default and lets members add channels", async () => {
    const p = await newProject("Channels");
    await owner.post(`/api/projects/${p.id}/members`).set(csrf).send({ email: "member@example.com" });
    expect((await member.get(`/api/projects/${p.id}/channels`)).body.map((c: { slug: string }) => c.slug)).toEqual(["general"]);

    const created = await member.post(`/api/projects/${p.id}/channels`).set(csrf).send({ slug: "envs", name: "Envs" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug: "envs", name: "Envs", description: "" });
    expect((await member.post(`/api/projects/${p.id}/channels`).set(csrf).send({ slug: "envs", name: "Again" })).status).toBe(409);
    expect((await member.post(`/api/projects/${p.id}/channels`).set(csrf).send({ slug: "Bad Slug", name: "x" })).status).toBe(400);
    expect((await outsider.get(`/api/projects/${p.id}/channels`)).status).toBe(404);
  });
});

