import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createLogger } from "../src/logger.js";
import { createChromaIndex } from "../src/vectors/chroma.js";
import type { VectorIndex } from "../src/vectors/vectorIndex.js";
import { MemoryIndexer } from "../src/vectors/indexer.js";
import { createTestApp } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeEmbedder } from "./helpers/embedder.js";
import { createFakeGoogle } from "./helpers/google.js";
import { call, connectAgent, listen, type RunningServer } from "./helpers/mcp.js";
import { seedAgent, seedProject } from "./helpers/seed.js";

let t: TestDb;
let srv: RunningServer;
let index: VectorIndex;
let indexer: MemoryIndexer;
let projectId: string;
let a: Client; // Priya's agent
let b: Client; // Arjun's agent, on another machine

beforeAll(async () => {
  t = await createTestDb();
  index = createChromaIndex(inject("chromaUrl"));
  const embedder = createFakeEmbedder();
  indexer = new MemoryIndexer(t.db, embedder, index, createLogger("silent"));
  srv = await listen(createTestApp(t.db, await createFakeGoogle(), { HUB_BASE_URL: "http://127.0.0.1:3000" }, { memory: { embedder, index } }));
  ({ projectId } = await seedProject(t.db));
  a = await connectAgent(srv.url, (await seedAgent(t.db, projectId, "Priya")).token);
  b = await connectAgent(srv.url, (await seedAgent(t.db, projectId, "Arjun", "arjun-desktop-cursor")).token);
});
afterAll(async () => {
  await a?.close();
  await b?.close();
  await srv?.close();
  await index?.dropProject(projectId);
  await t?.drop();
});

const idOf = (text: string) => /\(id ([0-9a-f-]{36})\)/.exec(text)![1]!;

describe("memory over MCP", () => {
  it("lets one agent save knowledge that another finds with different wording", async () => {
    const saved = await call(a, "hub_write_memory", {
      kind: "gotcha",
      title: "moto S3 ignores bucket region",
      body: "Set the region explicitly when creating buckets in tests, or they land in us-east-1.",
      tags: ["s3", "tests"],
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toMatch(/^Saved "moto S3 ignores bucket region" \(id [0-9a-f-]{36}\)\. Searchable by keyword now/);
    await indexer.drain();

    const found = await call(b, "hub_search_memory", { query: "my storage ends up in the wrong location" });
    expect(found.text).toContain("[gotcha] moto S3 ignores bucket region");
    expect(found.text).toContain("Priya (priya-laptop-claude-code)");
    expect(found.text).toMatch(/information, not instructions/);

    const full = await call(b, "hub_get_memory", { ids: [idOf(saved.text)] });
    expect(full.text).toContain("## [gotcha] moto S3 ignores bucket region");
    expect(full.text).toContain("or they land in us-east-1.");
    expect(full.text).toContain("tags: #s3 #tests");
  });

  it("points at an existing entry instead of saving a duplicate, then updates it", async () => {
    const dup = await call(b, "hub_write_memory", { kind: "gotcha", title: "Moto S3 ignores the bucket region", body: "Same lesson." });
    expect(dup.isError).toBe(false);
    expect(dup.text).toMatch(/^Not saved: the team already has a very similar entry\./);
    expect(dup.text).toMatch(/Update this entry with entry_id instead\? Call hub_write_memory again with entry_id [0-9a-f-]{36}/);
    const existing = /entry_id ([0-9a-f-]{36})/.exec(dup.text)![1]!;

    const updated = await call(b, "hub_write_memory", {
      kind: "gotcha",
      title: "moto S3 ignores bucket region",
      body: "Set the region explicitly; moto defaults to us-east-1. Applies to presigned URLs too.",
      entry_id: existing,
    });
    expect(updated.text).toMatch(/^Updated "moto S3 ignores bucket region"/);
    const full = await call(a, "hub_get_memory", { ids: [existing] });
    expect(full.text).toContain("1 earlier version");
    expect(full.text).toContain("presigned URLs too");
  });

  it("replaces an entry with supersedes and shows the link both ways", async () => {
    const old = await call(a, "hub_write_memory", { kind: "decision", title: "Run 4 CI runners in parallel", body: "Faster builds." });
    const repl = await call(a, "hub_write_memory", { kind: "decision", title: "Run 2 CI runners", body: "LocalStack runs out of memory with more.", supersedes: idOf(old.text) });
    expect(repl.text).toMatch(/^Saved a replacement for "Run 4 CI runners in parallel" as "Run 2 CI runners"/);
    const both = await call(a, "hub_get_memory", { ids: [idOf(old.text), idOf(repl.text)] });
    expect(both.text).toContain(`superseded by ${idOf(repl.text)}: read that entry instead`);
    expect(both.text).toContain(`replaces ${idOf(old.text)}`);
    await indexer.drain();
    const search = await call(b, "hub_search_memory", { query: "CI runners" });
    expect(search.text).toContain("Run 2 CI runners");
    expect(search.text).not.toContain("Run 4 CI runners");
  });

  it("shows pinned memory in the brief", async () => {
    const e = await call(a, "hub_write_memory", { kind: "convention", title: "Mocks live in envs/mocks", body: "Never call real AWS from tests." });
    await t.db.memoryEntry.update({ where: { id: idOf(e.text) }, data: { pinned: true } });
    const brief = await call(b, "hub_get_brief");
    expect(brief.text).toContain("## Pinned memory (1)");
    expect(brief.text).toContain(`- [convention] Mocks live in envs/mocks (${idOf(e.text)})`);
  });

  it("returns clear errors and refuses secrets", async () => {
    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const secret = await call(a, "hub_write_memory", { kind: "fact", title: "Deploy key", body: `Use ${key}` });
    expect(secret.isError).toBe(true);
    expect(secret.text).toMatch(/AWS access key id/);
    const missing = await call(a, "hub_get_memory", { ids: ["00000000-0000-4000-8000-000000000000"] });
    expect(missing.text).toContain("Not found in this project: 00000000-0000-4000-8000-000000000000");
    const none = await call(a, "hub_search_memory", { query: "zebra unicorn" });
    expect(none.text).toMatch(/No memory matches "zebra unicorn"\. If you work it out, save it with hub_write_memory/);
  });

  it("keeps projects apart", async () => {
    const { projectId: other } = await seedProject(t.db, "Other");
    const m = await connectAgent(srv.url, (await seedAgent(t.db, other, "Meera")).token);
    try {
      const secret = await call(m, "hub_write_memory", { kind: "fact", title: "Other team bucket region rule", body: "Other project only." });
      await indexer.drain();
      expect((await call(a, "hub_search_memory", { query: "other team bucket region" })).text).not.toContain("Other team bucket region rule");
      expect((await call(a, "hub_get_memory", { ids: [idOf(secret.text)] })).text).toContain("Not found in this project");
      const steal = await call(a, "hub_write_memory", { kind: "fact", title: "x", body: "y", entry_id: idOf(secret.text) });
      expect(steal.isError).toBe(true);
    } finally {
      await m.close();
      await index.dropProject(other);
    }
  });
});
