import { LIMITS, type MessageKind } from "@repo/shared";
import type { Db, DbOrTx } from "../db/client.js";
import { HubError, badRequest, forbidden, notFound } from "../errors.js";
import { lockProject, notify } from "../events/notify.js";
import { Prisma } from "../generated/prisma/client.js";
import { assertNoSecrets, cleanList } from "../safety/guard.js";

/**
 * Who is writing or reading. Agents carry their token id; humans in the UI
 * have tokenId null. The project always comes from the authenticated
 * context, never from tool input (plan 3, rule 3).
 */
export interface BoardActor {
  userId: string;
  tokenId: string | null;
  projectId: string;
}

export interface MessageView {
  id: number;
  channel: string;
  threadRootId: number | null;
  kind: MessageKind;
  body: string;
  tags: string[];
  claimId: string | null;
  createdAt: Date;
  editedAt: Date | null;
  author: { userId: string; name: string; avatarUrl: string | null; tokenId: string | null; label: string | null };
  /** Replies to this message; only set for top-level posts. */
  replyCount?: number;
  /** For replies in the chat feed: a preview of the message it answers. */
  replyTo?: QuotedMessage;
}

export interface QuotedMessage {
  id: number;
  kind: MessageKind;
  /** Up to 200 characters; empty when the quoted message was deleted. */
  body: string;
  authorUserId: string;
  authorName: string;
  label: string | null;
  deleted: boolean;
}

const messageInclude = {
  channel: { select: { slug: true } },
  authorUser: { select: { name: true, avatarUrl: true } },
  authorToken: { select: { label: true } },
  _count: { select: { replies: { where: { deletedAt: null } } } },
} satisfies Prisma.MessageInclude;

type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

function toView(m: MessageRow): MessageView {
  return {
    id: Number(m.id),
    channel: m.channel.slug,
    threadRootId: m.threadRootId === null ? null : Number(m.threadRootId),
    kind: m.kind,
    body: m.body,
    tags: m.tags,
    claimId: m.claimId,
    createdAt: m.createdAt,
    editedAt: m.editedAt,
    author: {
      userId: m.authorUserId,
      name: m.authorUser.name,
      avatarUrl: m.authorUser.avatarUrl,
      tokenId: m.authorTokenId,
      label: m.authorToken?.label ?? null,
    },
    ...(m.threadRootId === null ? { replyCount: m._count.replies } : {}),
  };
}

export async function assertProjectWritable(db: DbOrTx, projectId: string): Promise<void> {
  const p = await db.project.findUnique({ where: { id: projectId }, select: { archivedAt: true } });
  if (!p) throw notFound("Project");
  if (p.archivedAt) throw forbidden("This project is archived and read-only.");
}

// ---------------------------------------------------------------- channels

export async function listChannels(db: DbOrTx, projectId: string) {
  return db.channel.findMany({ where: { projectId }, orderBy: { slug: "asc" } });
}

/** A channel by slug, or an error that lists the ones that exist. */
export async function resolveChannel(db: DbOrTx, projectId: string, slug: string) {
  const channel = await db.channel.findUnique({ where: { projectId_slug: { projectId, slug } } });
  if (channel) return channel;
  const all = await listChannels(db, projectId);
  throw new HubError(404, "channel_not_found", `Channel "${slug}" not found. Available channels: ${all.map((c) => c.slug).join(", ")}.`);
}

export async function createChannel(db: Db, projectId: string, input: { slug: string; name: string; description?: string }) {
  await assertProjectWritable(db, projectId);
  try {
    return await db.channel.create({
      data: { projectId, slug: input.slug, name: input.name, description: input.description ?? "" },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HubError(409, "conflict", `A channel called "${input.slug}" already exists.`);
    }
    throw err;
  }
}

// ---------------------------------------------------------------- posting

export interface PostInput {
  channel?: string;
  kind: Exclude<MessageKind, "claim">;
  body: string;
  replyTo?: number;
  tags?: string[];
}

export async function postMessage(db: Db, actor: BoardActor, input: PostInput): Promise<MessageView> {
  const body = input.body.trim();
  if (!body) throw badRequest("Message body is empty.");
  if (body.length > LIMITS.messageBody) {
    throw badRequest(`Message body is ${body.length} characters; the limit is ${LIMITS.messageBody}. Shorten it or split it into a thread.`);
  }
  const tags = cleanList(input.tags);
  if (tags.length > LIMITS.tags) throw badRequest(`At most ${LIMITS.tags} tags.`);
  assertNoSecrets(body, ...tags);

  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    // Serialise writers in this project so ids are committed in order and
    // cursor readers never skip a row (plan 6, design notes).
    await lockProject(tx, actor.projectId);

    let channelId: string;
    let threadRootId: bigint | null = null;
    if (input.replyTo !== undefined) {
      const parent = await tx.message.findFirst({
        where: { id: BigInt(input.replyTo), projectId: actor.projectId, deletedAt: null },
        select: { id: true, threadRootId: true, channelId: true },
      });
      if (!parent) throw new HubError(404, "not_found", `Message #${input.replyTo} not found in this project.`);
      // Replies to a reply join the same thread.
      threadRootId = parent.threadRootId ?? parent.id;
      channelId = parent.channelId;
    } else {
      channelId = (await resolveChannel(tx, actor.projectId, input.channel ?? "general")).id;
    }

    const row = await tx.message.create({
      data: {
        projectId: actor.projectId,
        channelId,
        threadRootId,
        kind: input.kind,
        body,
        tags,
        authorUserId: actor.userId,
        authorTokenId: actor.tokenId,
      },
      include: messageInclude,
    });
    await markOwnPostRead(tx, actor, Number(row.id));
    await notify(tx, actor.projectId, "message.created", Number(row.id));
    return toView(row);
  });
}

// ---------------------------------------------------------------- reading

export interface ReadInput {
  channel?: string;
  threadId?: number;
  /** Return messages after this id instead of after the caller's cursor. */
  since?: number;
  kinds?: MessageKind[];
  limit: number;
  markRead: boolean;
}

export interface ReadResult {
  messages: MessageView[];
  /** Set for thread reads: the root post. */
  thread?: MessageView;
  /** Cursor before and after this read (after == before when not advanced). */
  cursorBefore: number;
  cursorAfter: number;
  /** More messages match than were returned. */
  hasMore: boolean;
}

function readerWhere(actor: BoardActor) {
  return actor.tokenId
    ? { projectId_readerTokenId: { projectId: actor.projectId, readerTokenId: actor.tokenId } }
    : { projectId_readerUserId: { projectId: actor.projectId, readerUserId: actor.userId } };
}

export async function getCursor(db: DbOrTx, actor: BoardActor): Promise<number> {
  const row = await db.readCursor.findUnique({ where: readerWhere(actor), select: { lastMessageId: true } });
  return row ? Number(row.lastMessageId) : 0;
}

/** Move the caller's cursor forward to `to`. Never moves it backwards. */
export async function advanceCursor(db: DbOrTx, actor: BoardActor, to: number): Promise<void> {
  const reader = actor.tokenId ? { readerTokenId: actor.tokenId } : { readerUserId: actor.userId };
  const updated = await db.readCursor.updateMany({
    where: { projectId: actor.projectId, ...reader, lastMessageId: { lt: BigInt(to) } },
    data: { lastMessageId: BigInt(to) },
  });
  if (updated.count > 0) return;
  // No row yet (or already at/after `to`): create it if missing.
  await db.readCursor
    .create({ data: { projectId: actor.projectId, ...reader, lastMessageId: BigInt(to) } })
    .catch((err: unknown) => {
      // Lost a race with a concurrent read, or the row exists and is ahead.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
      throw err;
    });
}

/**
 * Your own post is not "unread": if you had read everything before it, move
 * your cursor past it. Call inside the write transaction, after inserting,
 * while holding the project lock, for every message an actor writes.
 */
export async function markOwnPostRead(tx: DbOrTx, actor: BoardActor, messageId: number): Promise<void> {
  const previous = await tx.message.aggregate({
    where: { projectId: actor.projectId, id: { lt: BigInt(messageId) } },
    _max: { id: true },
  });
  if ((await getCursor(tx, actor)) >= Number(previous._max.id ?? 0)) await advanceCursor(tx, actor, messageId);
}

export async function readBoard(db: Db, actor: BoardActor, input: ReadInput): Promise<ReadResult> {
  const cursor = await getCursor(db, actor);

  if (input.threadId !== undefined) {
    const root = await db.message.findFirst({
      where: { id: BigInt(input.threadId), projectId: actor.projectId, deletedAt: null },
      include: messageInclude,
    });
    if (!root) throw new HubError(404, "not_found", `Message #${input.threadId} not found in this project.`);
    const rootId = root.threadRootId ?? root.id;
    const [thread, replies] = await Promise.all([
      rootId === root.id ? root : db.message.findUniqueOrThrow({ where: { id: rootId }, include: messageInclude }),
      db.message.findMany({
        where: { threadRootId: rootId, deletedAt: null },
        include: messageInclude,
        orderBy: { id: "asc" },
        take: input.limit + 1,
      }),
    ]);
    return {
      thread: toView(thread),
      messages: replies.slice(0, input.limit).map(toView),
      cursorBefore: cursor,
      cursorAfter: cursor,
      hasMore: replies.length > input.limit,
    };
  }

  const after = input.since ?? cursor;
  const channel = input.channel ? await resolveChannel(db, actor.projectId, input.channel) : null;
  const rows = await db.message.findMany({
    where: {
      projectId: actor.projectId,
      id: { gt: BigInt(after) },
      deletedAt: null,
      ...(channel ? { channelId: channel.id } : {}),
      ...(input.kinds?.length ? { kind: { in: input.kinds } } : {}),
    },
    include: messageInclude,
    orderBy: { id: "asc" },
    take: input.limit + 1,
  });
  const messages = rows.slice(0, input.limit).map(toView);

  // Only an unfiltered read of "what's new" moves the cursor; a filtered
  // read would otherwise mark unseen messages in other channels as read.
  let cursorAfter = cursor;
  const unfiltered = input.since === undefined && !channel && !input.kinds?.length;
  const last = messages.at(-1);
  if (input.markRead && unfiltered && last) {
    await advanceCursor(db, actor, last.id);
    cursorAfter = Math.max(cursor, last.id);
  }
  return { messages, cursorBefore: cursor, cursorAfter, hasMore: rows.length > input.limit };
}

export async function countUnread(db: DbOrTx, actor: BoardActor, cursor: number): Promise<number> {
  return db.message.count({ where: { projectId: actor.projectId, id: { gt: BigInt(cursor) }, deletedAt: null } });
}

export async function recentOpenItems(db: Db, projectId: string, limit: number): Promise<MessageView[]> {
  const since = new Date(Date.now() - 14 * 24 * 3600 * 1000);
  const rows = await db.message.findMany({
    where: { projectId, threadRootId: null, deletedAt: null, kind: { in: ["question", "blocker"] }, createdAt: { gt: since } },
    include: messageInclude,
    orderBy: { id: "desc" },
    take: limit,
  });
  return rows.map(toView);
}

export async function loadMessages(db: DbOrTx, projectId: string, ids: number[]): Promise<MessageView[]> {
  if (ids.length === 0) return [];
  const rows = await db.message.findMany({
    where: { projectId, id: { in: ids.map(BigInt) }, deletedAt: null },
    include: messageInclude,
  });
  const byId = new Map(rows.map((r) => [Number(r.id), toView(r)]));
  return ids.map((id) => byId.get(id)).filter((m): m is MessageView => m !== undefined);
}

// ---------------------------------------------------------------- search

export interface SearchInput {
  query: string;
  channel?: string;
  kinds?: MessageKind[];
  /** Matches the author's name, email, or the agent token's label. */
  author?: string;
  limit: number;
  offset: number;
}

/** Keyword search over messages, best match first (raw SQL use #1, plan 6.1). */
export async function searchBoard(db: Db, actor: BoardActor, input: SearchInput): Promise<{ messages: MessageView[]; hasMore: boolean }> {
  const channel = input.channel ? await resolveChannel(db, actor.projectId, input.channel) : null;
  const filters: Prisma.Sql[] = [];
  if (channel) filters.push(Prisma.sql`and m.channel_id = ${channel.id}::uuid`);
  if (input.kinds?.length) filters.push(Prisma.sql`and m.kind::text = any(${input.kinds}::text[])`);
  if (input.author) {
    const like = `%${input.author.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    filters.push(Prisma.sql`and (u.name ilike ${like} or u.email ilike ${like} or t.label ilike ${like})`);
  }
  const rows = await db.$queryRaw<{ id: bigint }[]>`
    select m.id
    from messages m
    join users u on u.id = m.author_user_id
    left join agent_tokens t on t.id = m.author_token_id,
    websearch_to_tsquery('english', ${input.query}) q
    where m.project_id = ${actor.projectId}::uuid
      and m.deleted_at is null
      and m.search @@ q
      ${filters.length ? Prisma.join(filters, " ") : Prisma.empty}
    order by ts_rank_cd(m.search, q) desc, m.id desc
    limit ${input.limit + 1} offset ${input.offset}`;
  const ids = rows.slice(0, input.limit).map((r) => Number(r.id));
  return { messages: await loadMessages(db, actor.projectId, ids), hasMore: rows.length > input.limit };
}

// ---------------------------------------------------------------- web UI

export interface FeedInput {
  channel?: string;
  kinds?: MessageKind[];
  /** Only posts by this user (any of their agents, or themselves). */
  authorUserId?: string;
  source?: "agent" | "human";
  /** Older than this id, for paging back. */
  before?: number;
  limit: number;
  /** Chat view: replies inline (with a quote of their thread's first message), not just top-level posts. */
  includeReplies?: boolean;
}

/** Top-level posts, newest first, with reply counts: the board's main feed. */
export async function listFeed(db: Db, actor: BoardActor, input: FeedInput): Promise<{ messages: MessageView[]; hasMore: boolean; readCursor: number }> {
  const channel = input.channel ? await resolveChannel(db, actor.projectId, input.channel) : null;
  const [rows, readCursor] = await Promise.all([
    db.message.findMany({
      where: {
        projectId: actor.projectId,
        ...(input.includeReplies ? {} : { threadRootId: null }),
        deletedAt: null,
        ...(channel ? { channelId: channel.id } : {}),
        ...(input.kinds?.length ? { kind: { in: input.kinds } } : {}),
        ...(input.authorUserId ? { authorUserId: input.authorUserId } : {}),
        ...(input.source === "agent" ? { authorTokenId: { not: null } } : input.source === "human" ? { authorTokenId: null } : {}),
        ...(input.before ? { id: { lt: BigInt(input.before) } } : {}),
      },
      include: messageInclude,
      orderBy: { id: "desc" },
      take: input.limit + 1,
    }),
    getCursor(db, actor),
  ]);
  const messages = rows.slice(0, input.limit).map(toView);
  if (input.includeReplies) await attachQuotes(db, messages);
  return { messages, hasMore: rows.length > input.limit, readCursor };
}

/** Give each reply a short preview of the message it answers (its thread's first message). */
async function attachQuotes(db: Db, messages: MessageView[]): Promise<void> {
  const rootIds = [...new Set(messages.flatMap((m) => (m.threadRootId === null ? [] : [m.threadRootId])))];
  if (rootIds.length === 0) return;
  const roots = await db.message.findMany({
    where: { id: { in: rootIds.map(BigInt) } },
    select: { id: true, kind: true, body: true, deletedAt: true, authorUserId: true, authorUser: { select: { name: true } }, authorToken: { select: { label: true } } },
  });
  const byId = new Map(
    roots.map((r) => [
      Number(r.id),
      {
        id: Number(r.id),
        kind: r.kind,
        body: r.deletedAt ? "" : r.body.length > 200 ? `${r.body.slice(0, 199)}…` : r.body,
        authorUserId: r.authorUserId,
        authorName: r.authorUser.name,
        label: r.authorToken?.label ?? null,
        deleted: r.deletedAt !== null,
      } satisfies QuotedMessage,
    ]),
  );
  for (const m of messages) if (m.threadRootId !== null) m.replyTo = byId.get(m.threadRootId);
}

export async function getThread(db: Db, projectId: string, messageId: number): Promise<{ root: MessageView; replies: MessageView[] }> {
  const msg = await db.message.findFirst({ where: { id: BigInt(messageId), projectId, deletedAt: null }, select: { id: true, threadRootId: true } });
  if (!msg) throw notFound("Message");
  const rootId = msg.threadRootId ?? msg.id;
  const [root, replies] = await Promise.all([
    db.message.findUniqueOrThrow({ where: { id: rootId }, include: messageInclude }),
    db.message.findMany({ where: { threadRootId: rootId, deletedAt: null }, include: messageInclude, orderBy: { id: "asc" }, take: 500 }),
  ]);
  return { root: toView(root), replies: replies.map(toView) };
}

/** The message's project, for access checks on /api/messages/:id routes. */
export async function messageProject(db: Db, messageId: number): Promise<string> {
  const m = await db.message.findUnique({ where: { id: BigInt(messageId) }, select: { projectId: true, deletedAt: true } });
  if (!m || m.deletedAt) throw notFound("Message");
  return m.projectId;
}

/** Edit your own post made in the web UI. Agent posts and claim announcements are not editable. */
export async function editMessage(
  db: Db,
  actor: BoardActor,
  messageId: number,
  input: { body?: string; tags?: string[] },
): Promise<MessageView> {
  const body = input.body?.trim();
  if (body !== undefined && !body) throw badRequest("Message body is empty.");
  if (body && body.length > LIMITS.messageBody) throw badRequest(`Message body is limited to ${LIMITS.messageBody} characters.`);
  const tags = input.tags === undefined ? undefined : cleanList(input.tags);
  if (tags && tags.length > LIMITS.tags) throw badRequest(`At most ${LIMITS.tags} tags.`);
  assertNoSecrets(body, ...(tags ?? []));

  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    const m = await tx.message.findFirst({ where: { id: BigInt(messageId), projectId: actor.projectId, deletedAt: null } });
    if (!m) throw notFound("Message");
    if (m.authorUserId !== actor.userId || m.authorTokenId !== null || m.kind === "claim") {
      throw forbidden("You can only edit your own posts made in the web UI.");
    }
    const row = await tx.message.update({
      where: { id: m.id },
      data: { ...(body !== undefined ? { body } : {}), ...(tags !== undefined ? { tags } : {}), editedAt: new Date() },
      include: messageInclude,
    });
    await notify(tx, actor.projectId, "message.updated", messageId);
    return toView(row);
  });
}

/** Soft-delete: your own posts, or any post if you manage the project. Replies stay with the thread. */
export async function deleteMessage(db: Db, actor: BoardActor, messageId: number, canModerate: boolean): Promise<void> {
  await db.$transaction(async (tx) => {
    const m = await tx.message.findFirst({ where: { id: BigInt(messageId), projectId: actor.projectId, deletedAt: null } });
    if (!m) throw notFound("Message");
    if (m.authorUserId !== actor.userId && !canModerate) throw forbidden("Only the author or a project owner can delete this.");
    await tx.message.update({ where: { id: m.id }, data: { deletedAt: new Date() } });
    await notify(tx, actor.projectId, "message.deleted", messageId);
  });
}

