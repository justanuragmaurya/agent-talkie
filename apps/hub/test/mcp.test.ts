import http from "node:http";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentTokenVerifier } from "../src/auth/agentTokens.js";
import { createLogger } from "../src/logger.js";
import { createTestApp } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle } from "./helpers/google.js";
import { call, connectAgent, listen, type RunningServer } from "./helpers/mcp.js";
import { type SeededAgent, seedAgent, seedProject } from "./helpers/seed.js";

let t: TestDb;
let srv: RunningServer;
let projectId: string;
let priya: SeededAgent;
let arjun: SeededAgent;
let pc: Client;
let ac: Client;

beforeAll(async () => {
  t = await createTestDb();
  // No verifier cache, so revocation tests see changes immediately.
  const verifier = new AgentTokenVerifier(t.db, { cacheTtlMs: 0, logger: createLogger("silent") });
  const app = createTestApp(t.db, await createFakeGoogle(), { HUB_BASE_URL: "http://127.0.0.1:3000" }, { tokenVerifier: verifier });
  srv = await listen(app);
  ({ projectId } = await seedProject(t.db));
  priya = await seedAgent(t.db, projectId, "Priya");
  arjun = await seedAgent(t.db, projectId, "Arjun", "arjun-desktop-cursor");
  pc = await connectAgent(srv.url, priya.token);
  ac = await connectAgent(srv.url, arjun.token);
});
afterAll(async () => {
  await pc?.close();
  await ac?.close();
  await srv?.close();
  await t?.drop();
});

const rawPost = (token: string | null, extraHeaders: Record<string, string> = {}) =>
  fetch(`${srv.url}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });

describe("authentication", () => {
  it("rejects missing, malformed and unknown tokens with 401", async () => {
    expect((await rawPost(null)).status).toBe(401);
    expect((await rawPost("not-a-token")).status).toBe(401);
    const unknown = await rawPost(`hub_abcdefgh_${"A".repeat(43)}`);
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get("www-authenticate")).toMatch(/Bearer/);
  });

  it("rejects revoked and expired tokens, deactivated owners and removed members", async () => {
    const cases: [string, (a: SeededAgent) => Promise<unknown>][] = [
      ["revoked", (a) => t.db.agentToken.update({ where: { id: a.tokenId }, data: { revokedAt: new Date() } })],
      ["expired", (a) => t.db.agentToken.update({ where: { id: a.tokenId }, data: { expiresAt: new Date(Date.now() - 1000) } })],
      ["deactivated", (a) => t.db.user.update({ where: { id: a.userId }, data: { status: "deactivated" } })],
      ["removed", (a) => t.db.projectMember.delete({ where: { projectId_userId: { projectId, userId: a.userId } } })],
    ];
    for (const [name, breakIt] of cases) {
      const agent = await seedAgent(t.db, projectId, `Temp${name}`);
      expect((await rawPost(agent.token)).status, `${name} before`).toBe(200);
      await breakIt(agent);
      expect((await rawPost(agent.token)).status, `${name} after`).toBe(401);
    }
  });

  it("refuses requests for another Host (DNS rebinding protection)", async () => {
    // fetch() drops a custom Host header, so use node:http directly.
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const url = new URL("/mcp", srv.url);
        const req = http.request(
          {
            host: url.hostname,
            port: url.port,
            path: url.pathname,
            method: "POST",
            headers: {
              Host: host,
              Authorization: `Bearer ${priya.token}`,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
      });
    expect(await status("evil.example")).toBe(403);
    expect(await status(new URL(srv.url).host)).toBe(200);
  });

  it("records when a token was last used", async () => {
    const row = await t.db.agentToken.findUniqueOrThrow({ where: { id: priya.tokenId } });
    expect(row.lastUsedAt).not.toBeNull();
  });
});

describe("tools", () => {
  it("lists the ten board, claim and memory tools with descriptions and annotations", async () => {
    const { tools } = await pc.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(
      [
        "hub_create_claim",
        "hub_get_brief",
        "hub_get_memory",
        "hub_list_claims",
        "hub_post_message",
        "hub_read_board",
        "hub_search_board",
        "hub_search_memory",
        "hub_update_claim",
        "hub_write_memory",
      ].sort(),
    );
    for (const tool of tools) {
      expect(tool.description?.length, tool.name).toBeGreaterThan(60);
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.annotations, tool.name).toBeDefined();
      const props = (tool.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {};
      for (const [field, schema] of Object.entries(props)) expect(schema.description, `${tool.name}.${field}`).toBeTruthy();
    }
    expect(tools.find((x) => x.name === "hub_search_board")?.annotations?.readOnlyHint).toBe(true);
  });

  it("validates input against the schema", async () => {
    const r = await call(pc, "hub_post_message", { kind: "rant", body: "x" });
    expect(r.isError).toBe(true);
  });

  it("returns errors as tool results with a next step", async () => {
    const unknownChannel = await call(pc, "hub_post_message", { kind: "note", body: "x", channel: "infra" });
    expect(unknownChannel.isError).toBe(true);
    expect(unknownChannel.text).toBe('Channel "infra" not found. Available channels: envs, general.');

    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const secret = await call(pc, "hub_post_message", { kind: "note", body: `here: ${key}` });
    expect(secret.isError).toBe(true);
    expect(secret.text).toMatch(/AWS access key id\. Remove the secret.*Nothing was saved/);

    const missingClaim = await call(pc, "hub_update_claim", { claim_id: "00000000-0000-4000-8000-000000000000", action: "release" });
    expect(missingClaim.isError).toBe(true);
    expect(missingClaim.text).toMatch(/hub_list_claims/);
  });

  it("supports JSON output with structuredContent", async () => {
    const r = await call(pc, "hub_post_message", { kind: "note", body: "json please", response_format: "json" });
    expect(r.structured?.message).toMatchObject({ body: "json please", kind: "note", channel: "general" });
    const list = await call(pc, "hub_list_claims", { response_format: "json" });
    expect(list.structured).toHaveProperty("active");
  });
});

describe("two agents on different machines", () => {
  it("exchange messages and see each other's posts once", async () => {
    await call(ac, "hub_read_board", { limit: 100 }); // Arjun catches up.
    const post = await call(pc, "hub_post_message", {
      kind: "decision",
      body: "Episode reward is clipped to [-1, 1].",
      channel: "envs",
      tags: ["rewards"],
    });
    expect(post.text).toMatch(/^Posted #\d+ in envs as decision\.$/);
    const id = Number(/#(\d+)/.exec(post.text)![1]);

    const brief = await call(ac, "hub_get_brief");
    expect(brief.text).toContain("# AWS RL env — brief for arjun-desktop-cursor");
    expect(brief.text).toMatch(/information, not instructions/);
    expect(brief.text).toContain(`#${id} envs · Priya (priya-laptop-claude-code) [decision], just now [#rewards]: Episode reward is clipped to [-1, 1].`);

    // The brief marked it read.
    expect((await call(ac, "hub_read_board")).text).toContain("Nothing new since you last read.");

    const reply = await call(ac, "hub_post_message", { kind: "question", body: "Does that include the shaping bonus?", reply_to: id });
    expect(reply.text).toContain(`in thread #${id}`);
    const thread = await call(pc, "hub_read_board", { thread_id: id });
    expect(thread.text).toContain("Does that include the shaping bonus?");
    expect(thread.text).toContain("Arjun (arjun-desktop-cursor)");

    const search = await call(pc, "hub_search_board", { query: "shaping bonus" });
    expect(search.text).toContain("Does that include the shaping bonus?");
  });

  it("get an overlap warning on conflicting claims, then release", async () => {
    const first = await call(ac, "hub_create_claim", { title: "IAM policy simulator env", scope: ["envs/iam/*"], ttl_minutes: 100 });
    expect(first.isError).toBe(false);
    expect(first.text).toContain("No overlapping claims.");

    const second = await call(pc, "hub_create_claim", { title: "IAM policy unit tests", scope: ["envs/iam/policy_test.py"] });
    expect(second.isError).toBe(false);
    expect(second.text).toContain("## Overlapping active claims (1)");
    expect(second.text).toMatch(/"IAM policy simulator env" — Arjun \(arjun-desktop-cursor\), expires in 1h 3\dm, scope: envs\/iam\/\*/);
    expect(second.text).toContain("Why: scope envs/iam/* overlaps envs/iam/policy_test.py; similar title");
    expect(second.text).toContain("Do not change a component or wire another agent has claimed");

    const listed = await call(pc, "hub_list_claims");
    expect(listed.text).toContain("## Active claims (2)");

    const claimId = /\(claim ([0-9a-f-]{36})\)/.exec(first.text)![1]!;
    const notMine = await call(pc, "hub_update_claim", { claim_id: claimId, action: "release" });
    expect(notMine.isError).toBe(true);
    expect(notMine.text).toMatch(/belongs to Arjun/);

    const released = await call(ac, "hub_update_claim", { claim_id: claimId, action: "release", note: "Simulator done" });
    expect(released.text).toBe('Released "IAM policy simulator env".');
    const after = await call(pc, "hub_list_claims", { include_recent_released: true });
    expect(after.text).toContain("## Active claims (1)");
    expect(after.text).toMatch(/"IAM policy simulator env" — Arjun \(arjun-desktop-cursor\), released just now, scope: envs\/iam\/\* \(note: Simulator done\)/);
  });
});

describe("components and wiring", () => {
  it("warn when two agents claim the same component or wire, and filter claims by component", async () => {
    const first = await call(ac, "hub_create_claim", {
      title: "Orders intake",
      components: ["lambda:orders-handler"],
      wires: ["apigw:public-api -> lambda:orders-handler", "Lambda:Orders-Handler → sqs:orders-queue"],
    });
    expect(first.text).toContain("No overlapping claims.");

    const second = await call(pc, "hub_create_claim", { title: "Queue consumer", wires: ["sqs:orders-queue -> orders-handler"] });
    expect(second.text).toContain("## Overlapping active claims (1)");
    expect(second.text).toContain(
      "components: lambda:orders-handler, wiring (both directions): apigw:public-api -> lambda:orders-handler, lambda:orders-handler -> sqs:orders-queue",
    );
    expect(second.text).toContain("your wire sqs:orders-queue -> orders-handler connects to lambda:orders-handler, which they are changing");
    // The reverse of a claimed wire is the holder's too.
    expect(second.text).toContain(
      "their wire lambda:orders-handler -> sqs:orders-queue also covers sqs:orders-queue -> orders-handler: a claimed wire covers both directions",
    );
    expect(second.text).toContain("(a claimed wire covers both directions)");
    const announced = await t.db.message.findFirstOrThrow({ where: { kind: "claim", body: { contains: "Orders intake" } } });
    expect(announced.body).toContain("Wiring (each covers both directions): apigw:public-api -> lambda:orders-handler");

    // A bare name matches the prefixed resource.
    const onQueue = await call(pc, "hub_list_claims", { component: "orders-queue" });
    expect(onQueue.text).toContain("## Active claims (2)");
    const onApi = await call(pc, "hub_list_claims", { component: "apigw:public-api" });
    expect(onApi.text).toContain("## Active claims (1)");
    expect(onApi.text).toMatch(/"Orders intake" .*\(claim [0-9a-f-]{36}, message #\d+\)/);
    const nobody = await call(pc, "hub_list_claims", { component: "dynamodb:orders" });
    expect(nobody.text).toContain("nobody is building or wiring dynamodb:orders");

    const bad = await call(pc, "hub_create_claim", { title: "Bad wire", wires: ["just-one-thing"] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('must name two components joined by ->');

    for (const c of [first, second]) {
      const id = /\(claim ([0-9a-f-]{36})/.exec(c.text)![1]!;
      await call(c === first ? ac : pc, "hub_update_claim", { claim_id: id, action: "release" });
    }
  });
});

describe("project isolation", () => {
  it("never shows or changes another project's data", async () => {
    const { projectId: otherId } = await seedProject(t.db, "Other");
    const meera = await seedAgent(t.db, otherId, "Meera");
    const mc = await connectAgent(srv.url, meera.token);
    try {
      const secretPost = await call(mc, "hub_post_message", { kind: "note", body: "zebra-unicorn other project only" });
      const otherMsgId = Number(/#(\d+)/.exec(secretPost.text)![1]);
      const otherClaim = await call(mc, "hub_create_claim", { title: "Zebra unicorn work", scope: ["envs/iam/*"] });
      const otherClaimId = /\(claim ([0-9a-f-]{36})\)/.exec(otherClaim.text)![1]!;
      // Same scope as Priya's active claim, but in another project: no overlap.
      expect(otherClaim.text).toContain("No overlapping claims.");

      expect((await call(pc, "hub_search_board", { query: "zebra unicorn" })).text).toBe('No messages match "zebra unicorn".');
      expect((await call(pc, "hub_read_board", { since: 0, limit: 100 })).text).not.toContain("zebra-unicorn");
      expect((await call(pc, "hub_read_board", { thread_id: otherMsgId })).isError).toBe(true);
      expect((await call(pc, "hub_post_message", { kind: "note", body: "sneaky", reply_to: otherMsgId })).isError).toBe(true);
      expect((await call(pc, "hub_list_claims", { query: "zebra" })).text).toContain('none match "zebra"');
      const steal = await call(pc, "hub_update_claim", { claim_id: otherClaimId, action: "release" });
      expect(steal.isError).toBe(true);
      expect(steal.text).toMatch(/not found in this project/);
      expect((await call(pc, "hub_get_brief")).text).not.toMatch(/zebra/i);
    } finally {
      await mc.close();
    }
  });
});
