import type { Db } from "../db/client.js";
import type { User } from "../generated/prisma/client.js";
import { randomToken, sha256 } from "./crypto.js";

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Slide the expiry forward once a session is this old, not on every request. */
const SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface SessionLookup {
  user: User;
  /** Set when the expiry moved; the caller re-sends the cookie. */
  renewedUntil: Date | null;
}

export async function createSession(db: Db, userId: string): Promise<{ value: string; expiresAt: Date }> {
  const value = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.$transaction([
    // Opportunistic cleanup of this user's dead sessions.
    db.session.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } }),
    db.session.create({ data: { idHash: sha256(value), userId, expiresAt } }),
  ]);
  return { value, expiresAt };
}

/** The signed-in, active user for a cookie value, sliding the expiry (7 days). */
export async function lookupSession(db: Db, value: string): Promise<SessionLookup | null> {
  const idHash = sha256(value);
  const session = await db.session.findUnique({ where: { idHash }, include: { user: true } });
  const now = Date.now();
  if (!session || session.expiresAt.getTime() <= now || session.user.status !== "active") return null;

  let renewedUntil: Date | null = null;
  if (session.expiresAt.getTime() - now < SESSION_TTL_MS - SLIDE_AFTER_MS) {
    renewedUntil = new Date(now + SESSION_TTL_MS);
    await db.session.update({ where: { idHash }, data: { expiresAt: renewedUntil } });
  }
  return { user: session.user, renewedUntil };
}

export async function destroySession(db: Db, value: string): Promise<void> {
  await db.session.deleteMany({ where: { idHash: sha256(value) } });
}
