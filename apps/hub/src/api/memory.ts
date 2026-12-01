import {
  EditMemoryInput,
  MemoryKind,
  MemoryStatus,
  type MemoryDto,
  PromoteMessageInput,
  WriteMemoryInput,
} from "@repo/shared";
import express, { Router } from "express";
import * as z from "zod/v4";
import type { Db } from "../db/client.js";
import { HubError } from "../errors.js";
import type { User } from "../generated/prisma/client.js";
import { projectAccess } from "../services/access.js";
import * as board from "../services/board.js";
import * as memory from "../services/memory.js";
import { uuidParam } from "./params.js";

const csv = (v: unknown) => (typeof v === "string" && v ? v.split(",") : undefined);

const ListQuery = z.object({
  q: z.string().trim().max(500).optional(),
  kinds: z.preprocess(csv, z.array(MemoryKind).max(5).optional()),
  tags: z.preprocess(csv, z.array(z.string().min(1).max(40)).max(10).optional()),
  status: z.union([MemoryStatus, z.literal("all")]).default("active"),
  pinned: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export function memoryJson(e: memory.MemoryView): MemoryDto {
  return { ...e, createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString() };
}

function writeJson(r: memory.WriteResult) {
  return r.outcome === "duplicate" ? { outcome: r.outcome, matches: r.matches.map(memoryJson) } : { outcome: r.outcome, entry: memoryJson(r.entry) };
}

/**
 * Memory for the web UI (plan sections 9 and 11). People may create, edit,
 * pin, verify and archive (plan 7.4); verify is people-only by design.
 */
export function memoryRouter({ db, memory: backends }: { db: Db; memory: memory.MemoryBackends }): Router {
  const r = Router();
  const me = (req: express.Request): User => req.user!;

  async function actorFor(req: express.Request, projectId: string) {
    await projectAccess(db, me(req), projectId);
    return { userId: me(req).id, tokenId: null, projectId } satisfies board.BoardActor;
  }
  async function entryActor(req: express.Request) {
    const id = uuidParam(req, "id", "Memory entry");
    return { id, actor: await actorFor(req, await memory.memoryProject(db, id)) };
  }

  r.get("/projects/:id/memory", async (req, res) => {
    const actor = await actorFor(req, uuidParam(req, "id", "Project"));
    const q = ListQuery.parse(req.query);
    const tags = await memory.memoryTags(db, actor.projectId);
    if (q.q) {
      const found = await memory.searchMemory(db, actor.projectId, { query: q.q, kinds: q.kinds, tags: q.tags, limit: q.limit }, backends);
      res.json({
        entries: found.hits.map((h) => memoryJson(h.entry)),
        total: found.hits.length,
        hits: found.hits.map((h) => ({ id: h.entry.id, score: h.score, matchedBy: h.matchedBy })),
        degraded: found.degraded,
        tags,
      });
      return;
    }
    const list = await memory.listMemory(db, actor.projectId, {
      kinds: q.kinds,
      tags: q.tags,
      status: q.status,
      pinned: q.pinned === undefined ? undefined : q.pinned === "true",
      limit: q.limit,
      offset: q.offset,
    });
    res.json({ entries: list.entries.map(memoryJson), total: list.total, tags });
  });

  r.post("/projects/:id/memory", async (req, res) => {
    const actor = await actorFor(req, uuidParam(req, "id", "Project"));
    const input = WriteMemoryInput.parse(req.body);
    const result = await memory.writeMemory(db, actor, input, backends);
    res.status(result.outcome === "duplicate" ? 200 : 201).json(writeJson(result));
  });

  r.get("/memory/:id", async (req, res) => {
    const { id, actor } = await entryActor(req);
    const { entries } = await memory.getMemory(db, actor.projectId, [id]);
    res.json(memoryJson(entries[0]!));
  });

  r.patch("/memory/:id", async (req, res) => {
    const { id, actor } = await entryActor(req);
    const input = EditMemoryInput.parse(req.body);
    res.json(writeJson(await memory.writeMemory(db, actor, { ...input, entryId: id }, backends)));
  });

  r.get("/memory/:id/revisions", async (req, res) => {
    const { id, actor } = await entryActor(req);
    const revisions = await memory.getRevisions(db, actor.projectId, id);
    res.json(revisions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })));
  });

  const OnOff = z.object({ on: z.boolean().default(true) });
  r.post("/memory/:id/pin", async (req, res) => {
    const { id, actor } = await entryActor(req);
    res.json(memoryJson(await memory.setPinned(db, actor, id, OnOff.parse(req.body ?? {}).on)));
  });
  r.post("/memory/:id/verify", async (req, res) => {
    const { id, actor } = await entryActor(req);
    res.json(memoryJson(await memory.setVerified(db, actor, id, OnOff.parse(req.body ?? {}).on)));
  });
  r.post("/memory/:id/archive", async (req, res) => {
    const { id, actor } = await entryActor(req);
    res.json(memoryJson(await memory.setArchived(db, actor, id, OnOff.parse(req.body ?? {}).on)));
  });

  // Promote a board message to memory (plan section 11).
  r.post("/messages/:id/promote", async (req, res) => {
    const messageId = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!messageId.success) throw new HubError(404, "not_found", "Message not found");
    const projectId = await board.messageProject(db, messageId.data);
    const actor = await actorFor(req, projectId);
    const input = PromoteMessageInput.parse(req.body);
    const source = await board.getThread(db, projectId, messageId.data);
    const message = source.root.id === messageId.data ? source.root : source.replies.find((m) => m.id === messageId.data)!;
    const result = await memory.writeMemory(
      db,
      actor,
      { kind: input.kind, title: input.title, body: input.body ?? message.body, tags: input.tags ?? message.tags, sourceMessageId: messageId.data, allowDuplicate: input.allowDuplicate },
      backends,
    );
    res.status(result.outcome === "duplicate" ? 200 : 201).json(writeJson(result));
  });

  // Embedding map (plan 10.5)
  r.get("/projects/:id/memory/map", async (req, res) => {
    const actor = await actorFor(req, uuidParam(req, "id", "Project"));
    res.json(await memory.memoryMap(db, actor.projectId, backends));
  });

  r.post("/projects/:id/memory/map/query", async (req, res) => {
    const actor = await actorFor(req, uuidParam(req, "id", "Project"));
    const { q } = z.object({ q: z.string().trim().min(1).max(500) }).parse(req.body);
    const found = await memory.searchMemory(db, actor.projectId, { query: q, limit: 10 }, backends);
    res.json({
      embedding: found.queryEmbedding?.map((x) => Math.round(x * 1e4) / 1e4) ?? null,
      results: found.hits.map((h) => h.entry.id),
      degraded: found.degraded,
    });
  });

  return r;
}
