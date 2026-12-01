import {
  type ClaimDto,
  CreateClaimInput,
  EditMessageInput,
  MessageKind,
  type MessageDto,
  PostMessageInput,
} from "@repo/shared";
import express, { Router } from "express";
import * as z from "zod/v4";
import type { Db } from "../db/client.js";
import { HubError } from "../errors.js";
import type { EventHub } from "../events/listener.js";
import type { User } from "../generated/prisma/client.js";
import { projectAccess } from "../services/access.js";
import * as board from "../services/board.js";
import * as claims from "../services/claims.js";
import { uuidParam } from "./params.js";
import { streamProjectEvents } from "./sse.js";

const csv = (v: unknown) => (typeof v === "string" && v ? v.split(",") : undefined);

const FeedQuery = z.object({
  channel: z.string().min(1).max(48).optional(),
  kinds: z.preprocess(csv, z.array(MessageKind).max(5).optional()),
  author: z.uuid().optional(),
  source: z.enum(["agent", "human"]).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** Chat view: include replies inline, each with a quote of what it answers. */
  replies: z.enum(["true", "false"]).optional(),
});

const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  // Memory has its own search at /projects/:id/memory?q= (hybrid, plan 10.4).
  scope: z.literal("board").default("board"),
  channel: z.string().min(1).max(48).optional(),
  kinds: z.preprocess(csv, z.array(MessageKind).max(5).optional()),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(1000).default(0),
});

const MessageIdParam = z.coerce.number().int().positive();

export function messageJson(m: board.MessageView): MessageDto {
  return { ...m, createdAt: m.createdAt.toISOString(), editedAt: m.editedAt?.toISOString() ?? null };
}

export function claimJson(c: claims.ClaimView): ClaimDto {
  return {
    ...c,
    createdAt: c.createdAt.toISOString(),
    expiresAt: c.expiresAt.toISOString(),
    releasedAt: c.releasedAt?.toISOString() ?? null,
  };
}

/**
 * Board, claims and realtime for the web UI (plan section 9). Mounted inside
 * the API router, so a session and CSRF checks are already required. Humans
 * act with tokenId null.
 */
export function boardRouter({ db, events }: { db: Db; events: EventHub | null }): Router {
  const r = Router();
  const me = (req: express.Request): User => req.user!;

  async function actorFor(req: express.Request, projectId: string) {
    const access = await projectAccess(db, me(req), projectId);
    return { access, actor: { userId: me(req).id, tokenId: null, projectId } satisfies board.BoardActor };
  }

  const messageId = (req: express.Request) => {
    const parsed = MessageIdParam.safeParse(req.params.id);
    if (!parsed.success) throw new HubError(404, "not_found", "Message not found");
    return parsed.data;
  };

  // Feed and posting
  r.get("/projects/:id/messages", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const q = FeedQuery.parse(req.query);
    const feed = await board.listFeed(db, actor, {
      channel: q.channel,
      kinds: q.kinds,
      authorUserId: q.author,
      source: q.source,
      before: q.before,
      limit: q.limit,
      includeReplies: q.replies === "true",
    });
    res.json({ messages: feed.messages.map(messageJson), hasMore: feed.hasMore, readCursor: feed.readCursor });
  });

  r.post("/projects/:id/messages", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const input = PostMessageInput.parse(req.body);
    const m = await board.postMessage(db, actor, input);
    res.status(201).json(messageJson(m));
  });

  // Read position for humans, for the "new" divider.
  r.post("/projects/:id/read", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const { upTo } = z.object({ upTo: z.number().int().min(0) }).parse(req.body);
    await board.advanceCursor(db, actor, upTo);
    res.status(204).end();
  });

  r.get("/messages/:id/thread", async (req, res) => {
    const id = messageId(req);
    const projectId = await board.messageProject(db, id);
    await actorFor(req, projectId);
    const t = await board.getThread(db, projectId, id);
    res.json({ root: messageJson(t.root), replies: t.replies.map(messageJson) });
  });

  r.patch("/messages/:id", async (req, res) => {
    const id = messageId(req);
    const { actor } = await actorFor(req, await board.messageProject(db, id));
    res.json(messageJson(await board.editMessage(db, actor, id, EditMessageInput.parse(req.body))));
  });

  r.delete("/messages/:id", async (req, res) => {
    const id = messageId(req);
    const { actor, access } = await actorFor(req, await board.messageProject(db, id));
    await board.deleteMessage(db, actor, id, access.canManage);
    res.status(204).end();
  });

  // Search (board only until memory exists)
  r.get("/projects/:id/search", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const q = SearchQuery.parse(req.query);
    const result = await board.searchBoard(db, actor, { query: q.q, channel: q.channel, kinds: q.kinds, limit: q.limit, offset: q.offset });
    res.json({ messages: result.messages.map(messageJson), hasMore: result.hasMore });
  });

  // Claims
  r.get("/projects/:id/claims", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const result = await claims.listClaims(db, actor, { includeRecentReleased: true });
    res.json({ active: result.active.map(claimJson), recent: result.recent.map(claimJson) });
  });

  r.post("/projects/:id/claims", async (req, res) => {
    const { actor } = await actorFor(req, uuidParam(req, "id", "Project"));
    const input = CreateClaimInput.parse(req.body);
    const result = await claims.createClaim(db, actor, input);
    res.status(201).json({ claim: claimJson(result.claim), overlaps: result.overlaps.map((o) => ({ claim: claimJson(o.claim), reasons: o.reasons })) });
  });

  for (const action of ["release", "renew"] as const) {
    r.post(`/claims/:id/${action}`, async (req, res) => {
      const claimId = uuidParam(req, "id", "Claim");
      const { actor } = await actorFor(req, await claims.claimProject(db, claimId));
      const body = z.object({ note: z.string().max(8000).optional(), ttlMinutes: z.number().int().min(1).max(1440).optional() }).parse(req.body ?? {});
      res.json(claimJson(await claims.updateClaim(db, actor, { claimId, action, note: body.note, ttlMinutes: body.ttlMinutes })));
    });
  }

  // Realtime
  r.get("/projects/:id/events", async (req, res) => {
    const { access } = await actorFor(req, uuidParam(req, "id", "Project"));
    if (!events) throw new HubError(503, "unavailable", "Live updates are not available on this server");
    streamProjectEvents(events, access.project.id, req, res);
  });

  return r;
}
