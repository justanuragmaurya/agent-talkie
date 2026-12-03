/**
 * The vector index for memory (plan 10.2), whichever store backs it: Chroma
 * (vectors/chroma.ts) or pgvector in the hub's own Postgres
 * (vectors/pgvector.ts). The index is disposable: memory_entries in Postgres
 * is the source of truth and vectors/rebuild.ts can recreate everything.
 */
export class VectorIndexUnavailable extends Error {}

export interface VectorRecord {
  id: string;
  embedding: number[];
  kind: string;
}

export interface VectorIndex {
  upsert(projectId: string, records: VectorRecord[]): Promise<void>;
  delete(projectId: string, ids: string[]): Promise<void>;
  /** Nearest entries by cosine distance (0 = identical). */
  query(projectId: string, embedding: number[], opts: { n: number; kinds?: string[] }): Promise<{ id: string; distance: number }[]>;
  /** Every vector in the project, for the embedding map. */
  getAll(projectId: string): Promise<VectorRecord[]>;
  dropProject(projectId: string): Promise<void>;
  /** Drop every project's vectors; returns how many projects had any. */
  dropAll(): Promise<number>;
}

/**
 * Every index scopes its work by project id. Callers always pass the id from
 * the authenticated context, never from user input; this check is the second
 * line of defence for project isolation (plan 10.2).
 */
export function assertProjectId(projectId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(projectId)) throw new Error(`Invalid project id for the vector index: ${projectId}`);
  return projectId;
}
