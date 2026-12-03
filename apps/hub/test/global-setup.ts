import { execFileSync } from "node:child_process";
import path from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, Wait } from "testcontainers";
import pg from "pg";
import type { TestProject } from "vitest/node";

/** Must match the image in deploy/docker-compose*.yml. */
const POSTGRES_IMAGE = "pgvector/pgvector:0.8.7-pg18-trixie@sha256:ab49524d18df7200b74ac9a475e1db6297fc1eb57da4c214c63d10ecc4b754fa";
const CHROMA_IMAGE = "chromadb/chroma:1.5.9";
export const TEMPLATE_DB = "hub_template";

declare module "vitest" {
  export interface ProvidedContext {
    /** Connection URL for the container's maintenance database. */
    pgAdminUrl: string;
    /** A real Chroma server for the run (vector index tests). */
    chromaUrl: string;
  }
}

/**
 * One Postgres container per test run. Migrations are applied once to a
 * template database; each test file clones it (see helpers/db.ts).
 */
export default async function setup(project: TestProject) {
  const [container, chroma] = await Promise.all([
    new PostgreSqlContainer(POSTGRES_IMAGE).start(),
    new GenericContainer(CHROMA_IMAGE).withExposedPorts(8000).withWaitStrategy(Wait.forHttp("/api/v2/heartbeat", 8000)).start(),
  ]);
  const adminUrl = container.getConnectionUri();

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${TEMPLATE_DB}`);
  await admin.end();

  const templateUrl = new URL(adminUrl);
  templateUrl.pathname = `/${TEMPLATE_DB}`;
  const hubRoot = path.resolve(import.meta.dirname, "..");
  execFileSync(path.join(hubRoot, "node_modules/.bin/prisma"), ["migrate", "deploy"], {
    cwd: hubRoot,
    env: { ...process.env, DATABASE_URL: templateUrl.toString() },
    stdio: "pipe",
  });

  project.provide("pgAdminUrl", adminUrl);
  project.provide("chromaUrl", `http://${chroma.getHost()}:${chroma.getMappedPort(8000)}`);
  return async () => {
    await Promise.all([container.stop(), chroma.stop()]);
  };
}
