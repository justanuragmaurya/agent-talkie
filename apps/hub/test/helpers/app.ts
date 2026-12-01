import { CSRF_HEADER } from "@repo/shared";
import type { Express } from "express";
import request, { type Response } from "supertest";
import { expect } from "vitest";
import { createApp } from "../../src/app.js";
import type { AgentTokenVerifier } from "../../src/auth/agentTokens.js";
import type { EventHub } from "../../src/events/listener.js";
import type { MemoryBackends } from "../../src/services/memory.js";
import { type Config, loadConfig } from "../../src/config.js";
import type { Db } from "../../src/db/client.js";
import { createLogger } from "../../src/logger.js";
import { CLIENT_ID, type FakeGoogle, type IdClaims } from "./google.js";

export const BASE_URL = "http://localhost:3000";

export function testConfig(databaseUrl: string, overrides: Record<string, string> = {}): Config {
  return loadConfig({
    HUB_BASE_URL: BASE_URL,
    DATABASE_URL: databaseUrl,
    WEB_DIST_DIR: "/nonexistent",
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: "secret",
    ALLOWED_GOOGLE_DOMAINS: "example.com",
    SESSION_SECRET: "x".repeat(32),
    ...overrides,
  });
}

export function createTestApp(
  db: Db,
  google: FakeGoogle,
  overrides: Record<string, string> = {},
  extra: { tokenVerifier?: AgentTokenVerifier; events?: EventHub; memory?: MemoryBackends } = {},
): Express {
  const config = testConfig("postgres://unused", overrides);
  return createApp({ config, db, google: google.google, logger: createLogger("silent"), ...extra });
}

export type Agent = ReturnType<typeof request.agent>;

/**
 * Run the browser side of the sign-in flow: /auth/google/start, then the
 * callback with a code for `claims`. The nonce is taken from Google's URL
 * unless `claims.nonce` overrides it. Returns the callback response.
 */
export async function runSignIn(
  agent: Agent,
  google: FakeGoogle,
  claims: IdClaims,
  opts: { returnTo?: string } = {},
): Promise<Response> {
  const start = await agent.get("/auth/google/start").query(opts.returnTo ? { returnTo: opts.returnTo } : {});
  expect(start.status).toBe(302);
  const authUrl = new URL(start.headers.location!);
  const code = await google.issueCode({ nonce: authUrl.searchParams.get("nonce")!, ...claims });
  return agent.get("/auth/google/callback").query({ code, state: authUrl.searchParams.get("state")! });
}

/** A signed-in agent (cookie jar) for `claims`. */
export async function signedIn(app: Express, google: FakeGoogle, claims: IdClaims): Promise<Agent> {
  const agent = request.agent(app);
  const res = await runSignIn(agent, google, claims);
  expect(res.headers.location).toBe("/");
  return agent;
}

/** Headers a browser on our origin sends with a mutating request. */
export const csrf = { Origin: BASE_URL, [CSRF_HEADER]: "1" };
