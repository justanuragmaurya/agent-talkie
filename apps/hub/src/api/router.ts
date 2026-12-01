import express, { Router } from "express";
import * as z from "zod/v4";
import {
  AddMemberInput,
  type Channel,
  CreateChannelInput,
  CreateProjectInput,
  CreateTokenInput,
  type Me,
  TOKEN_MAX_TTL_DAYS,
  UpdateProjectInput,
} from "@repo/shared";
import { csrfProtection, requireUser } from "../auth/middleware.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { notFound } from "../errors.js";
import type { User } from "../generated/prisma/client.js";
import { projectAccess } from "../services/access.js";
import * as boardService from "../services/board.js";
import * as projects from "../services/projects.js";
import * as tokens from "../services/tokens.js";
import type { EventHub } from "../events/listener.js";
import type { MemoryBackends } from "../services/memory.js";
import { boardRouter } from "./board.js";
import { memoryRouter } from "./memory.js";
import { uuidParam } from "./params.js";

const RenewTokenInput = z.object({ ttlDays: z.number().int().min(1).max(TOKEN_MAX_TTL_DAYS).optional() });

/** REST API for the UI (plan section 9). Session cookie and CSRF required. */
export function apiRouter({ config, db, events, memory }: { config: Config; db: Db; events: EventHub | null; memory: MemoryBackends }): Router {
  const r = Router();
  r.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  r.use(requireUser);
  r.use(csrfProtection(config.HUB_BASE_URL));
  r.use(express.json({ limit: "100kb" }));

  // `requireUser` guarantees this.
  const me = (req: express.Request): User => req.user!;

  r.get("/me", (req, res) => {
    const u = me(req);
    const body: Me = { id: u.id, email: u.email, name: u.name, avatarUrl: u.avatarUrl, role: u.role };
    res.json(body);
  });

  // Projects
  r.get("/projects", async (req, res) => {
    res.json(await projects.listProjects(db, me(req)));
  });
  r.post("/projects", async (req, res) => {
    res.status(201).json(await projects.createProject(db, me(req), CreateProjectInput.parse(req.body)));
  });
  r.get("/projects/:id", async (req, res) => {
    res.json(await projects.getProject(db, me(req), uuidParam(req, "id", "Project")));
  });
  r.patch("/projects/:id", async (req, res) => {
    const input = UpdateProjectInput.parse(req.body);
    res.json(await projects.updateProject(db, me(req), uuidParam(req, "id", "Project"), input));
  });
  r.post("/projects/:id/archive", async (req, res) => {
    res.json(await projects.archiveProject(db, me(req), uuidParam(req, "id", "Project")));
  });

  // Members
  r.get("/projects/:id/members", async (req, res) => {
    res.json(await projects.listMembers(db, me(req), uuidParam(req, "id", "Project")));
  });
  r.post("/projects/:id/members", async (req, res) => {
    const input = AddMemberInput.parse(req.body);
    res.status(201).json(await projects.addMember(db, me(req), uuidParam(req, "id", "Project"), input));
  });
  r.delete("/projects/:id/members/:userId", async (req, res) => {
    await projects.removeMember(db, me(req), uuidParam(req, "id", "Project"), uuidParam(req, "userId", "Member"));
    res.status(204).end();
  });

  // Channels
  const channelJson = (c: Awaited<ReturnType<typeof boardService.listChannels>>[number]): Channel => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    createdAt: c.createdAt.toISOString(),
  });
  r.get("/projects/:id/channels", async (req, res) => {
    const access = await projectAccess(db, me(req), uuidParam(req, "id", "Project"));
    res.json((await boardService.listChannels(db, access.project.id)).map(channelJson));
  });
  r.post("/projects/:id/channels", async (req, res) => {
    // Any member may add a channel (plan 7.4: post, reply, claim).
    const access = await projectAccess(db, me(req), uuidParam(req, "id", "Project"));
    const input = CreateChannelInput.parse(req.body);
    res.status(201).json(channelJson(await boardService.createChannel(db, access.project.id, input)));
  });

  // Agent tokens
  r.get("/projects/:id/tokens", async (req, res) => {
    res.json(await tokens.listTokens(db, me(req), uuidParam(req, "id", "Project")));
  });
  r.post("/projects/:id/tokens", async (req, res) => {
    const input = CreateTokenInput.parse(req.body);
    const created = await tokens.createToken(db, me(req), uuidParam(req, "id", "Project"), input, config.TOKEN_TTL_DAYS);
    res.status(201).json(created);
  });
  r.post("/tokens/:id/revoke", async (req, res) => {
    res.json(await tokens.revokeToken(db, me(req), uuidParam(req, "id", "Token")));
  });
  r.post("/tokens/:id/renew", async (req, res) => {
    const { ttlDays } = RenewTokenInput.parse(req.body ?? {});
    res.json(await tokens.renewToken(db, me(req), uuidParam(req, "id", "Token"), ttlDays ?? config.TOKEN_TTL_DAYS));
  });

  r.use(boardRouter({ db, events }));
  r.use(memoryRouter({ db, memory }));

  r.use(() => {
    throw notFound("API route");
  });
  return r;
}
