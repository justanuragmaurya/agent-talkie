import type { DbOrTx } from "../db/client.js";
import { forbidden, notFound } from "../errors.js";
import type { Project, ProjectRole, User } from "../generated/prisma/client.js";

/** The signed-in human making a request. */
export type Actor = Pick<User, "id" | "role">;

export interface ProjectAccess {
  project: Project;
  /** Null when an org admin acts on a project they are not a member of. */
  myRole: ProjectRole | null;
  /** Org admins and project owners (plan 7.4). */
  canManage: boolean;
}

/**
 * Load a project the actor may see. Non-members get "not found" rather than
 * "forbidden" so project ids do not leak.
 */
export async function projectAccess(db: DbOrTx, actor: Actor, projectId: string): Promise<ProjectAccess> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    include: { members: { where: { userId: actor.id }, select: { role: true } } },
  });
  const myRole = project?.members[0]?.role ?? null;
  if (!project || (myRole === null && actor.role !== "admin")) throw notFound("Project");
  const { members: _members, ...rest } = project;
  return { project: rest, myRole, canManage: actor.role === "admin" || myRole === "owner" };
}

export function requireManage(access: ProjectAccess): void {
  if (!access.canManage) throw forbidden("Only project owners and org admins can do this");
}

export function requireNotArchived(access: ProjectAccess): void {
  if (access.project.archivedAt) throw forbidden("This project is archived");
}
