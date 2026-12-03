import { LIMITS, type MemoryKind, type MemoryStatus } from "@repo/shared";
import type { Db, DbOrTx } from "../db/client.js";
import { type Embedder, entryText } from "../embeddings/client.js";
import { HubError, badRequest, notFound } from "../errors.js";
import { notify } from "../events/notify.js";
import { Prisma } from "../generated/prisma/client.js";
import { assertNoSecrets, cleanList } from "../safety/guard.js";
import type { VectorIndex } from "../vectors/vectorIndex.js";
import { type BoardActor, assertProjectWritable } from "./board.js";

/** Optional search backends; without them search is keyword-only (plan 10.4). */
export interface MemoryBackends {
  embedder?: Embedder | null;
  index?: VectorIndex | null;
  /**
   * Vector matches below this cosine similarity are dropped. Nearest-neighbour
   * search always returns something, so without a floor every query would pull
   * in unrelated entries. 0.6 suits bge-small-en-v1.5 (related text measured
   * about 0.7, unrelated 0.4 to 0.5). MEMORY_MIN_SIMILARITY overrides it.
   */
  minSimilarity?: number;
}

export const DEFAULT_MIN_SIMILARITY = 0.6;

export interface MemoryView {
  id: string;
  kind: MemoryKind;
  title: string;
  body: string;
  tags: string[];
  status: MemoryStatus;
  pinned: boolean;
  verifiedBy: { userId: string; name: string } | null;
  author: { userId: string; name: string; avatarUrl: string | null; tokenId: string | null; label: string | null };
  supersedesId: string | null;
  supersededById: string | null;
  sourceMessageId: number | null;
  createdAt: Date;
  updatedAt: Date;
  /** False while the entry waits for the indexer (searchable by keyword only). */
  indexed: boolean;
  revisionCount: number;
}

const memoryInclude = {
  authorUser: { select: { name: true, avatarUrl: true } },
  authorToken: { select: { label: true } },
  verifiedBy: { select: { id: true, name: true } },
  supersededBy: { select: { id: true }, take: 1, orderBy: { createdAt: "desc" } },
  _count: { select: { revisions: true } },
} satisfies Prisma.MemoryEntryInclude;

type MemoryRow = Prisma.MemoryEntryGetPayload<{ include: typeof memoryInclude }>;

function toView(e: MemoryRow): MemoryView {
  return {
    id: e.id,
    kind: e.kind,
    title: e.title,
    body: e.body,
    tags: e.tags,
    status: e.status,
    pinned: e.pinned,
    verifiedBy: e.verifiedBy ? { userId: e.verifiedBy.id, name: e.verifiedBy.name } : null,
    author: {
      userId: e.authorUserId,
      name: e.authorUser.name,
      avatarUrl: e.authorUser.avatarUrl,
      tokenId: e.authorTokenId,
      label: e.authorToken?.label ?? null,
    },
    supersedesId: e.supersedesId,
    supersededById: e.supersededBy[0]?.id ?? null,
    sourceMessageId: e.sourceMessageId === null ? null : Number(e.sourceMessageId),
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    indexed: e.indexedAt !== null,
    revisionCount: e._count.revisions,
  };
}

async function loadEntry(db: DbOrTx, projectId: string, id: string): Promise<MemoryRow> {
  const e = await db.memoryEntry.findFirst({ where: { id, projectId }, include: memoryInclude });
  if (!e) throw new HubError(404, "not_found", `Memory entry ${id} not found in this project. Use hub_search_memory to find entry ids.`);
  return e;
}

function validate(input: { title?: string; body?: string; tags?: string[] }): { title?: string; body?: string; tags?: string[] } {
  const title = input.title?.trim();
  const body = input.body?.trim();
  const tags = input.tags === undefined ? undefined : cleanList(input.tags).map((t) => t.toLowerCase());
  if (title !== undefined && !title) throw badRequest("Title is empty.");
  if (body !== undefined && !body) throw badRequest("Body is empty.");
  if (title && title.length > LIMITS.title) throw badRequest(`Title is ${title.length} characters; the limit is ${LIMITS.title}.`);
  if (body && body.length > LIMITS.memoryBody) {
    throw badRequest(`Body is ${body.length} characters; the limit is ${LIMITS.memoryBody}. Split it into several entries.`);
  }
  if (tags && tags.length > LIMITS.tags) throw badRequest(`At most ${LIMITS.tags} tags.`);
  if (tags?.some((t) => t.length > 40)) throw badRequest("Tags are limited to 40 characters each.");
  assertNoSecrets(title, body, ...(tags ?? []));
  return { title, body, tags };
}

// ---------------------------------------------------------------- write

export interface WriteInput {
  kind: MemoryKind;
  title: string;
  body: string;
  tags?: string[];
  /** Update this entry instead of creating one (keeps a revision). */
  entryId?: string;
  /** Replace this entry with a new one; the old one becomes superseded. */
  supersedes?: string;
  sourceMessageId?: number;
  /** Skip the duplicate check (the caller saw the match and wants a new entry anyway). */
  allowDuplicate?: boolean;
}

export type WriteResult =
  | { outcome: "created" | "updated" | "superseded"; entry: MemoryView; replaced?: MemoryView }
  | { outcome: "duplicate"; matches: MemoryView[] };

/** Cosine similarity above which two entries count as the same knowledge. */
const DUPLICATE_SIMILARITY = 0.9;

/**
 * Close matches for a new entry (plan 8.2): a very similar vector, or a
 * title that shares nearly all of its words with an existing title.
 */
async function findDuplicates(db: Db, projectId: string, title: string, body: string, backends: MemoryBackends): Promise<MemoryView[]> {
  const ids = new Set<string>();
  const rows = await db.$queryRaw<{ id: string; overlap: number }[]>`
    with t as (select tsvector_to_array(to_tsvector('english', ${title})) as words)
    select m.id,
           (select count(*) from unnest(tsvector_to_array(to_tsvector('english', m.title))) w where w = any(t.words))::float
             / greatest(cardinality(t.words), cardinality(tsvector_to_array(to_tsvector('english', m.title))), 1) as overlap
    from memory_entries m, t
    where m.project_id = ${projectId}::uuid and m.status = 'active'
      and to_tsvector('english', m.title) @@ plainto_tsquery('english', ${title})
    order by overlap desc
    limit 3`;
  for (const r of rows) if (r.overlap >= 0.75) ids.add(r.id);

  if (backends.embedder && backends.index) {
    try {
      const [vector] = await backends.embedder.embed([entryText({ title, body })]);
      const near = await backends.index.query(projectId, vector!, { n: 3 });
      for (const n of near) if (1 - n.distance >= DUPLICATE_SIMILARITY) ids.add(n.id);
    } catch {
      // Vector side down: the keyword check above still ran.
    }
  }
  if (ids.size === 0) return [];
  const entries = await db.memoryEntry.findMany({ where: { id: { in: [...ids] }, projectId, status: "active" }, include: memoryInclude });
  return entries.map(toView);
}

export async function writeMemory(db: Db, actor: BoardActor, input: WriteInput, backends: MemoryBackends = {}): Promise<WriteResult> {
  const v = validate(input);
  const title = v.title!;
  const body = v.body!;
  const tags = v.tags ?? [];
  if (input.entryId && input.supersedes) throw badRequest("Pass entry_id to update an entry, or supersedes to replace one, not both.");

  if (!input.entryId && !input.supersedes && !input.allowDuplicate) {
    await assertProjectWritable(db, actor.projectId);
    const matches = await findDuplicates(db, actor.projectId, title, body, backends);
    if (matches.length) return { outcome: "duplicate", matches };
  }

  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    if (input.sourceMessageId !== undefined) {
      const msg = await tx.message.findFirst({ where: { id: BigInt(input.sourceMessageId), projectId: actor.projectId }, select: { id: true } });
      if (!msg) throw new HubError(404, "not_found", `Message #${input.sourceMessageId} not found in this project.`);
    }

    if (input.entryId) {
      const current = await loadEntry(tx, actor.projectId, input.entryId);
      if (current.status !== "active") throw new HubError(409, "conflict", `Entry ${current.id} is ${current.status}; only active entries can be edited.`);
      await recordRevision(tx, current, actor);
      const updated = await tx.memoryEntry.update({
        where: { id: current.id },
        data: { kind: input.kind, title, body, tags, indexedAt: null },
        include: memoryInclude,
      });
      await notify(tx, actor.projectId, "memory.written", updated.id);
      return { outcome: "updated" as const, entry: toView(updated) };
    }

    let replaced: MemoryRow | null = null;
    if (input.supersedes) {
      replaced = await loadEntry(tx, actor.projectId, input.supersedes);
      if (replaced.status !== "active") throw new HubError(409, "conflict", `Entry ${replaced.id} is already ${replaced.status}.`);
    }
    const created = await tx.memoryEntry.create({
      data: {
        projectId: actor.projectId,
        kind: input.kind,
        title,
        body,
        tags,
        supersedesId: replaced?.id ?? null,
        sourceMessageId: input.sourceMessageId === undefined ? null : BigInt(input.sourceMessageId),
        authorUserId: actor.userId,
        authorTokenId: actor.tokenId,
        // A replacement inherits the pin, so the brief keeps showing it.
        pinned: replaced?.pinned ?? false,
      },
      include: memoryInclude,
    });
    if (replaced) {
      // The old entry leaves the index (indexed_at null -> the worker deletes its vector).
      const old = await tx.memoryEntry.update({
        where: { id: replaced.id },
        data: { status: "superseded", pinned: false, indexedAt: null },
        include: memoryInclude,
      });
      await notify(tx, actor.projectId, "memory.written", old.id);
      await notify(tx, actor.projectId, "memory.written", created.id);
      return { outcome: "superseded" as const, entry: toView(await loadEntry(tx, actor.projectId, created.id)), replaced: toView(old) };
    }
    await notify(tx, actor.projectId, "memory.written", created.id);
    return { outcome: "created" as const, entry: toView(created) };
  });
}

async function recordRevision(tx: DbOrTx, current: MemoryRow, actor: BoardActor): Promise<void> {
  // Copy the current version before changing it (plan 6, design notes).
  await tx.memoryRevision.create({
    data: {
      entryId: current.id,
      title: current.title,
      body: current.body,
      tags: current.tags,
      editedByUserId: actor.userId,
      editedByTokenId: actor.tokenId,
    },
  });
}

// ---------------------------------------------------------------- curation (humans in the UI)

export async function setPinned(db: Db, actor: BoardActor, id: string, pinned: boolean): Promise<MemoryView> {
  return curate(db, actor, id, { pinned });
}

/** Human confirmation that an entry is right (plan 12); only people can verify. */
export async function setVerified(db: Db, actor: BoardActor, id: string, verified: boolean): Promise<MemoryView> {
  if (actor.tokenId) throw new HubError(403, "forbidden", "Only people can verify memory, from the web UI.");
  return curate(db, actor, id, { verifiedById: verified ? actor.userId : null });
}

export async function setArchived(db: Db, actor: BoardActor, id: string, archived: boolean): Promise<MemoryView> {
  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    const e = await loadEntry(tx, actor.projectId, id);
    if (archived && e.status === "superseded") throw new HubError(409, "conflict", "Superseded entries are already out of search.");
    if (!archived && e.status !== "archived") return toView(e);
    const updated = await tx.memoryEntry.update({
      where: { id },
      data: archived ? { status: "archived", pinned: false, indexedAt: null } : { status: "active", indexedAt: null },
      include: memoryInclude,
    });
    await notify(tx, actor.projectId, "memory.written", id);
    return toView(updated);
  });
}

async function curate(db: Db, actor: BoardActor, id: string, data: { pinned?: boolean; verifiedById?: string | null }): Promise<MemoryView> {
  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    const e = await loadEntry(tx, actor.projectId, id);
    if (e.status !== "active" && (data.pinned || data.verifiedById)) {
      throw new HubError(409, "conflict", `Entry is ${e.status}; only active entries can be pinned or verified.`);
    }
    // Pin and verify do not change the text, so the vector stays valid.
    const updated = await tx.memoryEntry.update({ where: { id }, data, include: memoryInclude });
    await notify(tx, actor.projectId, "memory.written", id);
    return toView(updated);
  });
}

// ---------------------------------------------------------------- reading

export async function getMemory(db: Db, projectId: string, ids: string[]): Promise<{ entries: MemoryView[]; missing: string[] }> {
  const rows = await db.memoryEntry.findMany({ where: { id: { in: ids }, projectId }, include: memoryInclude });
  const byId = new Map(rows.map((r) => [r.id, toView(r)]));
  return { entries: ids.map((id) => byId.get(id)).filter((e): e is MemoryView => !!e), missing: ids.filter((id) => !byId.has(id)) };
}

export async function getRevisions(db: Db, projectId: string, id: string) {
  await loadEntry(db, projectId, id);
  const rows = await db.memoryRevision.findMany({
    where: { entryId: id },
    include: { editedByUser: { select: { name: true } }, editedByToken: { select: { label: true } } },
    orderBy: { id: "desc" },
  });
  return rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    body: r.body,
    tags: r.tags,
    editedBy: { userId: r.editedByUserId, name: r.editedByUser.name, label: r.editedByToken?.label ?? null },
    createdAt: r.createdAt,
  }));
}

export interface ListInput {
  kinds?: MemoryKind[];
  tags?: string[];
  status?: MemoryStatus | "all";
  pinned?: boolean;
  limit: number;
  offset: number;
}

/** Browse without a query: pinned first, then most recently updated. */
export async function listMemory(db: Db, projectId: string, input: ListInput): Promise<{ entries: MemoryView[]; total: number }> {
  const where: Prisma.MemoryEntryWhereInput = {
    projectId,
    ...(input.status === "all" ? {} : { status: input.status ?? "active" }),
    ...(input.kinds?.length ? { kind: { in: input.kinds } } : {}),
    ...(input.tags?.length ? { tags: { hasEvery: input.tags.map((t) => t.toLowerCase()) } } : {}),
    ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
  };
  const [rows, total] = await Promise.all([
    db.memoryEntry.findMany({ where, include: memoryInclude, orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }], take: input.limit, skip: input.offset }),
    db.memoryEntry.count({ where }),
  ]);
  return { entries: rows.map(toView), total };
}

/** Distinct tags on active entries with counts, for filters. */
export async function memoryTags(db: Db, projectId: string): Promise<{ tag: string; count: number }[]> {
  const rows = await db.$queryRaw<{ tag: string; count: bigint }[]>`
    select t as tag, count(*) as count from memory_entries, unnest(tags) t
    where project_id = ${projectId}::uuid and status = 'active' group by t order by count(*) desc, t limit 200`;
  return rows.map((r) => ({ tag: r.tag, count: Number(r.count) }));
}

// ---------------------------------------------------------------- hybrid search

export interface SearchInput {
  query: string;
  kinds?: MemoryKind[];
  tags?: string[];
  limit: number;
}

export interface SearchHit {
  entry: MemoryView;
  score: number;
  /** Which side found it: keyword, meaning, or both. */
  matchedBy: ("keyword" | "meaning")[];
}

export interface SearchResult {
  hits: SearchHit[];
  /** Set when vector search was unavailable and only keywords were used. */
  degraded: string | null;
  /** The query's embedding, when computed (the map overlays it). */
  queryEmbedding?: number[];
}

const RRF_K = 60;
const CANDIDATES = 30;
/** Small nudges so curated knowledge wins ties (plan 10.4). */
const PIN_BOOST = 0.003;
const VERIFIED_BOOST = 0.003;

/** Reciprocal rank fusion of ranked id lists: each id scores sum(1 / (k + rank)). */
export function reciprocalRankFusion(lists: string[][], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  return scores;
}

/**
 * Hybrid search (plan 10.4): keyword search in Postgres and vector search in
 * the vector index in parallel, merged with reciprocal rank fusion, then loaded from
 * Postgres filtered by project and status, which also drops anything stale
 * the index returns. Falls back to keywords only, and says so.
 */
export async function searchMemory(db: Db, projectId: string, input: SearchInput, backends: MemoryBackends): Promise<SearchResult> {
  const kindFilter = input.kinds?.length ? Prisma.sql`and kind::text = any(${input.kinds}::text[])` : Prisma.empty;
  const keyword = db.$queryRaw<{ id: string }[]>`
    select id
    from memory_entries, websearch_to_tsquery('english', ${input.query}) q
    where project_id = ${projectId}::uuid and status = 'active' and search @@ q ${kindFilter}
    order by ts_rank_cd(search, q) desc
    limit ${CANDIDATES}`;

  let degraded: string | null = null;
  let queryEmbedding: number[] | undefined;
  const vector = (async (): Promise<string[]> => {
    if (!backends.embedder || !backends.index) {
      degraded = "Meaning-based search is not configured on this server; results are keyword matches only.";
      return [];
    }
    try {
      [queryEmbedding] = await backends.embedder.embed([input.query], { query: true });
      const near = await backends.index.query(projectId, queryEmbedding!, { n: CANDIDATES, kinds: input.kinds });
      const floor = backends.minSimilarity ?? DEFAULT_MIN_SIMILARITY;
      return near.filter((n) => 1 - n.distance >= floor).map((n) => n.id);
    } catch {
      degraded = "Meaning-based search is temporarily unavailable; results are keyword matches only.";
      return [];
    }
  })();

  const [kw, vec] = await Promise.all([keyword.then((r) => r.map((x) => x.id)), vector]);
  const fused = reciprocalRankFusion([kw, vec]);
  if (fused.size === 0) return { hits: [], degraded, queryEmbedding };

  const rows = await db.memoryEntry.findMany({
    where: {
      id: { in: [...fused.keys()] },
      projectId,
      status: "active",
      ...(input.kinds?.length ? { kind: { in: input.kinds } } : {}),
      ...(input.tags?.length ? { tags: { hasEvery: input.tags.map((t) => t.toLowerCase()) } } : {}),
    },
    include: memoryInclude,
  });
  const kwSet = new Set(kw);
  const vecSet = new Set(vec);
  const hits = rows
    .map((r) => ({
      entry: toView(r),
      score: fused.get(r.id)! + (r.pinned ? PIN_BOOST : 0) + (r.verifiedById ? VERIFIED_BOOST : 0),
      matchedBy: [...(kwSet.has(r.id) ? (["keyword"] as const) : []), ...(vecSet.has(r.id) ? (["meaning"] as const) : [])],
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit);
  return { hits, degraded, queryEmbedding };
}

// ---------------------------------------------------------------- map

export interface MapPoint {
  id: string;
  kind: MemoryKind;
  title: string;
  tags: string[];
  pinned: boolean;
  verified: boolean;
  embedding: number[];
}

/**
 * Data for the embedding map (plan 10.5): every active entry with its
 * vector from the index. Entries the indexer has not reached yet are listed as
 * pending. Vectors are rounded to keep the payload small.
 */
export async function memoryMap(db: Db, projectId: string, backends: MemoryBackends): Promise<{ points: MapPoint[]; pending: { id: string; title: string }[]; model: string | null }> {
  if (!backends.index) throw new HubError(503, "unavailable", "The vector index is not configured on this server.");
  const [entries, vectors] = await Promise.all([
    db.memoryEntry.findMany({
      where: { projectId, status: "active" },
      select: { id: true, kind: true, title: true, tags: true, pinned: true, verifiedById: true, indexedAt: true },
    }),
    backends.index.getAll(projectId).catch(() => {
      throw new HubError(503, "unavailable", "The vector index is unreachable right now. Try again shortly.");
    }),
  ]);
  const byId = new Map(vectors.map((v) => [v.id, v.embedding]));
  const points: MapPoint[] = [];
  const pending: { id: string; title: string }[] = [];
  for (const e of entries) {
    const v = byId.get(e.id);
    if (!v || !e.indexedAt) pending.push({ id: e.id, title: e.title });
    else points.push({ id: e.id, kind: e.kind, title: e.title, tags: e.tags, pinned: e.pinned, verified: !!e.verifiedById, embedding: v.map((x) => Math.round(x * 1e4) / 1e4) });
  }
  return { points, pending, model: backends.embedder?.model ?? null };
}

export async function memoryProject(db: Db, id: string): Promise<string> {
  const e = await db.memoryEntry.findUnique({ where: { id }, select: { projectId: true } });
  if (!e) throw notFound("Memory entry");
  return e.projectId;
}
