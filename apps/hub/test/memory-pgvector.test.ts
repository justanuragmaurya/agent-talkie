import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGVECTOR_DIM, createPgvectorIndex, requeueMissingVectors } from "../src/vectors/pgvector.js";
import { type VectorIndex, VectorIndexUnavailable } from "../src/vectors/vectorIndex.js";
import { createDb } from "../src/db/client.js";
import { loadConfig } from "../src/config.js";
import { createVectorIndex } from "../src/vectors/factory.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { memoryBehaviourSuite } from "./helpers/memorySuite.js";
import { seedProject } from "./helpers/seed.js";

// The same memory behaviour the Chroma store gets (memory.test.ts).
memoryBehaviourSuite({ name: "pgvector", dim: PGVECTOR_DIM, createIndex: (t) => createPgvectorIndex(t.db) });

/** A unit vector along `axis`, optionally tilted towards `towards`. */
function unit(axis: number, towards?: number, amount = 0): number[] {
  const v = new Array<number>(PGVECTOR_DIM).fill(0);
  v[axis] = 1;
  if (towards !== undefined) v[towards] = amount;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

describe("pgvector index", () => {
  let t: TestDb;
  let index: VectorIndex;
  let a: string;
  let b: string;

  /** Memory entries to hang vectors on (memory_vectors references them). */
  async function entries(projectId: string, n: number, kind: "fact" | "gotcha" = "fact"): Promise<string[]> {
    const owner = await t.db.project.findUniqueOrThrow({ where: { id: projectId }, select: { createdById: true } });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const e = await t.db.memoryEntry.create({ data: { projectId, kind, title: `e${i}`, body: "b", authorUserId: owner.createdById } });
      ids.push(e.id);
    }
    return ids;
  }

  beforeAll(async () => {
    t = await createTestDb();
    index = createPgvectorIndex(t.db);
    ({ projectId: a } = await seedProject(t.db, "A"));
    ({ projectId: b } = await seedProject(t.db, "B"));
  });
  afterAll(async () => t?.drop());

  it("returns cosine distances: 0 for the same direction, 1 for orthogonal", async () => {
    const [same, ortho, near] = await entries(a, 3);
    await index.upsert(a, [
      { id: same!, kind: "fact", embedding: unit(0) },
      { id: ortho!, kind: "fact", embedding: unit(1) },
      { id: near!, kind: "fact", embedding: unit(0, 1, 0.5) },
    ]);
    const r = await index.query(a, unit(0), { n: 10 });
    expect(r.map((x) => x.id)).toEqual([same, near, ortho]);
    expect(r[0]!.distance).toBeCloseTo(0, 6);
    expect(r[2]!.distance).toBeCloseTo(1, 6);
    expect(r[1]!.distance).toBeCloseTo(1 - 1 / Math.hypot(1, 0.5), 6);
    expect((await index.query(a, unit(0), { n: 1 })).map((x) => x.id)).toEqual([same]);
  });

  it("upserts in place and filters by kind", async () => {
    const [id] = await entries(a, 1, "gotcha");
    await index.upsert(a, [{ id: id!, kind: "gotcha", embedding: unit(5) }]);
    await index.upsert(a, [{ id: id!, kind: "gotcha", embedding: unit(6) }]);
    const all = await index.getAll(a);
    expect(all.filter((r) => r.id === id)).toHaveLength(1);
    expect(all.find((r) => r.id === id)!.embedding[6]).toBeCloseTo(1, 6);
    expect((await index.query(a, unit(6), { n: 10, kinds: ["gotcha"] })).map((x) => x.id)).toEqual([id]);
    expect((await index.query(a, unit(6), { n: 10, kinds: ["fact"] })).map((x) => x.id)).not.toContain(id);
  });

  it("never lets one project see, change or delete another project's vectors", async () => {
    const [mine] = await entries(a, 1);
    const [theirs] = await entries(b, 1);
    await index.upsert(a, [{ id: mine!, kind: "fact", embedding: unit(10) }]);
    await index.upsert(b, [{ id: theirs!, kind: "fact", embedding: unit(10) }]);

    // Reads are scoped.
    expect((await index.query(b, unit(10), { n: 1000 })).map((x) => x.id)).toEqual([theirs]);
    expect((await index.getAll(b)).map((x) => x.id)).toEqual([theirs]);
    expect((await index.getAll(a)).map((x) => x.id)).not.toContain(theirs);

    // Writing through project A with B's entry id does not touch B's row.
    await index.upsert(a, [{ id: theirs!, kind: "gotcha", embedding: unit(11) }]);
    const row = (await index.getAll(b)).find((x) => x.id === theirs)!;
    expect(row.kind).toBe("fact");
    expect(row.embedding[10]).toBeCloseTo(1, 6);
    expect((await index.getAll(a)).map((x) => x.id)).not.toContain(theirs);

    // Nor does it create a row for B's entry under A, even before B indexed it.
    const [unindexed] = await entries(b, 1);
    await index.upsert(a, [{ id: unindexed!, kind: "fact", embedding: unit(12) }]);
    expect((await index.getAll(a)).map((x) => x.id)).not.toContain(unindexed);
    await index.upsert(b, [{ id: unindexed!, kind: "fact", embedding: unit(12) }]);
    expect((await index.getAll(b)).map((x) => x.id)).toContain(unindexed);

    // Deletes and drops are scoped too.
    await index.delete(a, [theirs!]);
    await index.dropProject(a);
    expect((await index.getAll(b)).map((x) => x.id)).toContain(theirs);
    expect(await index.getAll(a)).toEqual([]);
  });

  it("still finds a small project's vectors when a big project crowds the same region", async () => {
    const { projectId: big } = await seedProject(t.db, "Big");
    const { projectId: small } = await seedProject(t.db, "Small");
    // Realistic spread: the big project's vectors scatter closely around the
    // query, the small project's one sits further out. (Perfectly regular
    // synthetic vectors can leave a node with no incoming HNSW links at all,
    // unreachable by any search; that is a graph artefact, not this case.)
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
    const noisy = (spread: number) => {
      const v = unit(20).map((x) => x + (gauss() * spread) / Math.sqrt(PGVECTOR_DIM));
      const n = Math.hypot(...v);
      return v.map((x) => x / n);
    };
    const bigIds = await entries(big, 300);
    await index.upsert(big, bigIds.map((id) => ({ id, kind: "fact", embedding: noisy(0.5) })));
    const [lonely] = await entries(small, 1);
    await index.upsert(small, [{ id: lonely!, kind: "fact", embedding: noisy(1.2) }]);
    // Force the HNSW index, the case where filtering after the index scan
    // could drop the small project's only vector: no project btree, no seq
    // scans. The 300 closer vectors fill hnsw.ef_search (40) many times over.
    const dbName = new URL(t.url).pathname.slice(1);
    await t.db.$executeRawUnsafe(`drop index memory_vectors_project_idx`);
    await t.db.$executeRawUnsafe(`alter database ${dbName} set enable_seqscan = off`);
    const forced = createDb(t.url);
    try {
      const plan = await forced.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
        `explain select entry_id from memory_vectors where project_id = '${small}'::uuid order by embedding <=> '[${unit(20).join(",")}]'::vector limit 5`,
      );
      expect(plan.map((p) => p["QUERY PLAN"]).join("\n")).toMatch(/memory_vectors_embedding_idx/);
      const r = await createPgvectorIndex(forced).query(small, unit(20), { n: 5 });
      expect(r.map((x) => x.id)).toEqual([lonely]);
    } finally {
      await forced.$disconnect();
      await t.db.$executeRawUnsafe(`alter database ${dbName} reset enable_seqscan`);
      await t.db.$executeRawUnsafe(`create index memory_vectors_project_idx on memory_vectors (project_id)`);
    }
  });

  it("is what createVectorIndex returns for VECTOR_STORE=pgvector, and nothing without a store", async () => {
    const base = { HUB_BASE_URL: "https://hub.example.com", DATABASE_URL: t.url, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", ALLOWED_GOOGLE_DOMAINS: "example.com", SESSION_SECRET: "s".repeat(32) };
    expect(createVectorIndex(loadConfig(base), t.db)).toBeNull();
    const fromConfig = createVectorIndex(loadConfig({ ...base, VECTOR_STORE: "pgvector" }), t.db)!;
    const [id] = await entries(b, 1);
    await fromConfig.upsert(b, [{ id: id!, kind: "fact", embedding: unit(40) }]);
    expect((await index.query(b, unit(40), { n: 1 })).map((x) => x.id)).toEqual([id]);
  });

  it("drops everything and reports how many projects had vectors", async () => {
    const before = new Set((await t.db.$queryRaw<{ p: string }[]>`select distinct project_id::text as p from memory_vectors`).map((r) => r.p));
    expect(await index.dropAll()).toBe(before.size);
    expect(await index.getAll(b)).toEqual([]);
    expect(await index.dropAll()).toBe(0);
  });

  it("re-queues entries marked indexed whose vector is missing", async () => {
    const [kept, lost] = await entries(b, 2);
    await index.upsert(b, [{ id: kept!, kind: "fact", embedding: unit(30) }]);
    await t.db.memoryEntry.updateMany({ where: { id: { in: [kept!, lost!] } }, data: { indexedAt: new Date() } });
    expect(await requeueMissingVectors(t.db)).toBe(1);
    const rows = await t.db.memoryEntry.findMany({ where: { id: { in: [kept!, lost!] } }, select: { id: true, indexedAt: true } });
    expect(rows.find((r) => r.id === lost)!.indexedAt).toBeNull();
    expect(rows.find((r) => r.id === kept)!.indexedAt).not.toBeNull();
  });

  it("wraps failures in VectorIndexUnavailable", async () => {
    const [id] = await entries(b, 1);
    // Wrong width for the vector(384) column.
    await expect(index.upsert(b, [{ id: id!, kind: "fact", embedding: [1, 0, 0] }])).rejects.toThrow(VectorIndexUnavailable);
    await expect(index.query(b, [Number.NaN, ...unit(0).slice(1)], { n: 1 })).rejects.toThrow(VectorIndexUnavailable);
    await expect(index.query(randomUUID().slice(0, 30), unit(0), { n: 1 })).rejects.toThrow(VectorIndexUnavailable);
    const gone = createDb("postgres://nobody:nothing@127.0.0.1:1/none");
    await expect(createPgvectorIndex(gone).query(b, unit(0), { n: 1 })).rejects.toThrow(VectorIndexUnavailable);
    await gone.$disconnect();
  });
});
