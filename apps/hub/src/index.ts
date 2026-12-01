import { createApp } from "./app.js";
import { createGoogleAuth } from "./auth/google.js";
import { ConfigError, loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createTeiEmbedder } from "./embeddings/client.js";
import { EventHub } from "./events/listener.js";
import { createChromaIndex } from "./vectors/chroma.js";
import { MemoryIndexer } from "./vectors/indexer.js";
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
  // Memory search backends (plan 10). Optional: without them search is keyword-only.
  const memory =
    config.CHROMA_URL && config.EMBEDDINGS_URL
      ? {
          embedder: createTeiEmbedder({
            url: config.EMBEDDINGS_URL,
            model: config.EMBEDDINGS_MODEL,
            dim: config.EMBEDDINGS_DIM,
            queryPrefix: config.EMBEDDINGS_QUERY_PREFIX,
          }),
          index: createChromaIndex(config.CHROMA_URL),
          minSimilarity: config.MEMORY_MIN_SIMILARITY,
        }
      : {};
  let indexer: MemoryIndexer | null = null;
  if (memory.embedder && memory.index) {
    indexer = new MemoryIndexer(db, memory.embedder, memory.index, logger);
    events.onAny((e) => e.t === "memory.written" && indexer?.wake());
    indexer.start();
  } else {
    logger.warn("CHROMA_URL or EMBEDDINGS_URL not set: memory search is keyword-only and the map is unavailable");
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
