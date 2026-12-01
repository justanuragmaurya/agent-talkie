import { createApp } from "./app.js";
import { createGoogleAuth } from "./auth/google.js";
import { ConfigError, loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { EventHub } from "./events/listener.js";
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
  const app = createApp({ config, db, logger, google, events });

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
    server.close(() => {
      db.$disconnect().finally(() => process.exit(0));
    });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

void main();
