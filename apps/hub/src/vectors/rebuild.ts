/**
 * Rebuild the vector index from Postgres (plan 10.3). Use after losing
 * Chroma's volume, after changing the embedding model, or whenever the index
 * is suspected to be out of step. The index (Chroma or pgvector) needs no
 * backups because of this.
 *
 *   pnpm --filter hub vectors:rebuild                    # every project
 *   pnpm --filter hub vectors:rebuild -- --project <slug or id>
 *   add --wait to re-index now instead of leaving it to the running hub
 */
import { loadConfig } from "../config.js";
import { createDb, type Db } from "../db/client.js";
import { createEmbedder, indexerBatchSize } from "../embeddings/factory.js";
import { createLogger } from "../logger.js";
import { createVectorIndex } from "./factory.js";
import type { VectorIndex } from "./vectorIndex.js";
import { MemoryIndexer } from "./indexer.js";

export async function rebuildIndex(db: Db, index: VectorIndex, projectId: string | null): Promise<{ dropped: number; reset: number }> {
  let dropped: number;
  if (projectId) {
    await index.dropProject(projectId);
    dropped = 1;
  } else {
    dropped = await index.dropAll();
  }
  // Every row, whatever its status: the worker re-adds active ones and
  // harmlessly deletes the rest.
  const reset = await db.memoryEntry.updateMany({
    where: projectId ? { projectId } : {},
    data: { indexedAt: null, embeddingModel: null },
  });
  return { dropped, reset: reset.count };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const projectArg = args.includes("--project") ? args[args.indexOf("--project") + 1] : undefined;
  const wait = args.includes("--wait");
  const config = loadConfig();
  if (!config.vectorStore) throw new Error("No vector store configured: set CHROMA_URL, or VECTOR_STORE=pgvector.");
  const embedder = createEmbedder(config);
  if (wait && !embedder) throw new Error("--wait needs an embeddings provider: set EMBEDDINGS_URL, or EMBEDDINGS_PROVIDER=supabase.");
  const logger = createLogger(config.LOG_LEVEL);
  const db = createDb(config.DATABASE_URL);
  const index = createVectorIndex(config, db)!;
  try {
    let projectId: string | null = null;
    if (projectArg) {
      const p = await db.project.findFirst({ where: { OR: [{ slug: projectArg }, ...(/^[0-9a-f-]{36}$/.test(projectArg) ? [{ id: projectArg }] : [])] } });
      if (!p) throw new Error(`No project with slug or id ${projectArg}`);
      projectId = p.id;
    }
    const r = await rebuildIndex(db, index, projectId);
    console.log(`Dropped the vectors of ${r.dropped} project(s); ${r.reset} entries marked for re-indexing.`);
    if (wait && embedder) {
      const n = await new MemoryIndexer(db, embedder, index, logger, { batchSize: indexerBatchSize(config) }).drain();
      console.log(`Re-indexed ${n} entries.`);
    } else {
      console.log("The running hub's indexer will re-index them within seconds.");
    }
  } finally {
    await db.$disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err: unknown) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
