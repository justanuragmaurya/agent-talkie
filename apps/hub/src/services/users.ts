import type { Db } from "../db/client.js";
import type { User } from "../generated/prisma/client.js";
import type { GoogleIdentity } from "../auth/google.js";
import { audit } from "./audit.js";

export type SignInResult = { ok: true; user: User } | { ok: false; reason: "deactivated" | "email_taken" };

/**
 * Create or update the user for a verified Google identity (plan 7.2 step 3).
 *
 * The first admin is BOOTSTRAP_ADMIN_EMAIL when set, otherwise the first
 * person ever to sign in. A transaction-scoped advisory lock serialises
 * first sign-ins so two people cannot both become the bootstrap admin.
 */
export async function signInWithGoogle(
  db: Db,
  id: GoogleIdentity,
  opts: { bootstrapAdminEmail?: string | undefined },
): Promise<SignInResult> {
  const bootstrapEmail = opts.bootstrapAdminEmail?.toLowerCase();
  const isBootstrapEmail = bootstrapEmail !== undefined && id.email.toLowerCase() === bootstrapEmail;

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`select pg_advisory_xact_lock(hashtext('hub.sign_in'))`;

    const existing = await tx.user.findUnique({ where: { googleSub: id.sub } });
    if (existing) {
      if (existing.status === "deactivated") return { ok: false, reason: "deactivated" } as const;
      const promote = isBootstrapEmail && existing.role !== "admin";
      const user = await tx.user.update({
        where: { id: existing.id },
        data: {
          email: id.email,
          name: id.name,
          avatarUrl: id.picture,
          lastLoginAt: new Date(),
          ...(promote ? { role: "admin" } : {}),
        },
      });
      if (promote) await audit(tx, { action: "user.bootstrap_admin", userId: user.id });
      await audit(tx, { action: "user.sign_in", userId: user.id });
      return { ok: true, user } as const;
    }

    // Same email under a different Google account id (e.g. the account was
    // deleted and recreated). Refuse rather than silently take over the row.
    if (await tx.user.findUnique({ where: { email: id.email } })) {
      return { ok: false, reason: "email_taken" } as const;
    }

    const makeAdmin = bootstrapEmail !== undefined ? isBootstrapEmail : (await tx.user.count()) === 0;
    const user = await tx.user.create({
      data: {
        googleSub: id.sub,
        email: id.email,
        name: id.name,
        avatarUrl: id.picture,
        role: makeAdmin ? "admin" : "member",
        lastLoginAt: new Date(),
      },
    });
    if (makeAdmin) await audit(tx, { action: "user.bootstrap_admin", userId: user.id });
    await audit(tx, { action: "user.sign_in", userId: user.id, detail: { firstSignIn: true } });
    return { ok: true, user } as const;
  });
}
