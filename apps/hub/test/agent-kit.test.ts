import { readFileSync } from "node:fs";
import { CLAUDE_MD_BLOCK, CLAUDE_MD_PATH, SKILL_PATH, TALKIE_SKILL } from "@repo/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, type FakeGoogle } from "./helpers/google.js";

describe("agent kit", () => {
  let t: TestDb;
  let google: FakeGoogle;
  beforeAll(async () => {
    t = await createTestDb();
    google = await createFakeGoogle();
  });
  afterAll(() => t?.drop());

  it("serves the skill and the CLAUDE.md block without signing in", async () => {
    const app = createTestApp(t.db, google);
    const skill = await request(app).get(SKILL_PATH);
    expect(skill.status).toBe(200);
    expect(skill.type).toBe("text/markdown");
    expect(skill.text).toBe(`${TALKIE_SKILL.trimEnd()}\n`);
    const block = await request(app).get(CLAUDE_MD_PATH);
    expect(block.text).toBe(`\n${CLAUDE_MD_BLOCK}\n`);
  });

  it("has frontmatter Claude Code can load, named like the CLAUDE.md block says", () => {
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(TALKIE_SKILL);
    expect(front?.[1]).toBe("talkie");
    expect(front![2]!.length).toBeLessThan(1024);
    expect(CLAUDE_MD_BLOCK).toContain("load the `talkie` skill");
  });

  it("only names tools and parameters the MCP server has", () => {
    const server = readFileSync(new URL("../src/mcp/server.ts", import.meta.url), "utf8");
    const tools = new Set([...server.matchAll(/registerTool\(\s*"(hub_\w+)"/g)].map((m) => m[1]));
    const named = new Set([...`${TALKIE_SKILL}\n${CLAUDE_MD_BLOCK}`.matchAll(/hub_\w+/g)].map((m) => m[0]));
    expect([...named].filter((n) => !tools.has(n))).toEqual([]);
    for (const param of ["component", "components", "wires", "reply_to", "scope", "kind", "note", "action"]) {
      expect(server).toMatch(new RegExp(`\\b${param}: (z|PostKind)`));
    }
  });
});
