import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createLogger } from "../src/logger.js";
import { createChromaIndex } from "../src/vectors/chroma.js";
import type { VectorIndex } from "../src/vectors/vectorIndex.js";
import { MemoryIndexer } from "../src/vectors/indexer.js";
import { type Agent, csrf, createTestApp, signedIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { DIM, createFakeEmbedder } from "./helpers/embedder.js";
import { createFakeGoogle, workspaceUser } from "./helpers/google.js";

let t: TestDb;
let app: Express;
let index: VectorIndex;
let indexer: MemoryIndexer;
let member: Agent;
let outsider: Agent;
let projectId: string;
let memberId: string;

beforeAll(async () => {
  t = await createTestDb();
  index = createChromaIndex(inject("chromaUrl"));
  const embedder = createFakeEmbedder();
  indexer = new MemoryIndexer(t.db, embedder, index, createLogger("silent"));
  const google = await createFakeGoogle();
  app = createTestApp(t.db, google, {}, { memory: { embedder, index } });
  member = await signedIn(app, google, workspaceUser("member@example.com", { name: "Manu" }));
  outsider = await signedIn(app, google, workspaceUser("outsider@example.com"));
  memberId = (await member.get("/api/me")).body.id;
  projectId = (await member.post("/api/projects").set(csrf).send({ name: "Memory API" })).body.id;
});
afterAll(async () => {
  await index?.dropProject(projectId);
  await t?.drop();
});

const create = (body: object) => member.post(`/api/projects/${projectId}/memory`).set(csrf).send(body);

describe("memory REST API", () => {
  it("creates, lists with tag counts, and searches", async () => {
    const res = await create({ kind: "gotcha", title: "moto S3 ignores bucket region", body: "Set it explicitly.", tags: ["s3"] });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe("created");
    expect(res.body.entry.author).toMatchObject({ userId: memberId, tokenId: null });
    await create({ kind: "decision", title: "Reward is clipped to [-1, 1]", body: "Before shaping.", tags: ["rewards"] });
    await indexer.drain();

    const list = await member.get(`/api/projects/${projectId}/memory`);
    expect(list.body.total).toBe(2);
    expect(list.body.tags).toEqual(expect.arrayContaining([{ tag: "s3", count: 1 }, { tag: "rewards", count: 1 }]));

    const found = await member.get(`/api/projects/${projectId}/memory`).query({ q: "storage wrong location" });
    expect(found.body.entries[0].title).toBe("moto S3 ignores bucket region");
    expect(found.body.hits[0].matchedBy).toEqual(["meaning"]);
    expect(found.body.degraded).toBeNull();

    expect((await member.get(`/api/projects/${projectId}/memory`).query({ kinds: "decision" })).body.entries.map((e: { kind: string }) => e.kind)).toEqual(["decision"]);
    expect((await member.get(`/api/projects/${projectId}/memory`).query({ tags: "s3" })).body.total).toBe(1);
  });

  it("answers a duplicate with the match instead of saving", async () => {
    const dup = await create({ kind: "gotcha", title: "Moto S3 ignores the bucket region", body: "x" });
    expect(dup.status).toBe(200);
    expect(dup.body.outcome).toBe("duplicate");
    expect(dup.body.matches[0].title).toBe("moto S3 ignores bucket region");
  });

  it("edits with history, and pins, verifies, archives", async () => {
    const id = (await member.get(`/api/projects/${projectId}/memory`).query({ q: "moto" })).body.entries[0].id;
    const edited = await member.patch(`/api/memory/${id}`).set(csrf).send({ kind: "gotcha", title: "moto S3 ignores bucket region", body: "Set it explicitly; defaults to us-east-1.", tags: ["s3"] });
    expect(edited.body.outcome).toBe("updated");
    const revs = await member.get(`/api/memory/${id}/revisions`);
    expect(revs.body).toHaveLength(1);
    expect(revs.body[0]).toMatchObject({ body: "Set it explicitly.", editedBy: { name: "Manu" } });

    expect((await member.post(`/api/memory/${id}/pin`).set(csrf).send({})).body.pinned).toBe(true);
    expect((await member.post(`/api/memory/${id}/verify`).set(csrf).send({})).body.verifiedBy).toMatchObject({ name: "Manu" });
    expect((await member.post(`/api/memory/${id}/verify`).set(csrf).send({ on: false })).body.verifiedBy).toBeNull();
    const archived = await member.post(`/api/memory/${id}/archive`).set(csrf).send({});
    expect(archived.body).toMatchObject({ status: "archived", pinned: false });
    expect((await member.get(`/api/projects/${projectId}/memory`).query({ status: "archived" })).body.entries.map((e: { id: string }) => e.id)).toEqual([id]);
    expect((await member.post(`/api/memory/${id}/archive`).set(csrf).send({ on: false })).body.status).toBe("active");
  });

  it("promotes a board message to memory, linking back to it", async () => {
    const msg = await member.post(`/api/projects/${projectId}/messages`).set(csrf).send({ kind: "decision", body: "We pin LocalStack to 3.8 until the OOM fix lands.", tags: ["ci"] });
    const res = await member.post(`/api/messages/${msg.body.id}/promote`).set(csrf).send({ kind: "decision", title: "Pin LocalStack to 3.8" });
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ sourceMessageId: msg.body.id, body: "We pin LocalStack to 3.8 until the OOM fix lands.", tags: ["ci"] });
  });

  it("serves the embedding map and query overlay", async () => {
    await indexer.drain();
    const map = await member.get(`/api/projects/${projectId}/memory/map`);
    expect(map.status).toBe(200);
    expect(map.body.model).toBe("fake-concepts-512");
    expect(map.body.points.length).toBe(3);
    expect(map.body.points[0].embedding).toHaveLength(DIM);
    expect(map.body.pending).toEqual([]);

    await create({ kind: "fact", title: "Brand new and not indexed yet", body: "Pending." });
    expect((await member.get(`/api/projects/${projectId}/memory/map`)).body.pending.map((p: { title: string }) => p.title)).toEqual(["Brand new and not indexed yet"]);

    const q = await member.post(`/api/projects/${projectId}/memory/map/query`).set(csrf).send({ q: "bucket location" });
    expect(q.body.embedding).toHaveLength(DIM);
    expect(q.body.results.length).toBeGreaterThan(0);
  });

  it("answers 503 for the map without a vector index, and hides memory from outsiders", async () => {
    const google = await createFakeGoogle();
    const bare = createTestApp(t.db, google);
    const agent = await signedIn(bare, google, workspaceUser("member@example.com", { name: "Manu" }));
    expect((await agent.get(`/api/projects/${projectId}/memory/map`)).status).toBe(503);
    const keywordOnly = await agent.get(`/api/projects/${projectId}/memory`).query({ q: "moto" });
    expect(keywordOnly.body.degraded).toMatch(/keyword matches only/);

    const id = (await member.get(`/api/projects/${projectId}/memory`)).body.entries[0].id;
    expect((await outsider.get(`/api/projects/${projectId}/memory`)).status).toBe(404);
    expect((await outsider.get(`/api/memory/${id}`)).status).toBe(404);
    expect((await outsider.post(`/api/memory/${id}/pin`).set(csrf).send({})).status).toBe(404);
    expect((await outsider.get(`/api/projects/${projectId}/memory/map`)).status).toBe(404);
  });
});
