import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "../../src/logger.js";
import type { BoardActor } from "../../src/services/board.js";
import * as memory from "../../src/services/memory.js";
import { MemoryIndexer, requeueOtherModels } from "../../src/vectors/indexer.js";
import { rebuildIndex } from "../../src/vectors/rebuild.js";
import { type VectorIndex, VectorIndexUnavailable } from "../../src/vectors/vectorIndex.js";
import { createTestDb, type TestDb } from "./db.js";
import { createFakeEmbedder, fakeVector } from "./embedder.js";
import { type SeededAgent, seedAgent, seedProject } from "./seed.js";

export interface VectorStoreUnderTest {
  name: string;
  /** Embedding width the store accepts (pgvector's column is fixed at 384). */
  dim: number;
  /** A fresh index handle; called more than once to simulate a second process. */
  createIndex(t: TestDb): VectorIndex;
}

/**
 * The memory behaviour every vector store must give: hybrid search, the
 * indexer keeping the index in step with Postgres, rebuilds, the keyword
 * fallback, and project isolation. memory.test.ts runs it against Chroma and
 * memory-pgvector.test.ts against pgvector.
 */
export function memoryBehaviourSuite(store: VectorStoreUnderTest): void {
  let t: TestDb;
  let index: VectorIndex;
  let indexer: MemoryIndexer;
  let backends: memory.MemoryBackends;
  let projectId: string;
  let priya: SeededAgent;
  let arjun: SeededAgent;
  const projects: string[] = [];
  const logger = createLogger("silent");
  const actor = (a: SeededAgent, pid = projectId): BoardActor => ({ userId: a.userId, tokenId: a.tokenId, projectId: pid });
  const human = (a: SeededAgent, pid = projectId): BoardActor => ({ userId: a.userId, tokenId: null, projectId: pid });

  async function write(a: SeededAgent, input: memory.WriteInput, pid = projectId) {
    const r = await memory.writeMemory(t.db, actor(a, pid), input, backends);
    if (r.outcome === "duplicate") throw new Error(`unexpected duplicate: ${r.matches.map((m) => m.title)}`);
    return r.entry;
  }

  async function search(query: string, opts: Partial<memory.SearchInput> = {}, pid = projectId, b = backends) {
    return memory.searchMemory(t.db, pid, { query, limit: 10, ...opts }, b);
  }

  /** Ids in the project's part of the index. */
  async function indexedIds(pid = projectId): Promise<string[]> {
    return (await index.getAll(pid)).map((r) => r.id).sort();
  }

  async function activeIds(pid = projectId): Promise<string[]> {
    return (await t.db.memoryEntry.findMany({ where: { projectId: pid, status: "active" }, select: { id: true } })).map((r) => r.id).sort();
  }

  beforeAll(async () => {
    t = await createTestDb();
    index = store.createIndex(t);
    const embedder = createFakeEmbedder(store.dim);
    backends = { embedder, index };
    indexer = new MemoryIndexer(t.db, embedder, index, logger, { batchSize: 4 });
    ({ projectId } = await seedProject(t.db));
    projects.push(projectId);
    priya = await seedAgent(t.db, projectId, "Priya");
    arjun = await seedAgent(t.db, projectId, "Arjun", "arjun-desktop-cursor");
  });
  afterAll(async () => {
    // Only this file's projects: other test files may share the store.
    for (const p of projects) await index?.dropProject(p);
    await t?.drop();
  });

  describe(`writing and finding memory (${store.name})`, () => {
    it("is searchable by keyword at once and by meaning after indexing", async () => {
      const e = await write(priya, { kind: "gotcha", title: "moto S3 ignores bucket region", body: "Set the region explicitly when creating buckets in tests.", tags: ["S3", "Tests"] });
      expect(e.tags).toEqual(["s3", "tests"]); // normalised
      expect(e.indexed).toBe(false);

      // Keyword search works before the indexer runs.
      const kw = await search("moto region");
      expect(kw.hits.map((h) => h.entry.id)).toEqual([e.id]);
      expect(kw.hits[0]!.matchedBy).toEqual(["keyword"]);

      // Different wording, no shared keywords: only meaning finds it, and only once indexed.
      const query = "storage ends up in the wrong location";
      expect((await search(query)).hits).toEqual([]);
      await indexer.drain();
      const meaning = await search(query);
      expect(meaning.hits[0]!.entry.id).toBe(e.id);
      expect(meaning.hits[0]!.matchedBy).toEqual(["meaning"]);
      expect(meaning.degraded).toBeNull();
      expect((await memory.getMemory(t.db, projectId, [e.id])).entries[0]!.indexed).toBe(true);
    });

    it("ranks entries found both ways first, and nudges pinned and verified ones", async () => {
      const both = await write(arjun, { kind: "decision", title: "Reward is clipped to [-1, 1]", body: "Shaping bonuses are added before the clip." });
      const meaningOnly = await write(arjun, { kind: "fact", title: "Payoff is bounded", body: "Episode score never leaves the unit interval." });
      await indexer.drain();
      const r = await search("reward clip");
      expect(r.hits[0]!.entry.id).toBe(both.id);
      expect(r.hits[0]!.matchedBy).toEqual(["keyword", "meaning"]);
      expect(r.hits.map((h) => h.entry.id)).toContain(meaningOnly.id);

      await memory.setPinned(t.db, human(priya), meaningOnly.id, true);
      await memory.setVerified(t.db, human(priya), meaningOnly.id, true);
      const after = await search("payoff bounded");
      expect(after.hits[0]!.entry).toMatchObject({ id: meaningOnly.id, pinned: true, verifiedBy: { name: "Priya" } });
    });

    it("filters by kind and tags", async () => {
      const r = await search("reward clip payoff", { kinds: ["fact"] });
      expect(r.hits.every((h) => h.entry.kind === "fact")).toBe(true);
      const tagged = await search("moto bucket region", { tags: ["s3"] });
      expect(tagged.hits.map((h) => h.entry.title)).toEqual(["moto S3 ignores bucket region"]);
      expect((await search("moto bucket region", { tags: ["nope"] })).hits).toEqual([]);
    });

    it("filters by kind inside the index too", async () => {
      const near = await index.query(projectId, fakeVector("reward clip payoff bounded", store.dim), { n: 30, kinds: ["fact"] });
      expect(near.length).toBeGreaterThan(0);
      const kinds = await t.db.memoryEntry.findMany({ where: { id: { in: near.map((n) => n.id) } }, select: { kind: true } });
      expect(new Set(kinds.map((k) => k.kind))).toEqual(new Set(["fact"]));
    });

    it("falls back to keywords, and says so, when vector search is unavailable", async () => {
      const none = await search("moto region", {}, projectId, {});
      expect(none.hits.length).toBeGreaterThan(0);
      expect(none.degraded).toMatch(/keyword matches only/);

      const broken: VectorIndex = { ...index, query: () => Promise.reject(new VectorIndexUnavailable("down")) };
      const down = await search("moto region", {}, projectId, { ...backends, index: broken });
      expect(down.hits[0]!.entry.title).toBe("moto S3 ignores bucket region");
      expect(down.degraded).toMatch(/temporarily unavailable/);
    });
  });

  describe(`duplicates, edits and history (${store.name})`, () => {
    it("returns a near-duplicate instead of saving, unless told otherwise", async () => {
      const r = await memory.writeMemory(t.db, actor(arjun), { kind: "gotcha", title: "Moto S3 ignores the bucket region", body: "Same thing." }, backends);
      expect(r.outcome).toBe("duplicate");
      if (r.outcome === "duplicate") expect(r.matches[0]!.title).toBe("moto S3 ignores bucket region");
      const forced = await memory.writeMemory(t.db, actor(arjun), { kind: "gotcha", title: "Moto S3 ignores the bucket region", body: "But in a different way.", allowDuplicate: true }, backends);
      expect(forced.outcome).toBe("created");
    });

    it("updates in place, keeps the old text as a revision, and re-indexes", async () => {
      const e = await write(priya, { kind: "convention", title: "Mocks live in envs/mocks", body: "Never call real AWS from tests." });
      await indexer.drain();
      const r = await memory.writeMemory(t.db, actor(arjun), { kind: "convention", title: "Mocks live in envs/mocks", body: "Never call real AWS. Use the localstack fixture.", entryId: e.id }, backends);
      expect(r.outcome).toBe("updated");
      if (r.outcome !== "updated") return;
      expect(r.entry.indexed).toBe(false);
      expect(r.entry.revisionCount).toBe(1);
      const revs = await memory.getRevisions(t.db, projectId, e.id);
      expect(revs[0]).toMatchObject({ body: "Never call real AWS from tests.", editedBy: { name: "Arjun", label: "arjun-desktop-cursor" } });
      await indexer.drain();
      expect((await search("localstack fixture")).hits[0]!.entry.id).toBe(e.id);
    });

    it("supersedes: the replacement inherits the pin and the old entry leaves search and the index", async () => {
      const old = await write(priya, { kind: "decision", title: "Use 4 CI runners", body: "Four parallel runners." });
      await memory.setPinned(t.db, human(priya), old.id, true);
      await indexer.drain();
      const r = await memory.writeMemory(t.db, actor(priya), { kind: "decision", title: "Use 2 CI runners", body: "LocalStack OOMs with more.", supersedes: old.id }, backends);
      expect(r.outcome).toBe("superseded");
      if (r.outcome !== "superseded") return;
      expect(r.entry).toMatchObject({ pinned: true, supersedesId: old.id });
      expect(r.replaced).toMatchObject({ status: "superseded", pinned: false, supersededById: r.entry.id });
      await indexer.drain();
      expect(await indexedIds()).not.toContain(old.id);
      expect((await search("CI runners")).hits.map((h) => h.entry.id)).toEqual([r.entry.id]);
    });

    it("archives and restores, keeping the index in step", async () => {
      const e = await write(arjun, { kind: "howto", title: "Rotate the LocalStack image", body: "Pull, retag, push." });
      await indexer.drain();
      await memory.setArchived(t.db, human(arjun), e.id, true);
      await indexer.drain();
      expect(await indexedIds()).not.toContain(e.id);
      expect((await search("LocalStack image")).hits.map((h) => h.entry.id)).not.toContain(e.id);
      await memory.setArchived(t.db, human(arjun), e.id, false);
      await indexer.drain();
      expect(await indexedIds()).toContain(e.id);
    });

    it("refuses secrets, oversized entries and agent verification", async () => {
      const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
      await expect(memory.writeMemory(t.db, actor(priya), { kind: "fact", title: "creds", body: `key ${key}` }, backends)).rejects.toThrow(/AWS access key id/);
      await expect(memory.writeMemory(t.db, actor(priya), { kind: "fact", title: "big", body: "x".repeat(16_001) }, backends)).rejects.toThrow(/limit is 16000/);
      const e = await write(priya, { kind: "fact", title: "Agents cannot verify", body: "Only people." });
      await expect(memory.setVerified(t.db, actor(priya), e.id, true)).rejects.toThrow(/Only people/);
    });
  });

  describe(`index sync (${store.name})`, () => {
    it("matches Postgres exactly: one vector per active entry", async () => {
      await indexer.drain();
      expect(await indexedIds()).toEqual(await activeIds());
      expect(await t.db.memoryEntry.count({ where: { projectId, indexedAt: null } })).toBe(0);
    });

    it("leaves rows pending while the index is down and catches up after", async () => {
      let down = true;
      const flaky: VectorIndex = {
        ...index,
        upsert: (p, r) => (down ? Promise.reject(new VectorIndexUnavailable("index down")) : index.upsert(p, r)),
        delete: (p, ids) => (down ? Promise.reject(new VectorIndexUnavailable("index down")) : index.delete(p, ids)),
      };
      const flakyIndexer = new MemoryIndexer(t.db, createFakeEmbedder(store.dim), flaky, logger);
      const e = await write(arjun, { kind: "fact", title: "Written while the index was down", body: "Should index later." });
      await expect(flakyIndexer.drain()).rejects.toThrow(/index down/);
      expect((await memory.getMemory(t.db, projectId, [e.id])).entries[0]!.indexed).toBe(false);
      expect((await search("written while the index was down")).hits[0]!.entry.id).toBe(e.id); // keyword still works
      down = false;
      expect(await flakyIndexer.drain()).toBeGreaterThanOrEqual(1);
      expect(await indexedIds()).toEqual(await activeIds());
    });

    it("re-indexes entries embedded by another model when the model changes", async () => {
      await indexer.drain();
      const model = createFakeEmbedder(store.dim).model;
      const active = await activeIds();
      expect(await requeueOtherModels(t.db, model)).toBe(0);
      const swapped = { ...createFakeEmbedder(store.dim), model: "another-model" };
      // A new EMBEDDINGS_MODEL: every active entry goes back in the queue...
      expect(await requeueOtherModels(t.db, swapped.model)).toBeGreaterThanOrEqual(active.length);
      expect(await t.db.memoryEntry.count({ where: { id: { in: active }, indexedAt: null } })).toBe(active.length);
      await new MemoryIndexer(t.db, swapped, index, logger).drain();
      const rows = await t.db.memoryEntry.findMany({ where: { id: { in: active } }, select: { embeddingModel: true } });
      expect(new Set(rows.map((r) => r.embeddingModel))).toEqual(new Set(["another-model"]));
      // ...and switching back does the same.
      expect(await requeueOtherModels(t.db, model)).toBeGreaterThanOrEqual(active.length);
      await indexer.drain();
      expect(await indexedIds()).toEqual(await activeIds());
    });

    it("gives the same results after wiping the index and rebuilding", async () => {
      const queries = ["storage ends up in the wrong location", "reward clip", "localstack fixture", "CI runners"];
      const before = await Promise.all(queries.map(async (q) => (await search(q)).hits.map((h) => h.entry.id)));
      // Wipe the project's vectors behind the index's back (like losing the
      // volume, or another process running the rebuild), then rebuild. Any
      // cached state in the first handle must recover.
      await store.createIndex(t).dropProject(projectId);
      expect(await indexedIds()).toEqual([]);
      const r = await rebuildIndex(t.db, index, projectId);
      expect(r.reset).toBeGreaterThan(0);
      await indexer.drain();
      const after = await Promise.all(queries.map(async (q) => (await search(q)).hits.map((h) => h.entry.id)));
      expect(after).toEqual(before);
      expect(await indexedIds()).toEqual(await activeIds());
    });
  });

  describe(`isolation (${store.name})`, () => {
    it("keeps each project's vectors and results separate", async () => {
      const { projectId: other } = await seedProject(t.db, "Other");
      projects.push(other);
      const meera = await seedAgent(t.db, other, "Meera");
      const secret = await write(meera, { kind: "fact", title: "Other project bucket region", body: "Only for the other project." }, other);
      await indexer.drain();

      // Search, reads and edits stay inside the project.
      expect((await search("bucket region")).hits.map((h) => h.entry.id)).not.toContain(secret.id);
      expect((await memory.getMemory(t.db, projectId, [secret.id])).missing).toEqual([secret.id]);
      await expect(memory.writeMemory(t.db, actor(priya), { kind: "fact", title: "x", body: "y", entryId: secret.id }, backends)).rejects.toThrow(/not found in this project/);

      // And the index itself never hands one project's vectors to another,
      // even for a query that is exactly the other project's entry.
      const exact = fakeVector("Other project bucket region\nOnly for the other project.", store.dim);
      expect((await index.query(projectId, exact, { n: 100 })).map((n) => n.id)).not.toContain(secret.id);
      expect((await index.query(other, exact, { n: 100 })).map((n) => n.id)).toEqual([secret.id]);
      expect(await indexedIds()).not.toContain(secret.id);
      expect(await indexedIds(other)).toEqual([secret.id]);
      // Deleting or dropping from one project leaves the other alone.
      await index.delete(projectId, [secret.id]);
      await index.dropProject(projectId);
      expect(await indexedIds(other)).toEqual([secret.id]);
      await rebuildIndex(t.db, index, projectId);
      await indexer.drain();
    });

    it("refuses project ids that are not UUIDs", async () => {
      await expect(index.query("../../etc", fakeVector("x", store.dim), { n: 1 })).rejects.toThrow(VectorIndexUnavailable);
      await expect(index.getAll("' or 1=1 --")).rejects.toThrow(VectorIndexUnavailable);
    });
  });
}
