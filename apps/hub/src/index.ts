import { createApp } from "./app.js";
import { createGoogleAuth } from "./auth/google.js";
import { ConfigError, loadConfig, memorySearchWarning } from "./config.js";
import { createDb } from "./db/client.js";
import { createEmbedder, indexerBatchSize } from "./embeddings/factory.js";
import { EventHub } from "./events/listener.js";
import { createVectorIndex } from "./vectors/factory.js";
import { requeueMissingVectors } from "./vectors/pgvector.js";
import { MemoryIndexer, requeueOtherModels } from "./vectors/indexer.js";
import { createLogger } from "./logger.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const logger = createLogger(config.LOG_LEVEL);
  const db = createDb(config.DATABASE_URL);
  const google = createGoogleAuth({
    clientId: config.GOOGLE_CLIENT_ID,
    clientSecret: config.GOOGLE_CLIENT_SECRET,
    redirectUri: config.googleRedirectUri,
    // Pre-select the account picker when there is exactly one domain.
    ...(config.ALLOWED_GOOGLE_DOMAINS.length === 1 ? { hostedDomain: config.ALLOWED_GOOGLE_DOMAINS[0] } : {}),
  });
  const events = new EventHub(config.DATABASE_URL, logger);
  await events.start();
  // Memory search backends (plan 10): a vector store (Chroma or pgvector) and
  // an embeddings provider (TEI or Supabase). Without both, search is
  // keyword-only.
  const index = createVectorIndex(config, db);
  const embedder = createEmbedder(config);
  const memory = index && embedder ? { embedder, index, minSimilarity: config.MEMORY_MIN_SIMILARITY } : {};
  let indexer: MemoryIndexer | null = null;
  if (memory.embedder && memory.index) {
    // Settings only: SUPABASE_FUNCTION_KEY is never logged.
    logger.info({ vectorStore: config.vectorStore, embeddings: config.embeddingsProvider, model: memory.embedder.model }, "memory search on");
    try {
      // Entries indexed elsewhere (Chroma, before a switch) or by another model.
      const missing = config.vectorStore === "pgvector" ? await requeueMissingVectors(db) : 0;
      const requeued = await requeueOtherModels(db, memory.embedder.model);
      if (missing + requeued) logger.info({ missingVectors: missing, otherModel: requeued }, "re-indexing memory");
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "could not check memory for entries to re-index; run vectors:rebuild if the store or model changed");
    }
    indexer = new MemoryIndexer(db, memory.embedder, memory.index, logger, { batchSize: indexerBatchSize(config) });
    events.onAny((e) => e.t === "memory.written" && indexer?.wake());
    indexer.start();
  } else {
    logger.warn(memorySearchWarning(config) ?? "memory search is off");
  }
  const app = createApp({ config, db, logger, google, events, memory });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT, baseUrl: config.HUB_BASE_URL, version: config.HUB_VERSION }, "hub listening");
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down");
    // Long-lived SSE connections would keep close() waiting; cap the wait.
    const force = setTimeout(() => process.exit(0), 10_000);
    force.unref();
    // End live event streams first; they would otherwise hold close() open.
    void events.stop();
    void indexer?.stop();
    server.close(() => {
      db.$disconnect().finally(() => process.exit(0));
    });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

void main();
