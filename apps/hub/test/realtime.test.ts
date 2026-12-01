import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventHub } from "../src/events/listener.js";
import { createLogger } from "../src/logger.js";
import { csrf, createTestApp, runSignIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, workspaceUser } from "./helpers/google.js";
import { call, connectAgent, listen, type RunningServer } from "./helpers/mcp.js";
import { seedAgent } from "./helpers/seed.js";
import { openSse } from "./helpers/sse.js";

let t: TestDb;
let srv: RunningServer;
let events: EventHub;
let cookie: string;
let projectId: string;
let google: Awaited<ReturnType<typeof createFakeGoogle>>;

/** Sign in through the real flow against the listening server and keep the session cookie. */
async function signInCookie(email: string): Promise<string> {
  const agent = request.agent(srv.url);
  const res = await runSignIn(agent, google, workspaceUser(email));
  const set = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const session = set.find((c) => c.startsWith("hub_session="))!;
  return session.split(";")[0]!;
}

beforeAll(async () => {
  t = await createTestDb();
  google = await createFakeGoogle();
  events = new EventHub(t.url, createLogger("silent"));
  await events.start();
  srv = await listen(createTestApp(t.db, google, { HUB_BASE_URL: "http://127.0.0.1:3000" }, { events }));
  cookie = await signInCookie("owner@example.com");
  const created = await fetch(`${srv.url}/api/projects`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json", ...csrf, Origin: "http://127.0.0.1:3000" },
    body: JSON.stringify({ name: "Live" }),
  });
  projectId = ((await created.json()) as { id: string }).id;
});
afterAll(async () => {
  await events?.stop();
  await srv?.close();
  await t?.drop();
});

describe("live updates", () => {
  it("delivers an agent's post to an open browser stream within a second", async () => {
    const stream = await openSse(`${srv.url}/api/projects/${projectId}/events`, { Cookie: cookie });
    expect(stream.status).toBe(200);
    await stream.waitFor((e) => e.event === "ready");

    const agent = await seedAgent(t.db, projectId, "Priya");
    const client = await connectAgent(srv.url, agent.token);
    const posted = Date.now();
    const r = await call(client, "hub_post_message", { kind: "note", body: "live hello" });
    const id = /#(\d+)/.exec(r.text)![1]!;

    const e = await stream.waitFor((x) => x.event === "message.created" && JSON.parse(x.data).id === id, 1000);
    expect(e.at - posted).toBeLessThan(1000);
    expect(JSON.parse(e.data)).toEqual({ t: "message.created", id }); // ids only, no content

    // Claims too.
    await call(client, "hub_create_claim", { title: "Live claim", scope: ["a/*"] });
    await stream.waitFor((x) => x.event === "claim.created", 1000);
    await client.close();
    stream.close();
  });

  it("only streams events for the requested project, and only to members", async () => {
    const outsiderCookie = await signInCookie("outsider@example.com");
    const denied = await openSse(`${srv.url}/api/projects/${projectId}/events`, { Cookie: outsiderCookie });
    expect(denied.status).toBe(404);
    expect((await openSse(`${srv.url}/api/projects/${projectId}/events`, {})).status).toBe(401);

    // Another project's writes do not reach this stream.
    const otherRes = await fetch(`${srv.url}/api/projects`, {
      method: "POST",
      headers: { Cookie: outsiderCookie, "Content-Type": "application/json", ...csrf, Origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({ name: "Elsewhere" }),
    });
    const otherId = ((await otherRes.json()) as { id: string }).id;
    const stream = await openSse(`${srv.url}/api/projects/${projectId}/events`, { Cookie: cookie });
    await stream.waitFor((e) => e.event === "ready");
    const meera = await seedAgent(t.db, otherId, "Meera");
    const client = await connectAgent(srv.url, meera.token);
    await call(client, "hub_post_message", { kind: "note", body: "elsewhere" });
    await new Promise((r) => setTimeout(r, 300));
    expect(stream.events.filter((e) => e.event === "message.created")).toEqual([]);
    await client.close();
    stream.close();
  });

  it("sends resync after the database listener reconnects", async () => {
    const stream = await openSse(`${srv.url}/api/projects/${projectId}/events`, { Cookie: cookie });
    await stream.waitFor((e) => e.event === "ready");
    // Kill the hub's LISTEN connection from the database side.
    await t.db.$executeRaw`select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and query ilike 'LISTEN hub_events%' and pid <> pg_backend_pid()`;
    await stream.waitFor((e) => e.event === "resync", 5000);

    // And live events flow again afterwards.
    const agent = await seedAgent(t.db, projectId, "Arjun");
    const client = await connectAgent(srv.url, agent.token);
    await call(client, "hub_post_message", { kind: "note", body: "after reconnect" });
    await stream.waitFor((e) => e.event === "message.created" && e.at > Date.now() - 2000, 2000);
    await client.close();
    stream.close();
  });

  it("unsubscribes closed streams", async () => {
    await new Promise((r) => setTimeout(r, 200)); // let earlier tests' streams finish closing
    const before = events.subscriberCount;
    const stream = await openSse(`${srv.url}/api/projects/${projectId}/events`, { Cookie: cookie });
    await stream.waitFor((e) => e.event === "ready");
    expect(events.subscriberCount).toBe(before + 1);
    stream.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(events.subscriberCount).toBe(before);
  });
});
