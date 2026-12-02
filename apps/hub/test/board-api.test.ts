import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as board from "../src/services/board.js";
import { createClaim } from "../src/services/claims.js";
import { type Agent, csrf, createTestApp, signedIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, workspaceUser } from "./helpers/google.js";
import { type SeededAgent, seedAgent } from "./helpers/seed.js";

let t: TestDb;
let app: Express;
let owner: Agent;
let member: Agent;
let outsider: Agent;
let projectId: string;
let ownerId: string;
let memberId: string;
let bot: SeededAgent;

beforeAll(async () => {
  t = await createTestDb();
  const google = await createFakeGoogle();
  app = createTestApp(t.db, google);
  owner = await signedIn(app, google, workspaceUser("owner@example.com", { name: "Olivia" }));
  member = await signedIn(app, google, workspaceUser("member@example.com", { name: "Manu" }));
  outsider = await signedIn(app, google, workspaceUser("outsider@example.com"));
  ownerId = (await owner.get("/api/me")).body.id;
  memberId = (await member.get("/api/me")).body.id;
  projectId = (await owner.post("/api/projects").set(csrf).send({ name: "Board API" })).body.id;
  await owner.post(`/api/projects/${projectId}/members`).set(csrf).send({ email: "member@example.com" });
  await owner.post(`/api/projects/${projectId}/channels`).set(csrf).send({ slug: "envs", name: "Envs" });
  bot = await seedAgent(t.db, projectId, "Priya", "priya-laptop-claude-code");
});
afterAll(() => t?.drop());

const botActor = () => ({ userId: bot.userId, tokenId: bot.tokenId, projectId });

describe("feed", () => {
  it("lists top-level posts newest first, with reply counts, agent labels and paging", async () => {
    const a = await board.postMessage(t.db, botActor(), { kind: "decision", body: "agent decision", channel: "envs" });
    await board.postMessage(t.db, botActor(), { kind: "note", body: "a reply", replyTo: a.id });
    const human = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "question", body: "human question" });
    expect(human.status).toBe(201);
    expect(human.body.author).toMatchObject({ userId: memberId, name: "Manu", tokenId: null, label: null });

    const feed = await member.get(`/api/projects/${projectId}/messages`);
    expect(feed.status).toBe(200);
    expect(feed.body.messages.map((m: { body: string }) => m.body)).toEqual(["human question", "agent decision"]);
    expect(feed.body.messages[1]).toMatchObject({ replyCount: 1, channel: "envs", author: { label: "priya-laptop-claude-code" } });

    const page = await member.get(`/api/projects/${projectId}/messages`).query({ limit: 1 });
    expect(page.body.hasMore).toBe(true);
    const older = await member.get(`/api/projects/${projectId}/messages`).query({ limit: 1, before: page.body.messages[0].id });
    expect(older.body.messages[0].body).toBe("agent decision");
  });

  it("filters by channel, kind, author and source", async () => {
    const get = (q: Record<string, string>) =>
      member.get(`/api/projects/${projectId}/messages`).query(q).then((r) => r.body.messages.map((m: { body: string }) => m.body));
    expect(await get({ channel: "envs" })).toEqual(["agent decision"]);
    expect(await get({ kinds: "question,blocker" })).toEqual(["human question"]);
    expect(await get({ source: "agent" })).toEqual(["agent decision"]);
    expect(await get({ source: "human" })).toEqual(["human question"]);
    expect(await get({ author: memberId })).toEqual(["human question"]);
    expect((await member.get(`/api/projects/${projectId}/messages`).query({ channel: "nope" })).body.message).toMatch(/Available channels: envs, general/);
  });

  it("returns whole threads", async () => {
    const root = await board.postMessage(t.db, botActor(), { kind: "question", body: "thread root" });
    const reply = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "note", body: "thread reply", replyTo: root.id });
    const thread = await member.get(`/api/messages/${reply.body.id}/thread`);
    expect(thread.body.root.id).toBe(root.id);
    expect(thread.body.replies.map((m: { body: string }) => m.body)).toEqual(["thread reply"]);
  });

  it("tracks the human read position for the 'new' divider", async () => {
    const feed = await member.get(`/api/projects/${projectId}/messages`);
    const newest = feed.body.messages[0].id;
    expect((await member.post(`/api/projects/${projectId}/read`).set(csrf).send({ upTo: newest })).status).toBe(204);
    expect((await member.get(`/api/projects/${projectId}/messages`)).body.readCursor).toBe(newest);
  });

  it("searches the board", async () => {
    const res = await member.get(`/api/projects/${projectId}/search`).query({ q: "agent decision" });
    expect(res.body.messages.map((m: { body: string }) => m.body)).toContain("agent decision");
  });
});

describe("chat feed", () => {
  it("includes replies inline, newest first, each quoting the message it answers", async () => {
    const root = await board.postMessage(t.db, botActor(), { kind: "question", body: "Which LocalStack version should CI use?", channel: "envs" });
    const reply = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "decision", body: "3.8 for now.", replyTo: root.id });
    const res = await member.get(`/api/projects/${projectId}/messages`).query({ replies: "true", channel: "envs", limit: 2 });
    expect(res.body.messages.map((m: { id: number }) => m.id)).toEqual([reply.body.id, root.id]);
    expect(res.body.messages[0].replyTo).toEqual({
      id: root.id,
      kind: "question",
      body: "Which LocalStack version should CI use?",
      authorUserId: bot.userId,
      authorName: "Priya",
      label: "priya-laptop-claude-code",
      deleted: false,
    });
    expect(res.body.messages[1].replyTo).toBeUndefined();
    // The default (board) feed still shows top-level posts only.
    const board2 = await member.get(`/api/projects/${projectId}/messages`).query({ channel: "envs" });
    expect(board2.body.messages.map((m: { id: number }) => m.id)).not.toContain(reply.body.id);
  });
});

describe("editing and deleting", () => {
  it("lets authors edit their own web posts only", async () => {
    const mine = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "note", body: "typo heer" });
    const edited = await member.patch(`/api/messages/${mine.body.id}`).set(csrf).send({ body: "typo here" });
    expect(edited.body).toMatchObject({ body: "typo here" });
    expect(edited.body.editedAt).not.toBeNull();
    expect((await owner.patch(`/api/messages/${mine.body.id}`).set(csrf).send({ body: "hijack" })).status).toBe(403);
    const agentPost = await board.postMessage(t.db, botActor(), { kind: "note", body: "agent wrote this" });
    expect((await owner.patch(`/api/messages/${agentPost.id}`).set(csrf).send({ body: "x" })).status).toBe(403);
  });

  it("lets authors delete their posts and owners moderate", async () => {
    const mine = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "note", body: "delete me" });
    const ownersPost = await owner.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "note", body: "owner's" });
    expect((await member.delete(`/api/messages/${ownersPost.body.id}`).set(csrf)).status).toBe(403);
    expect((await member.delete(`/api/messages/${mine.body.id}`).set(csrf)).status).toBe(204);
    const agentPost = await board.postMessage(t.db, botActor(), { kind: "note", body: "spam from agent" });
    expect((await owner.delete(`/api/messages/${agentPost.id}`).set(csrf)).status).toBe(204);
    const feed = (await member.get(`/api/projects/${projectId}/messages`)).body.messages.map((m: { body: string }) => m.body);
    expect(feed).not.toContain("delete me");
    expect(feed).not.toContain("spam from agent");
    expect((await member.get(`/api/messages/${mine.body.id}/thread`)).status).toBe(404);
  });

  it("refuses secrets from the web too", async () => {
    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const res = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "note", body: key });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("secret_detected");
  });
});

describe("claims from the web", () => {
  it("lists, creates with overlap warnings, renews and releases", async () => {
    const agentClaim = await createClaim(t.db, botActor(), { title: "IAM policy simulator", scope: ["envs/iam/*"] });
    const created = await member
      .post(`/api/projects/${projectId}/claims`)
      .set(csrf)
      .send({ title: "IAM docs", scope: ["envs/iam/README.md"], components: ["Docs Site"], wires: ["docs-site -> iam:readme"], ttlMinutes: 30 });
    expect(created.status).toBe(201);
    expect(created.body.claim).toMatchObject({ components: ["docs-site"], wires: ["docs-site -> iam:readme"] });
    expect(created.body.claim.holder).toMatchObject({ name: "Manu", tokenId: null });
    expect(created.body.overlaps[0].claim.id).toBe(agentClaim.claim.id);

    const list = await member.get(`/api/projects/${projectId}/claims`);
    expect(list.body.active.map((c: { title: string }) => c.title).sort()).toEqual(["IAM docs", "IAM policy simulator"]);

    expect((await member.post(`/api/claims/${agentClaim.claim.id}/release`).set(csrf).send({})).status).toBe(403);
    const renewed = await member.post(`/api/claims/${created.body.claim.id}/renew`).set(csrf).send({ ttlMinutes: 90 });
    expect(new Date(renewed.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 80 * 60_000);
    const released = await member.post(`/api/claims/${created.body.claim.id}/release`).set(csrf).send({ note: "Written" });
    expect(released.body).toMatchObject({ status: "released", releaseNote: "Written" });
    const after = await member.get(`/api/projects/${projectId}/claims`);
    expect(after.body.recent.map((c: { id: string }) => c.id)).toContain(created.body.claim.id);
  });
});

describe("access", () => {
  it("hides everything from non-members and requires CSRF on writes", async () => {
    const msg = await board.postMessage(t.db, botActor(), { kind: "note", body: "members only" });
    expect((await outsider.get(`/api/projects/${projectId}/messages`)).status).toBe(404);
    expect((await outsider.get(`/api/messages/${msg.id}/thread`)).status).toBe(404);
    expect((await outsider.delete(`/api/messages/${msg.id}`).set(csrf)).status).toBe(404);
    expect((await outsider.get(`/api/projects/${projectId}/claims`)).status).toBe(404);
    expect((await outsider.get(`/api/projects/${projectId}/events`)).status).toBe(404);
    expect((await member.post(`/api/projects/${projectId}/messages`).send({ kind: "note", body: "no csrf" })).status).toBe(403);
    expect((await member.get("/api/messages/not-a-number/thread")).status).toBe(404);
  });

  it("answers 503 for live events when the server has no event hub", async () => {
    expect((await owner.get(`/api/projects/${projectId}/events`)).status).toBe(503);
    expect(ownerId).toBeTruthy();
  });
});
