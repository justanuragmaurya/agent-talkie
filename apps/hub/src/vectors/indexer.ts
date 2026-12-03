import type { Db } from "../db/client.js";
import { type Embedder, entryText } from "../embeddings/client.js";
import type { Logger } from "../logger.js";
import type { VectorIndex } from "./vectorIndex.js";

interface PendingRow {
  id: string;
  project_id: string;
  status: string;
  kind: string;
  title: string;
  body: string;
}

/**
 * Active entries whose vector came from a different embedding model (each row
 * records the model in embedding_model) are marked pending, so the indexer
 * re-embeds them and overwrites their vectors. Run at startup: changing
 * EMBEDDINGS_MODEL, or switching EMBEDDINGS_PROVIDER, then re-indexes on its
 * own. Returns how many entries were queued. Until the indexer catches up,
 * vector search compares new query vectors with some old ones; keyword search
 * is unaffected. If the new model has a different dimension and the store is
 * Chroma, run `vectors:rebuild` instead: a Chroma collection keeps the
 * dimension of its first vector.
 */
export async function requeueOtherModels(db: Db, model: string): Promise<number> {
  return db.$executeRaw`
    update memory_entries set indexed_at = null
    where indexed_at is not null and status = 'active'
      and embedding_model is distinct from ${model}`;
}

/**
 * Keeps the vector index in line with Postgres (plan 10.3). Rows with indexed_at null
 * are picked up in batches with FOR UPDATE SKIP LOCKED, so several hub
 * processes never work on the same row: active entries are embedded and
 * upserted, superseded and archived ones are deleted from the index, then
 * indexed_at is set. If the index or the embeddings service is down the
 * transaction rolls back, rows stay pending, and the next run retries.
 * Upserts and deletes are idempotent, so repeats are safe.
 */
export class MemoryIndexer {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private rerun = false;
  private stopped = false;
  private failures = 0;

  constructor(
    private readonly db: Db,
    private readonly embedder: Embedder,
    private readonly index: VectorIndex,
    private readonly logger: Logger,
    private readonly opts: { batchSize?: number; pollMs?: number } = {},
  ) {}

  start(): void {
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Something was written: index soon. */
  wake(): void {
    if (this.stopped) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.schedule(50);
  }

  /** Process until nothing is pending (or a batch fails). Returns rows handled. */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.runBatch();
      total += n;
      if (n < (this.opts.batchSize ?? 16)) return total;
    }
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.tick().finally(() => {
        this.running = null;
        if (this.rerun) {
          this.rerun = false;
          this.schedule(0);
        }
      });
    }, ms);
  }

  private async tick(): Promise<void> {
    const pollMs = this.opts.pollMs ?? 10_000;
    try {
      const n = await this.drain();
      if (n) this.logger.debug({ indexed: n }, "memory indexed");
      if (this.failures) this.logger.info("memory indexer recovered");
      this.failures = 0;
      this.schedule(pollMs);
    } catch (err) {
      this.failures++;
      // Back off while the index or the embeddings service is down; rows stay pending.
      const delay = Math.min(pollMs * 2 ** (this.failures - 1), 5 * 60_000);
      if (this.failures === 1 || this.failures % 10 === 0) {
        this.logger.warn({ err: (err as Error).message, retryInMs: delay }, "memory indexer failed; entries stay pending");
      }
      this.schedule(delay);
    }
  }

  /** One batch in one transaction (raw SQL use #4, plan 6.1). */
  async runBatch(): Promise<number> {
    const batchSize = this.opts.batchSize ?? 16;
    return this.db.$transaction(
      async (tx) => {
        // NO KEY UPDATE, not UPDATE: still exclusive between indexers, but it
        // does not block the foreign-key check (KEY SHARE) that pgvector's
        // insert into memory_vectors makes on these rows from another
        // connection, which would otherwise wait on this transaction forever.
        const rows = await tx.$queryRaw<PendingRow[]>`
          select id, project_id, status::text as status, kind::text as kind, title, body
          from memory_entries
          where indexed_at is null
          order by updated_at
          limit ${batchSize}
          for no key update skip locked`;
        if (rows.length === 0) return 0;

        const active = rows.filter((r) => r.status === "active");
        const inactive = rows.filter((r) => r.status !== "active");
        const vectors = active.length ? await this.embedder.embed(active.map(entryText)) : [];

        const byProject = new Map<string, { upsert: { id: string; kind: string; embedding: number[] }[]; remove: string[] }>();
        const bucket = (p: string) => byProject.get(p) ?? byProject.set(p, { upsert: [], remove: [] }).get(p)!;
        active.forEach((r, i) => bucket(r.project_id).upsert.push({ id: r.id, kind: r.kind, embedding: vectors[i]! }));
        for (const r of inactive) bucket(r.project_id).remove.push(r.id);
        for (const [projectId, work] of byProject) {
          await this.index.upsert(projectId, work.upsert);
          await this.index.delete(projectId, work.remove);
        }

        await tx.memoryEntry.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { indexedAt: new Date(), embeddingModel: this.embedder.model },
        });
        return rows.length;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }
}
