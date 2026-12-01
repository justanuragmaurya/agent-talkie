import { execFileSync } from "node:child_process";
import path from "node:path";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { createDb, type Db } from "../../src/db/client.js";

/** Must match the image in deploy/docker-compose*.yml. */
export const POSTGRES_IMAGE = "postgres:18.1";

const hubRoot = path.resolve(import.meta.dirname, "../..");

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  url: string;
  db: Db;
  stop(): Promise<void>;
}

/** Start a throwaway Postgres and apply the real migrations with Prisma Migrate. */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  const url = container.getConnectionUri();
  execFileSync(path.join(hubRoot, "node_modules/.bin/prisma"), ["migrate", "deploy"], {
    cwd: hubRoot,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
  const db = createDb(url);
  return {
    container,
    url,
    db,
    async stop() {
      await db.$disconnect();
      await container.stop();
    },
  };
}
