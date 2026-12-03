import type { Db } from "../db/client.js";
import { Prisma } from "../generated/prisma/client.js";
import { type VectorIndex, VectorIndexUnavailable, assertProjectId } from "./vectorIndex.js";

/** Must match `vector(384)` in the memory_vectors migration. */
export const PGVECTOR_DIM = 384;

/** pgvector's text form, e.g. [0.1,-0.2]. Non-finite values would be rejected by Postgres anyway. */
function toVectorText(v: number[]): string {
  if (!v.every(Number.isFinite)) throw new Error("Embedding contains a non-finite value.");
  return `[${v.join(",")}]`;
}

/**
 * The vector index in the hub's own Postgres (plan 10.2), in the
 * memory_vectors table: one row per indexed entry, an HNSW index for cosine
 * distance and a btree on project_id. Same contract as Chroma, so it is just
 * as disposable: vectors/rebuild.ts recreates it from memory_entries.
 *
 * Every statement filters by project id and is parameterised. The `vector`
 * type and the `<=>` operator are left unqualified: on plain Postgres the
 * extension lives in `public`, on Supabase in `extensions`, and both are on
 * the default search_path.
 */
export function createPgvectorIndex(db: Db): VectorIndex {
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      throw new VectorIndexUnavailable(`pgvector: ${(err as Error).message}`);
    }
  };

  return {
    upsert: (projectId, records) =>
      wrap(async () => {
        assertProjectId(projectId);
        if (records.length === 0) return;
        const ids = records.map((r) => r.id);
        const kinds = records.map((r) => r.kind);
        const vectors = records.map((r) => toVectorText(r.embedding));
        // Only entries that belong to this project get a row (the join), and a
        // row that belongs to another project is never overwritten (the WHERE
        // on the conflict branch), whatever ids the caller passes.
        await db.$executeRaw`
          insert into memory_vectors (entry_id, project_id, kind, embedding)
          select t.id, ${projectId}::uuid, t.kind::memory_kind, t.embedding::vector
          from unnest(${ids}::uuid[], ${kinds}::text[], ${vectors}::text[]) as t(id, kind, embedding)
          join memory_entries m on m.id = t.id and m.project_id = ${projectId}::uuid
          on conflict (entry_id) do update
            set kind = excluded.kind, embedding = excluded.embedding
            where memory_vectors.project_id = excluded.project_id`;
      }),

    delete: (projectId, ids) =>
      wrap(async () => {
        assertProjectId(projectId);
        if (ids.length === 0) return;
        await db.$executeRaw`delete from memory_vectors where project_id = ${projectId}::uuid and entry_id = any(${ids}::uuid[])`;
      }),

    query: (projectId, embedding, { n, kinds }) =>
      wrap(async () => {
        assertProjectId(projectId);
        const q = toVectorText(embedding);
        const kindFilter = kinds?.length ? Prisma.sql`and kind::text = any(${kinds}::text[])` : Prisma.empty;
        // The HNSW index finds the nearest vectors across all projects first
        // and filters after; without an iterative scan a small project could
        // get nothing back when bigger projects crowd the candidate list.
        // strict_order keeps results sorted by distance (pgvector 0.8+).
        const rows = await db.$transaction(async (tx) => {
          await tx.$executeRaw`select set_config('hnsw.iterative_scan', 'strict_order', true)`;
          return tx.$queryRaw<{ id: string; distance: number }[]>`
            select entry_id::text as id, (embedding <=> ${q}::vector)::float8 as distance
            from memory_vectors
            where project_id = ${projectId}::uuid ${kindFilter}
            order by embedding <=> ${q}::vector
            limit ${n}`;
        });
        return rows.map((r) => ({ id: r.id, distance: Number(r.distance) }));
      }),

    getAll: (projectId) =>
      wrap(async () => {
        assertProjectId(projectId);
        const rows = await db.$queryRaw<{ id: string; kind: string; embedding: string }[]>`
          select entry_id::text as id, kind::text as kind, embedding::text as embedding
          from memory_vectors where project_id = ${projectId}::uuid`;
        return rows.map((r) => ({ id: r.id, kind: r.kind, embedding: JSON.parse(r.embedding) as number[] }));
      }),

    dropProject: (projectId) =>
      wrap(async () => {
        assertProjectId(projectId);
        await db.$executeRaw`delete from memory_vectors where project_id = ${projectId}::uuid`;
      }),

    dropAll: () =>
      wrap(async () => {
        const [row] = await db.$queryRaw<{ projects: bigint }[]>`
          with gone as (delete from memory_vectors returning project_id)
          select count(distinct project_id) as projects from gone`;
        return Number(row?.projects ?? 0);
      }),
  };
}

/**
 * Entries marked indexed that have no row in memory_vectors, e.g. after
 * switching VECTOR_STORE from chroma to pgvector, or restoring a dump taken
 * before the switch. Marks them pending so the indexer embeds them again;
 * returns how many. Cheap: one anti-join in the same database.
 */
export async function requeueMissingVectors(db: Db): Promise<number> {
  return db.$executeRaw`
    update memory_entries m set indexed_at = null
    where m.indexed_at is not null and m.status = 'active'
      and not exists (select 1 from memory_vectors v where v.entry_id = m.id)`;
}
