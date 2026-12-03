import { ChromaClient, ChromaNotFoundError, type Collection } from "chromadb";
import { type VectorIndex, VectorIndexUnavailable, assertProjectId } from "./vectorIndex.js";

/**
 * Chroma holds one collection per project (plan 10.2). See vectorIndex.ts for
 * the contract every vector store implements.
 */
const PREFIX = "mem_";

function isNotFound(err: unknown): boolean {
  return err instanceof ChromaNotFoundError || /not (be )?found|does not exist/i.test((err as Error)?.message ?? "");
}

/**
 * The only place a collection name is derived. Callers always pass the
 * project id from the authenticated context, never from user input, so
 * project isolation for vectors holds (plan 10.2).
 */
export function collectionName(projectId: string): string {
  return `${PREFIX}${assertProjectId(projectId)}`;
}

export function createChromaIndex(url: string): VectorIndex {
  const u = new URL(url);
  const client = new ChromaClient({ host: u.hostname, port: Number(u.port || (u.protocol === "https:" ? 443 : 80)), ssl: u.protocol === "https:" });
  const handles = new Map<string, Promise<Collection>>();

  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      throw new VectorIndexUnavailable(`Chroma: ${(err as Error).message}`);
    }
  };

  const collection = (projectId: string): Promise<Collection> => {
    const name = collectionName(projectId);
    let h = handles.get(name);
    if (!h) {
      h = client.getOrCreateCollection({ name, configuration: { hnsw: { space: "cosine" } }, embeddingFunction: null });
      h.catch(() => handles.delete(name));
      handles.set(name, h);
    }
    return h;
  };

  /**
   * Run against the project's collection. If it was deleted behind our back
   * (the rebuild script runs while the hub is up), the cached handle is
   * stale: drop it and retry once, which recreates the collection.
   */
  const withCollection = async <T>(projectId: string, fn: (c: Collection) => Promise<T>): Promise<T> => {
    try {
      return await fn(await collection(projectId));
    } catch (err) {
      if (!isNotFound(err)) throw err;
      handles.delete(collectionName(projectId));
      return fn(await collection(projectId));
    }
  };

  return {
    upsert: (projectId, records) =>
      wrap(async () => {
        if (records.length === 0) return;
        await withCollection(projectId, (c) => c.upsert({ ids: records.map((r) => r.id), embeddings: records.map((r) => r.embedding), metadatas: records.map((r) => ({ kind: r.kind })) }));
      }),
    delete: (projectId, ids) =>
      wrap(async () => {
        if (ids.length === 0) return;
        await withCollection(projectId, (c) => c.delete({ ids }));
      }),
    query: (projectId, embedding, { n, kinds }) =>
      wrap(async () => {
        const r = await withCollection(projectId, (c) => c.query({
          queryEmbeddings: [embedding],
          nResults: n,
          ...(kinds?.length ? { where: kinds.length === 1 ? { kind: kinds[0]! } : { kind: { $in: kinds } } } : {}),
          include: ["distances"],
        }));
        const ids = r.ids[0] ?? [];
        const distances = r.distances[0] ?? [];
        return ids.map((id, i) => ({ id, distance: distances[i] ?? 1 }));
      }),
    getAll: (projectId) =>
      wrap(async () => {
        const r = await withCollection(projectId, (c) => c.get({ include: ["embeddings", "metadatas"] }));
        return r.ids.map((id, i) => ({ id, embedding: r.embeddings[i] ?? [], kind: String(r.metadatas[i]?.kind ?? "") }));
      }),
    dropProject: (projectId) =>
      wrap(async () => {
        const name = collectionName(projectId);
        handles.delete(name);
        await client.deleteCollection({ name }).catch((err: unknown) => {
          if (!isNotFound(err)) throw err;
        });
      }),
    dropAll: () =>
      wrap(async () => {
        const all = await client.listCollections();
        const mine = all.map((c) => c.name).filter((n) => n.startsWith(PREFIX));
        for (const name of mine) {
          handles.delete(name);
          await client.deleteCollection({ name });
        }
        return mine.length;
      }),
  };
}
