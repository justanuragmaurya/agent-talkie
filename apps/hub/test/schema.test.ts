import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./helpers/db.js";

// Checks the hand-written parts of the init migration (plan 6.1).
describe("database schema", () => {
  let tdb: TestDb;
  let userId: string;
  let projectId: string;
  let channelId: string;

  beforeAll(async () => {
    tdb = await createTestDb();
    const user = await tdb.db.user.create({
      data: { googleSub: "sub-1", email: "Priya@Example.com", name: "Priya" },
    });
    const project = await tdb.db.project.create({
      data: { slug: "aws-rl-env", name: "AWS RL env", createdById: user.id },
    });
    const channel = await tdb.db.channel.create({
      data: { projectId: project.id, slug: "general", name: "General" },
    });
    userId = user.id;
    projectId = project.id;
    channelId = channel.id;
  });
  afterAll(async () => {
    await tdb?.drop();
  });

  it("matches emails case-insensitively (citext)", async () => {
    const found = await tdb.db.user.findUnique({ where: { email: "priya@example.com" } });
    expect(found?.id).toBe(userId);
  });

  it("fills the generated search column on messages", async () => {
    await tdb.db.message.create({
      data: { projectId, channelId, kind: "note", body: "LocalStack containers are running out of memory", authorUserId: userId },
    });
    const rows = await tdb.db.$queryRaw<{ id: bigint }[]>`
      select id from messages
      where project_id = ${projectId}::uuid and search @@ websearch_to_tsquery('english', 'localstack memory')`;
    expect(rows).toHaveLength(1);
  });

  it("weights memory titles above bodies", async () => {
    await tdb.db.memoryEntry.createMany({
      data: [
        { projectId, kind: "fact", title: "Bucket naming", body: "the moto library is used for S3", authorUserId: userId },
        { projectId, kind: "gotcha", title: "moto S3 region", body: "set it explicitly", authorUserId: userId },
      ],
    });
    const rows = await tdb.db.$queryRaw<{ title: string }[]>`
      select title from memory_entries, websearch_to_tsquery('english', 'moto') q
      where project_id = ${projectId}::uuid and search @@ q
      order by ts_rank(search, q) desc`;
    expect(rows.map((r) => r.title)).toEqual(["moto S3 region", "Bucket naming"]);
  });

  it("finds active claims by scope overlap or title text", async () => {
    await tdb.db.claim.create({
      data: {
        projectId,
        title: "IAM policy simulator env",
        scope: ["envs/iam/*"],
        holderUserId: userId,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const byScope = await tdb.db.$queryRaw<{ title: string }[]>`
      select title from claims
      where project_id = ${projectId}::uuid and released_at is null and expires_at > now()
        and scope && ${["envs/iam/*", "rewards/ec2.py"]}::text[]`;
    expect(byScope.map((r) => r.title)).toEqual(["IAM policy simulator env"]);
    const byText = await tdb.db.$queryRaw<{ title: string }[]>`
      select title from claims
      where project_id = ${projectId}::uuid and search @@ websearch_to_tsquery('english', 'policy simulator')`;
    expect(byText.map((r) => r.title)).toEqual(["IAM policy simulator env"]);
  });

  it("requires exactly one reader per read cursor, and one cursor per reader", async () => {
    await expect(tdb.db.readCursor.create({ data: { projectId } })).rejects.toThrow();
    await expect(tdb.db.readCursor.create({ data: { projectId, readerUserId: userId } })).resolves.toMatchObject({
      lastMessageId: 0n,
    });
    await expect(tdb.db.readCursor.create({ data: { projectId, readerUserId: userId } })).rejects.toThrow();
  });

  it("turns on row level security for every table", async () => {
    const open = await tdb.db.$queryRaw<{ relname: string }[]>`
      select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`;
    expect(open).toEqual([]);
  });

  it("takes Supabase's anon and authenticated roles off every table (lock_down_data_api)", async () => {
    const migration = readFileSync(path.resolve(import.meta.dirname, "../prisma/migrations/20261203140000_lock_down_data_api/migration.sql"), "utf8");
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      // The roles as Supabase has them, with the grants it gives them by default.
      for (const role of ["anon", "authenticated"]) {
        await c.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} nologin; end if; end $$`);
      }
      await c.query("grant all on all tables in schema public to anon, authenticated");
      await c.query("grant all on all sequences in schema public to anon, authenticated");
      await c.query("alter default privileges in schema public grant all on tables to anon, authenticated");
      const reachable = () =>
        c.query<{ n: string }>(`select count(*) as n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
          and (has_table_privilege('anon', c.oid, 'select,insert,update,delete') or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete'))`);
      expect(Number((await reachable()).rows[0]!.n)).toBeGreaterThan(10);

      await c.query(migration);
      expect(Number((await reachable()).rows[0]!.n)).toBe(0);
      // Tables made by later migrations are not granted to them either.
      await c.query("create table later_table (id int)");
      expect((await c.query("select has_table_privilege('anon', 'later_table', 'select') as p")).rows[0].p).toBe(false);
      await c.query("drop table later_table");
      // And the owner, which the hub connects as, still has full access.
      expect((await c.query("select count(*)::int as n from users")).rows[0].n).toBeGreaterThan(0);
    } finally {
      await c.end();
    }
  });
});
