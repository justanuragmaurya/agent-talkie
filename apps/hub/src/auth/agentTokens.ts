import { type AuthInfo, OAuthError, OAuthErrorCode, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import type { Db } from "../db/client.js";
import type { Logger } from "../logger.js";
import { sha256 } from "./crypto.js";

/** Who is calling over MCP. The token alone decides the project (plan 7.3). */
export interface AgentContext {
  userId: string;
  userName: string;
  tokenId: string;
  label: string;
  projectId: string;
  projectSlug: string;
  projectName: string;
}

const TOKEN_SHAPE = /^hub_[a-z0-9]{8}_[A-Za-z0-9_-]{43}$/;

interface CacheEntry {
  ctx: AgentContext;
  tokenExpiresAt: number;
  cachedUntil: number;
}

export interface TokenVerifierOptions {
  /** Positive results are reused this long, so revocation takes effect within it. */
  cacheTtlMs?: number;
  /** last_used_at is written at most this often per token. */
  touchEveryMs?: number;
  logger?: Logger;
}

export class AgentTokenVerifier implements OAuthTokenVerifier {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly touched = new Map<string, number>();
  private readonly cacheTtlMs: number;
  private readonly touchEveryMs: number;

  constructor(
    private readonly db: Db,
    private readonly opts: TokenVerifierOptions = {},
  ) {
    this.cacheTtlMs = opts.cacheTtlMs ?? 30_000;
    this.touchEveryMs = opts.touchEveryMs ?? 60_000;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const ctx = await this.resolve(token);
    return {
      token,
      clientId: ctx.ctx.tokenId,
      scopes: ["mcp"],
      expiresAt: Math.floor(ctx.tokenExpiresAt / 1000),
      extra: { agent: ctx.ctx },
    };
  }

  private async resolve(token: string): Promise<CacheEntry> {
    if (!TOKEN_SHAPE.test(token)) throw invalid("Malformed token");
    const hash = sha256(token);
    const key = Buffer.from(hash).toString("hex");
    const now = Date.now();

    const cached = this.cache.get(key);
    if (cached && cached.cachedUntil > now && cached.tokenExpiresAt > now) {
      this.touch(cached.ctx.tokenId, now);
      return cached;
    }
    this.cache.delete(key);

    const row = await this.db.agentToken.findUnique({
      where: { tokenHash: hash },
      include: {
        user: { select: { id: true, name: true, status: true } },
        project: { select: { id: true, slug: true, name: true } },
      },
    });
    if (!row) throw invalid("Unknown token");
    if (row.revokedAt) throw invalid("This token has been revoked. Create a new one on the project's Connect page.");
    if (row.expiresAt.getTime() <= now) throw invalid("This token has expired. Renew it on the project's Connect page.");
    if (row.user.status !== "active") throw invalid("The token's owner has been deactivated.");
    const member = await this.db.projectMember.findUnique({
      where: { projectId_userId: { projectId: row.projectId, userId: row.userId } },
      select: { role: true },
    });
    if (!member) throw invalid("The token's owner is no longer a member of this project.");

    const entry: CacheEntry = {
      ctx: {
        userId: row.user.id,
        userName: row.user.name,
        tokenId: row.id,
        label: row.label,
        projectId: row.project.id,
        projectSlug: row.project.slug,
        projectName: row.project.name,
      },
      tokenExpiresAt: row.expiresAt.getTime(),
      cachedUntil: now + this.cacheTtlMs,
    };
    if (this.cacheTtlMs > 0) this.cache.set(key, entry);
    this.touch(row.id, now, row.lastUsedAt?.getTime());
    return entry;
  }

  /** Fire-and-forget last_used_at update, throttled per token. */
  private touch(tokenId: string, now: number, lastUsedFromDb?: number): void {
    const last = this.touched.get(tokenId) ?? lastUsedFromDb ?? 0;
    if (now - last < this.touchEveryMs) return;
    this.touched.set(tokenId, now);
    this.db.agentToken
      .update({ where: { id: tokenId }, data: { lastUsedAt: new Date(now) } })
      .catch((err: unknown) => this.opts.logger?.warn({ err, tokenId }, "could not update last_used_at"));
  }
}

function invalid(message: string): OAuthError {
  return new OAuthError(OAuthErrorCode.InvalidToken, message);
}

export function agentFromAuth(auth: AuthInfo | undefined): AgentContext {
  const agent = auth?.extra?.agent as AgentContext | undefined;
  if (!agent) throw new Error("MCP request reached a handler without a verified agent token");
  return agent;
}
