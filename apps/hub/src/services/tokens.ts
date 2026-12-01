import { randomInt } from "node:crypto";
import type { AgentTokenInfo, CreateTokenInput, CreatedAgentToken, TokenStatus } from "@repo/shared";
import { randomToken, sha256 } from "../auth/crypto.js";
import type { Db } from "../db/client.js";
import { forbidden, notFound } from "../errors.js";
import type { AgentToken, User } from "../generated/prisma/client.js";
import { type Actor, projectAccess, requireNotArchived } from "./access.js";
import { audit } from "./audit.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PREFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * `hub_<8-char prefix>_<43-char secret>` (plan 7.3). The prefix is
 * lowercase alphanumeric so the token splits unambiguously on `_`; the
 * secret is 32 random bytes in base64url. Only the SHA-256 of the whole
 * token is stored.
 */
export function generateAgentToken(): { token: string; prefix: string; hash: Uint8Array<ArrayBuffer> } {
  let prefix = "";
  for (let i = 0; i < 8; i++) prefix += PREFIX_ALPHABET[randomInt(PREFIX_ALPHABET.length)];
  const token = `hub_${prefix}_${randomToken(32)}`;
  return { token, prefix, hash: sha256(token) };
}

export function tokenStatus(t: Pick<AgentToken, "revokedAt" | "expiresAt">, now = Date.now()): TokenStatus {
  if (t.revokedAt) return "revoked";
  if (t.expiresAt.getTime() <= now) return "expired";
  return "active";
}

function toInfo(t: AgentToken & { user: Pick<User, "name"> }): AgentTokenInfo {
  return {
    id: t.id,
    label: t.label,
    prefix: t.tokenPrefix,
    userId: t.userId,
    userName: t.user.name,
    createdAt: t.createdAt.toISOString(),
    expiresAt: t.expiresAt.toISOString(),
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    revokedAt: t.revokedAt?.toISOString() ?? null,
    status: tokenStatus(t),
  };
}

/** Your own tokens; project owners and org admins see everyone's. */
export async function listTokens(db: Db, actor: Actor, projectId: string): Promise<AgentTokenInfo[]> {
  const access = await projectAccess(db, actor, projectId);
  const rows = await db.agentToken.findMany({
    where: { projectId, ...(access.canManage ? {} : { userId: actor.id }) },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toInfo);
}

export async function createToken(
  db: Db,
  actor: Actor,
  projectId: string,
  input: CreateTokenInput,
  defaultTtlDays: number,
): Promise<CreatedAgentToken> {
  const access = await projectAccess(db, actor, projectId);
  // Tokens act as a member, so admins must join the project first.
  if (!access.myRole) throw forbidden("Join the project before creating a token for it");
  requireNotArchived(access);
  const { token, prefix, hash } = generateAgentToken();
  const ttlDays = input.ttlDays ?? defaultTtlDays;
  const row = await db.$transaction(async (tx) => {
    const row = await tx.agentToken.create({
      data: {
        userId: actor.id,
        projectId,
        label: input.label,
        tokenPrefix: prefix,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + ttlDays * DAY_MS),
      },
      include: { user: { select: { name: true } } },
    });
    await audit(tx, {
      action: "token.create",
      userId: actor.id,
      tokenId: row.id,
      projectId,
      detail: { label: input.label, prefix, ttlDays },
    });
    return row;
  });
  return { ...toInfo(row), token };
}

async function loadTokenForActor(db: Db, actor: Actor, tokenId: string) {
  const token = await db.agentToken.findUnique({ where: { id: tokenId }, include: { user: { select: { name: true } } } });
  if (!token) throw notFound("Token");
  // Throws "not found" if the actor cannot see the project.
  const access = await projectAccess(db, actor, token.projectId).catch(() => {
    throw notFound("Token");
  });
  const own = token.userId === actor.id;
  if (!own && !access.canManage) throw notFound("Token");
  return { token, access, own };
}

/** Revoke your own token, or anyone's in a project you manage. Idempotent. */
export async function revokeToken(db: Db, actor: Actor, tokenId: string): Promise<AgentTokenInfo> {
  const { token } = await loadTokenForActor(db, actor, tokenId);
  if (token.revokedAt) return toInfo(token);
  const row = await db.$transaction(async (tx) => {
    const row = await tx.agentToken.update({
      where: { id: tokenId },
      data: { revokedAt: new Date() },
      include: { user: { select: { name: true } } },
    });
    await audit(tx, {
      action: "token.revoke",
      userId: actor.id,
      tokenId,
      projectId: token.projectId,
      detail: { label: token.label, ownerId: token.userId },
    });
    return row;
  });
  return toInfo(row);
}

/** Push your own token's expiry to `ttlDays` from now. Revoked tokens stay revoked. */
export async function renewToken(
  db: Db,
  actor: Actor,
  tokenId: string,
  ttlDays: number,
): Promise<AgentTokenInfo> {
  const { token, access, own } = await loadTokenForActor(db, actor, tokenId);
  if (!own) throw forbidden("You can only renew your own tokens");
  if (token.revokedAt) throw forbidden("This token is revoked. Create a new one.");
  if (!access.myRole) throw forbidden("You are no longer a member of this project");
  requireNotArchived(access);
  const row = await db.$transaction(async (tx) => {
    const row = await tx.agentToken.update({
      where: { id: tokenId },
      data: { expiresAt: new Date(Date.now() + ttlDays * DAY_MS) },
      include: { user: { select: { name: true } } },
    });
    await audit(tx, { action: "token.renew", userId: actor.id, tokenId, projectId: token.projectId, detail: { ttlDays } });
    return row;
  });
  return toInfo(row);
}
