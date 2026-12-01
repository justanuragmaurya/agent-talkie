import type { AddMemberInput, CreateProjectInput, Member, ProjectSummary, UpdateProjectInput } from "@repo/shared";
import { type Db, type Tx, isUniqueViolation } from "../db/client.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { Project, ProjectRole } from "../generated/prisma/client.js";
import { type Actor, type ProjectAccess, projectAccess, requireManage, requireNotArchived } from "./access.js";
import { audit } from "./audit.js";

export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "project"
  );
}

function toSummary(p: Project, myRole: ProjectRole | null, canManage: boolean, memberCount: number): ProjectSummary {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    myRole,
    canManage,
    memberCount,
    createdAt: p.createdAt.toISOString(),
    archivedAt: p.archivedAt?.toISOString() ?? null,
  };
}

/** Projects the actor belongs to; org admins see every project. */
export async function listProjects(db: Db, actor: Actor): Promise<ProjectSummary[]> {
  const projects = await db.project.findMany({
    where: actor.role === "admin" ? {} : { members: { some: { userId: actor.id } } },
    include: {
      members: { where: { userId: actor.id }, select: { role: true } },
      _count: { select: { members: true } },
    },
    orderBy: [{ archivedAt: { sort: "desc", nulls: "first" } }, { name: "asc" }],
  });
  return projects.map((p) => {
    const myRole = p.members[0]?.role ?? null;
    return toSummary(p, myRole, actor.role === "admin" || myRole === "owner", p._count.members);
  });
}

async function summaryFor(db: Db, access: ProjectAccess): Promise<ProjectSummary> {
  const memberCount = await db.projectMember.count({ where: { projectId: access.project.id } });
  return toSummary(access.project, access.myRole, access.canManage, memberCount);
}

export async function getProject(db: Db, actor: Actor, projectId: string): Promise<ProjectSummary> {
  return summaryFor(db, await projectAccess(db, actor, projectId));
}

/** Any member can create a project and becomes its owner (plan 7.4). */
export async function createProject(db: Db, actor: Actor, input: CreateProjectInput): Promise<ProjectSummary> {
  const slug = input.slug ?? slugify(input.name);
  try {
    const project = await db.$transaction(async (tx) => {
      const project = await tx.project.create({
        data: {
          slug,
          name: input.name,
          description: input.description ?? "",
          createdById: actor.id,
          members: { create: { userId: actor.id, role: "owner" } },
          // Agents post to `general` unless they name another channel.
          channels: { create: { slug: "general", name: "General" } },
        },
      });
      await audit(tx, { action: "project.create", userId: actor.id, projectId: project.id, detail: { slug } });
      return project;
    });
    return toSummary(project, "owner", true, 1);
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`The slug "${slug}" is taken. Choose another.`);
    throw err;
  }
}

export async function updateProject(
  db: Db,
  actor: Actor,
  projectId: string,
  input: UpdateProjectInput,
): Promise<ProjectSummary> {
  const access = await projectAccess(db, actor, projectId);
  requireManage(access);
  requireNotArchived(access);
  const project = await db.$transaction(async (tx) => {
    const project = await tx.project.update({ where: { id: projectId }, data: input });
    await audit(tx, { action: "project.update", userId: actor.id, projectId, detail: { fields: Object.keys(input) } });
    return project;
  });
  return summaryFor(db, { ...access, project });
}

export async function archiveProject(db: Db, actor: Actor, projectId: string): Promise<ProjectSummary> {
  const access = await projectAccess(db, actor, projectId);
  requireManage(access);
  if (access.project.archivedAt) return summaryFor(db, access);
  const project = await db.$transaction(async (tx) => {
    const project = await tx.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    await audit(tx, { action: "project.archive", userId: actor.id, projectId });
    return project;
  });
  return summaryFor(db, { ...access, project });
}

// ---------------------------------------------------------------- members

export async function listMembers(db: Db, actor: Actor, projectId: string): Promise<Member[]> {
  await projectAccess(db, actor, projectId);
  const rows = await db.projectMember.findMany({
    where: { projectId },
    include: { user: true },
    orderBy: [{ role: "asc" }, { user: { name: "asc" } }],
  });
  return rows.map((m) => ({
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    avatarUrl: m.user.avatarUrl,
    role: m.role,
  }));
}

/**
 * Add someone by email, or change their role if already a member. They must
 * have signed in once, since users are created from their Google account.
 */
export async function addMember(
  db: Db,
  actor: Actor,
  projectId: string,
  input: { email: string; role: NonNullable<AddMemberInput["role"]> },
): Promise<Member> {
  const access = await projectAccess(db, actor, projectId);
  requireManage(access);
  requireNotArchived(access);
  const user = await db.user.findUnique({ where: { email: input.email } });
  if (!user) {
    throw badRequest(`No one with the email ${input.email} has signed in yet. Ask them to sign in once, then add them.`);
  }
  if (user.status !== "active") throw badRequest(`${input.email} is deactivated.`);

  await db.$transaction(async (tx) => {
    const existing = await tx.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: user.id } } });
    if (existing?.role === "owner" && input.role !== "owner") await assertAnotherOwner(tx, projectId, user.id);
    await tx.projectMember.upsert({
      where: { projectId_userId: { projectId, userId: user.id } },
      create: { projectId, userId: user.id, role: input.role },
      update: { role: input.role },
    });
    await audit(tx, {
      action: "member.add",
      userId: actor.id,
      projectId,
      detail: { memberId: user.id, email: user.email, role: input.role, previousRole: existing?.role ?? null },
    });
  });
  return { userId: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl, role: input.role };
}

/**
 * Remove a member (owners and admins), or leave (anyone, themselves). Their
 * agent tokens for this project are revoked in the same transaction.
 */
export async function removeMember(db: Db, actor: Actor, projectId: string, userId: string): Promise<void> {
  const access = await projectAccess(db, actor, projectId);
  if (userId !== actor.id) requireManage(access);
  await db.$transaction(async (tx) => {
    const member = await tx.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
    if (!member) throw notFound("Member");
    if (member.role === "owner") await assertAnotherOwner(tx, projectId, userId);
    await tx.projectMember.delete({ where: { projectId_userId: { projectId, userId } } });
    const revoked = await tx.agentToken.updateMany({
      where: { projectId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await audit(tx, {
      action: "member.remove",
      userId: actor.id,
      projectId,
      detail: { memberId: userId, tokensRevoked: revoked.count },
    });
  });
}

async function assertAnotherOwner(tx: Tx, projectId: string, userId: string): Promise<void> {
  const others = await tx.projectMember.count({ where: { projectId, role: "owner", userId: { not: userId } } });
  if (others === 0) throw conflict("A project needs at least one owner. Make someone else an owner first.");
}
