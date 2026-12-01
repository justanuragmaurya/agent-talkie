import { execFileSync } from "node:child_process";
import path from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { TestProject } from "vitest/node";

/** Must match the image in deploy/docker-compose*.yml. */
const POSTGRES_IMAGE = "postgres:18.1";
export const TEMPLATE_DB = "hub_template";

declare module "vitest" {
  export interface ProvidedContext {
    /** Connection URL for the container's maintenance database. */
    pgAdminUrl: string;
  }
}

/**
 * One Postgres container per test run. Migrations are applied once to a
 * template database; each test file clones it (see helpers/db.ts).
 */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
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
  return async () => {
    await container.stop();
  };
}
