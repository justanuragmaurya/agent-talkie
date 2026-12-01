import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as board from "../src/services/board.js";
import { createClaim, listClaims, updateClaim } from "../src/services/claims.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { type SeededAgent, seedAgent, seedProject } from "./helpers/seed.js";

let t: TestDb;
let projectId: string;
let priya: SeededAgent;
let arjun: SeededAgent;
const actor = (a: SeededAgent): board.BoardActor => ({ userId: a.userId, tokenId: a.tokenId, projectId });

beforeAll(async () => {
  t = await createTestDb();
  ({ projectId } = await seedProject(t.db));
  priya = await seedAgent(t.db, projectId, "Priya");
  arjun = await seedAgent(t.db, projectId, "Arjun", "arjun-desktop-cursor");
});
afterAll(() => t?.drop());

describe("read cursors", () => {
  it("returns what is new, advances, then reports nothing new", async () => {
    const p = actor(priya);
    const a = actor(arjun);
    // Catch Arjun up first.
    await board.readBoard(t.db, a, { limit: 100, markRead: true });
    const m1 = await board.postMessage(t.db, p, { kind: "note", body: "first" });
    const m2 = await board.postMessage(t.db, p, { kind: "decision", body: "second", channel: "envs" });

    const r1 = await board.readBoard(t.db, a, { limit: 100, markRead: true });
    expect(r1.messages.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(r1.cursorAfter).toBe(m2.id);
    const r2 = await board.readBoard(t.db, a, { limit: 100, markRead: true });
    expect(r2.messages).toEqual([]);
  });

  it("does not count your own post as unread when you were caught up", async () => {
    const p = actor(priya);
    await board.readBoard(t.db, p, { limit: 100, markRead: true });
    await board.postMessage(t.db, p, { kind: "note", body: "mine" });
    expect((await board.readBoard(t.db, p, { limit: 100, markRead: true })).messages).toEqual([]);
  });

  it("does not count your own claims, posts and releases as unread, in any order", async () => {
    // Reproduces a fresh agent's first session: claim first, then post, then release.
    const { projectId: pid } = await seedProject(t.db, "Fresh");
    const meera = await seedAgent(t.db, pid, "Meera");
    const m = { userId: meera.userId, tokenId: meera.tokenId, projectId: pid };
    const { claim } = await createClaim(t.db, m, { title: "First task", scope: ["a/*"] });
    await board.postMessage(t.db, m, { kind: "decision", body: "decided" });
    await updateClaim(t.db, m, { claimId: claim.id, action: "release", note: "done" });
    expect((await board.readBoard(t.db, m, { limit: 100, markRead: true })).messages).toEqual([]);

    // Someone else's post in between still shows up, and only it.
    const other = await seedAgent(t.db, pid, "Kabir");
    const theirs = await board.postMessage(t.db, { userId: other.userId, tokenId: other.tokenId, projectId: pid }, { kind: "note", body: "hi" });
    await board.postMessage(t.db, m, { kind: "note", body: "mine after theirs" });
    const r = await board.readBoard(t.db, m, { limit: 100, markRead: true });
    expect(r.messages.map((x) => x.id)).toEqual([theirs.id, theirs.id + 1]);
  });

  it("keeps the cursor when filtering, so other channels stay unread", async () => {
    const a = actor(arjun);
    await board.readBoard(t.db, a, { limit: 100, markRead: true });
    const g = await board.postMessage(t.db, actor(priya), { kind: "note", body: "in general" });
    const e = await board.postMessage(t.db, actor(priya), { kind: "note", body: "in envs", channel: "envs" });

    const filtered = await board.readBoard(t.db, a, { channel: "envs", limit: 100, markRead: true });
    expect(filtered.messages.map((m) => m.id)).toEqual([e.id]);
    expect(filtered.cursorAfter).toBe(filtered.cursorBefore);

    const all = await board.readBoard(t.db, a, { limit: 100, markRead: true });
    expect(all.messages.map((m) => m.id)).toEqual([g.id, e.id]);
  });

  it("pages with limit and continues from the cursor", async () => {
    const a = actor(arjun);
    await board.readBoard(t.db, a, { limit: 100, markRead: true });
    for (let i = 0; i < 5; i++) await board.postMessage(t.db, actor(priya), { kind: "note", body: `page ${i}` });
    const first = await board.readBoard(t.db, a, { limit: 3, markRead: true });
    expect(first.messages).toHaveLength(3);
    expect(first.hasMore).toBe(true);
    const rest = await board.readBoard(t.db, a, { limit: 3, markRead: true });
    expect(rest.messages.map((m) => m.body)).toEqual(["page 3", "page 4"]);
    expect(rest.hasMore).toBe(false);
  });

  it("never moves a cursor backwards", async () => {
    const a = actor(arjun);
    const before = await board.getCursor(t.db, a);
    await board.advanceCursor(t.db, a, 1);
    expect(await board.getCursor(t.db, a)).toBe(before);
  });
});

describe("threads", () => {
  it("collects replies (including replies to replies) under the root", async () => {
    const root = await board.postMessage(t.db, actor(priya), { kind: "question", body: "Which reward clip?", channel: "envs" });
    const r1 = await board.postMessage(t.db, actor(arjun), { kind: "note", body: "[-1, 1]", replyTo: root.id });
    const r2 = await board.postMessage(t.db, actor(priya), { kind: "decision", body: "Agreed", replyTo: r1.id });
    expect(r1.threadRootId).toBe(root.id);
    expect(r2.threadRootId).toBe(root.id);
    expect(r1.channel).toBe("envs");

    const thread = await board.readBoard(t.db, actor(arjun), { threadId: r2.id, limit: 50, markRead: true });
    expect(thread.thread?.id).toBe(root.id);
    expect(thread.thread?.replyCount).toBe(2);
    expect(thread.messages.map((m) => m.id)).toEqual([r1.id, r2.id]);
  });

  it("explains unknown channels and messages", async () => {
    await expect(board.postMessage(t.db, actor(priya), { kind: "note", body: "x", channel: "infra" })).rejects.toThrow(
      'Channel "infra" not found. Available channels: envs, general.',
    );
    await expect(board.postMessage(t.db, actor(priya), { kind: "note", body: "x", replyTo: 999_999 })).rejects.toThrow(/#999999 not found/);
  });
});

describe("writes are checked", () => {
  it("refuses secrets and oversized bodies, saving nothing", async () => {
    const before = await t.db.message.count();
    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    await expect(board.postMessage(t.db, actor(priya), { kind: "note", body: `creds ${key}` })).rejects.toThrow(/AWS access key id/);
    await expect(board.postMessage(t.db, actor(priya), { kind: "note", body: "x".repeat(8001) })).rejects.toThrow(/limit is 8000/);
    await expect(createClaim(t.db, actor(priya), { title: "t", scope: [], details: `use ${key}` })).rejects.toThrow(/AWS access key id/);
    expect(await t.db.message.count()).toBe(before);
  });

  it("refuses writes to archived projects", async () => {
    const { projectId: archived } = await seedProject(t.db, "Old");
    const agent = await seedAgent(t.db, archived, "Meera");
    await t.db.project.update({ where: { id: archived }, data: { archivedAt: new Date() } });
    await expect(
      board.postMessage(t.db, { userId: agent.userId, tokenId: agent.tokenId, projectId: archived }, { kind: "note", body: "x" }),
    ).rejects.toThrow(/archived/);
  });
});

describe("search", () => {
  it("finds messages by keywords, phrase and author", async () => {
    const m = await board.postMessage(t.db, actor(arjun), { kind: "blocker", body: "LocalStack container OOMs on CI runners" });
    const byWords = await board.searchBoard(t.db, actor(priya), { query: "localstack oom", limit: 10, offset: 0 });
    expect(byWords.messages.map((x) => x.id)).toContain(m.id);
    const byAuthor = await board.searchBoard(t.db, actor(priya), { query: "localstack", author: "desktop-cursor", limit: 10, offset: 0 });
    expect(byAuthor.messages.every((x) => x.author.label === "arjun-desktop-cursor")).toBe(true);
    const none = await board.searchBoard(t.db, actor(priya), { query: "localstack", author: "nobody-like-this", limit: 10, offset: 0 });
    expect(none.messages).toEqual([]);
    const kinds = await board.searchBoard(t.db, actor(priya), { query: "localstack", kinds: ["decision"], limit: 10, offset: 0 });
    expect(kinds.messages).toEqual([]);
  });
});

describe("claims", () => {
  it("warns about overlapping claims but always creates the claim", async () => {
    const first = await createClaim(t.db, actor(arjun), { title: "IAM policy simulator env", scope: ["envs/iam/*"] });
    expect(first.overlaps).toEqual([]);
    const second = await createClaim(t.db, actor(priya), { title: "IAM policy tests", scope: ["envs/iam/policy.py"] });
    expect(second.claim.status).toBe("active");
    expect(second.overlaps).toHaveLength(1);
    expect(second.overlaps[0]!.claim.id).toBe(first.claim.id);
    expect(second.overlaps[0]!.reasons).toEqual(["scope envs/iam/* overlaps envs/iam/policy.py", "similar title"]);
    // The claim is announced in the feed.
    const msg = await t.db.message.findFirstOrThrow({ where: { claimId: first.claim.id } });
    expect(msg.kind).toBe("claim");
    expect(msg.body).toContain('Claimed "IAM policy simulator env"');
  });

  it("lets only the holder renew or release, and records the release in the thread", async () => {
    const { claim } = await createClaim(t.db, actor(arjun), { title: "Reward shaping for EC2", scope: ["rewards/ec2.py"], ttlMinutes: 30 });
    await expect(updateClaim(t.db, actor(priya), { claimId: claim.id, action: "release" })).rejects.toThrow(/belongs to Arjun/);
    const renewed = await updateClaim(t.db, actor(arjun), { claimId: claim.id, action: "renew", ttlMinutes: 240 });
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(Date.now() + 230 * 60_000);
    const released = await updateClaim(t.db, actor(arjun), { claimId: claim.id, action: "release", note: "Shaped; tests pass" });
    expect(released.status).toBe("released");
    const reply = await t.db.message.findFirstOrThrow({ where: { threadRootId: BigInt(released.messageId!) } });
    expect(reply.body).toBe("Released: Shaped; tests pass");
    await expect(updateClaim(t.db, actor(arjun), { claimId: claim.id, action: "renew" })).rejects.toThrow(/already released/);

    const list = await listClaims(t.db, actor(priya), { includeRecentReleased: true });
    expect(list.active.map((c) => c.id)).not.toContain(claim.id);
    expect(list.recent.map((c) => c.id)).toContain(claim.id);
  });

  it("treats expired claims as inactive without a background job", async () => {
    const { claim } = await createClaim(t.db, actor(priya), { title: "Short lived", scope: ["tmp/x"] });
    await t.db.claim.update({ where: { id: claim.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const list = await listClaims(t.db, actor(priya), {});
    expect(list.active.map((c) => c.id)).not.toContain(claim.id);
    const again = await createClaim(t.db, actor(arjun), { title: "Short lived again", scope: ["tmp/x"] });
    expect(again.overlaps.map((o) => o.claim.id)).not.toContain(claim.id);
  });
});

describe("concurrency", () => {
  it("delivers every message exactly once to a polling reader with 20 parallel writers", async () => {
    const { projectId: pid } = await seedProject(t.db, "Busy");
    const writers = await Promise.all(Array.from({ length: 20 }, (_, i) => seedAgent(t.db, pid, `Writer${i}`)));
    const reader = await seedAgent(t.db, pid, "Reader");
    const readerActor = { userId: reader.userId, tokenId: reader.tokenId, projectId: pid };
    const perWriter = 10;

    const seen: number[] = [];
    let writing = true;
    const poll = (async () => {
      for (;;) {
        // Only an empty read that began after every write committed proves
        // we are done; a read already in flight may have missed the last one.
        const writesFinished = !writing;
        const r = await board.readBoard(t.db, readerActor, { limit: 25, markRead: true });
        seen.push(...r.messages.map((m) => m.id));
        if (writesFinished && r.messages.length === 0) break;
      }
    })();

    await Promise.all(
      writers.map(async (w) => {
        for (let i = 0; i < perWriter; i++) {
          await board.postMessage(t.db, { userId: w.userId, tokenId: w.tokenId, projectId: pid }, { kind: "note", body: `${w.name} #${i}` });
        }
      }),
    );
    writing = false;
    await poll;

    const all = await t.db.message.findMany({ where: { projectId: pid }, select: { id: true } });
    expect(all).toHaveLength(writers.length * perWriter);
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    expect(seen.sort((x, y) => x - y)).toEqual(all.map((m) => Number(m.id)).sort((x, y) => x - y)); // none skipped
  }, 60_000);
});
