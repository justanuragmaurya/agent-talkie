import type { Db } from "../db/client.js";
import { type BoardActor, type MessageView, advanceCursor, countUnread, getCursor, readBoard, recentOpenItems } from "./board.js";
import { type ClaimView, listClaims } from "./claims.js";

export interface PinnedMemory {
  id: string;
  kind: string;
  title: string;
}

export interface Brief {
  project: { name: string; slug: string; description: string };
  pinned: PinnedMemory[];
  claims: ClaimView[];
  open: MessageView[];
  unread: MessageView[];
  unreadTotal: number;
}

/**
 * Everything an agent needs at session start, in one round trip (plan 8.2).
 * The queries run in parallel; reading the unread messages advances the
 * caller's cursor past the ones shown.
 */
export async function getBrief(db: Db, actor: BoardActor, opts: { maxUnread: number }): Promise<Brief> {
  const cursor = await getCursor(db, actor);
  const [project, pinned, claims, open, unreadTotal, unread] = await Promise.all([
    db.project.findUniqueOrThrow({ where: { id: actor.projectId }, select: { name: true, slug: true, description: true } }),
    db.memoryEntry.findMany({
      where: { projectId: actor.projectId, pinned: true, status: "active" },
      select: { id: true, kind: true, title: true },
      orderBy: { updatedAt: "desc" },
      take: 20,
    }),
    listClaims(db, actor, {}),
    recentOpenItems(db, actor.projectId, 10),
    countUnread(db, actor, cursor),
    readBoard(db, actor, { limit: opts.maxUnread, markRead: false }),
  ]);
  const last = unread.messages.at(-1);
  if (last) await advanceCursor(db, actor, last.id);
  return { project, pinned, claims: claims.active, open, unread: unread.messages, unreadTotal };
}
