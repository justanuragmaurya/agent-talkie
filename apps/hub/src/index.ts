import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { createLogger } from "./logger.js";

function main(): void {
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
  const app = createApp({ config, db, logger });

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
    server.close(() => {
      db.$disconnect().finally(() => process.exit(0));
    });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main();
