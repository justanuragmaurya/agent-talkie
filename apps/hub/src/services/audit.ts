import type { DbOrTx } from "../db/client.js";
import type { Prisma } from "../generated/prisma/client.js";

export type AuditAction =
  | "user.sign_in"
  | "user.bootstrap_admin"
  | "project.create"
  | "project.update"
  | "project.archive"
  | "member.add"
  | "member.remove"
  | "token.create"
  | "token.revoke"
  | "token.renew";

/** Record who did what. Call inside the same transaction as the change. */
export async function audit(
  db: DbOrTx,
  entry: {
    action: AuditAction;
    userId?: string | null;
    tokenId?: string | null;
    projectId?: string | null;
    detail?: Prisma.InputJsonObject;
  },
): Promise<void> {
  await db.auditLog.create({
    data: {
      action: entry.action,
      userId: entry.userId ?? null,
      tokenId: entry.tokenId ?? null,
      projectId: entry.projectId ?? null,
      detail: entry.detail ?? {},
    },
  });
}
