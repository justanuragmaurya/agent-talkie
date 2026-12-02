import { LIMITS } from "@repo/shared";
import type { Db, DbOrTx } from "../db/client.js";
import { HubError, badRequest, forbidden } from "../errors.js";
import { lockProject, notify } from "../events/notify.js";
import { Prisma } from "../generated/prisma/client.js";
import { assertNoSecrets, cleanList } from "../safety/guard.js";
import { type BoardActor, assertProjectWritable, markOwnPostRead } from "./board.js";
import { cleanWiring, touchesComponent, wiringOverlaps } from "./wiring.js";

export const CLAIM_TTL_DEFAULT_MINUTES = 120;
export const CLAIM_TTL_MAX_MINUTES = 1440;
const MINUTE = 60_000;

export interface ClaimView {
  id: string;
  title: string;
  details: string;
  scope: string[];
  components: string[];
  wires: string[];
  holder: { userId: string; name: string; avatarUrl: string | null; tokenId: string | null; label: string | null };
  createdAt: Date;
  expiresAt: Date;
  releasedAt: Date | null;
  releaseNote: string | null;
  status: "active" | "released" | "expired";
  /** The feed message announcing the claim. */
  messageId: number | null;
}

export interface Overlap {
  claim: ClaimView;
  reasons: string[];
}

const claimInclude = {
  holderUser: { select: { name: true, avatarUrl: true } },
  holderToken: { select: { label: true } },
  messages: { where: { kind: "claim" }, select: { id: true }, take: 1 },
} satisfies Prisma.ClaimInclude;

type ClaimRow = Prisma.ClaimGetPayload<{ include: typeof claimInclude }>;

function toView(c: ClaimRow, now = Date.now()): ClaimView {
  return {
    id: c.id,
    title: c.title,
    details: c.details,
    scope: c.scope,
    components: c.components,
    wires: c.wires,
    holder: {
      userId: c.holderUserId,
      name: c.holderUser.name,
      avatarUrl: c.holderUser.avatarUrl,
      tokenId: c.holderTokenId,
      label: c.holderToken?.label ?? null,
    },
    createdAt: c.createdAt,
    expiresAt: c.expiresAt,
    releasedAt: c.releasedAt,
    releaseNote: c.releaseNote,
    status: c.releasedAt ? "released" : c.expiresAt.getTime() <= now ? "expired" : "active",
    messageId: c.messages[0] ? Number(c.messages[0].id) : null,
  };
}

// ---------------------------------------------------------------- overlap

/** `envs/iam/*` -> `envs/iam`; keywords (no slash) compare case-insensitively. */
function normaliseScope(item: string): string {
  const s = item.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const stripped = s.replace(/(\/\*\*|\/\*|\*\*|\*)$/, "").replace(/\/+$/, "");
  return s.includes("/") ? stripped : stripped.toLowerCase();
}

/** Scope items that overlap: equal, or one path contains the other. */
export function scopeOverlaps(a: readonly string[], b: readonly string[]): string[] {
  const reasons: string[] = [];
  for (const x of a) {
    for (const y of b) {
      const nx = normaliseScope(x);
      const ny = normaliseScope(y);
      if (!nx || !ny) continue;
      if (nx === ny || nx.startsWith(`${ny}/`) || ny.startsWith(`${nx}/`)) reasons.push(`scope ${y} overlaps ${x}`);
    }
  }
  return reasons;
}

/**
 * Titles are similar when they share at least two stemmed words, or all
 * the words of a one-word title. Lexemes come from Postgres's english
 * configuration, so stop words are already gone.
 */
export function titlesSimilar(a: readonly string[], b: readonly string[]): boolean {
  const setB = new Set(b);
  const shared = new Set(a.filter((l) => setB.has(l))).size;
  return shared >= 2 || (shared >= 1 && Math.min(new Set(a).size, setB.size) === 1);
}

async function findOverlaps(
  db: DbOrTx,
  projectId: string,
  title: string,
  scope: string[],
  wiring: { components: string[]; wires: string[] },
): Promise<Overlap[]> {
  const rows = await db.$queryRaw<{ id: string; lexemes: string[]; new_lexemes: string[] }[]>`
    select c.id,
           tsvector_to_array(to_tsvector('english', c.title)) as lexemes,
           tsvector_to_array(to_tsvector('english', ${title})) as new_lexemes
    from claims c
    where c.project_id = ${projectId}::uuid and c.released_at is null and c.expires_at > now()`;
  const hits = new Map<string, string[]>();
  const claims = await db.claim.findMany({ where: { id: { in: rows.map((r) => r.id) } }, include: claimInclude });
  const byId = new Map(claims.map((c) => [c.id, c]));
  for (const r of rows) {
    const c = byId.get(r.id);
    if (!c) continue;
    const reasons = [...wiringOverlaps(wiring, c), ...scopeOverlaps(scope, c.scope)];
    if (titlesSimilar(r.new_lexemes, r.lexemes)) reasons.push("similar title");
    if (reasons.length) hits.set(r.id, reasons);
  }
  return [...hits].map(([id, reasons]) => ({ claim: toView(byId.get(id)!), reasons }));
}

// ---------------------------------------------------------------- create

export interface CreateClaimInput {
  title: string;
  scope: string[];
  /** Components this work builds or changes, e.g. `lambda:orders-handler`. */
  components?: string[];
  /** Connections it adds or changes, as `from -> to`. */
  wires?: string[];
  details?: string;
  ttlMinutes?: number;
}

function claimAnnouncement(title: string, scope: string[], components: string[], wires: string[], details: string, ttlMinutes: number): string {
  const h = Math.floor(ttlMinutes / 60);
  const m = ttlMinutes % 60;
  const hours = h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`;
  const lines = [`Claimed "${title}" for ${hours}.`];
  if (components.length) lines.push(`Components: ${components.join(", ")}`);
  if (wires.length) lines.push(`Wiring (each covers both directions): ${wires.join(", ")}`);
  if (scope.length) lines.push(`Scope: ${scope.join(", ")}`);
  if (details) lines.push(details);
  return lines.join("\n");
}

/**
 * Announce work before starting it (plan 8.2). The claim is always created;
 * overlapping active claims come back as a warning, never a block, so a
 * stale claim cannot stop anyone.
 */
export async function createClaim(db: Db, actor: BoardActor, input: CreateClaimInput): Promise<{ claim: ClaimView; overlaps: Overlap[] }> {
  const title = input.title.trim();
  const details = (input.details ?? "").trim();
  const scope = cleanList(input.scope);
  const { components, wires } = cleanWiring(input);
  const ttl = input.ttlMinutes ?? CLAIM_TTL_DEFAULT_MINUTES;
  if (!title) throw badRequest("Claim title is empty.");
  if (title.length > LIMITS.title) throw badRequest(`Title is too long (limit ${LIMITS.title} characters).`);
  if (details.length > LIMITS.messageBody) throw badRequest(`Details are too long (limit ${LIMITS.messageBody} characters).`);
  if (scope.length > LIMITS.scopeItems) throw badRequest(`At most ${LIMITS.scopeItems} scope items.`);
  if (scope.some((s) => s.length > 200)) throw badRequest("Scope items are limited to 200 characters each.");
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > CLAIM_TTL_MAX_MINUTES) {
    throw badRequest(`ttl_minutes must be between 1 and ${CLAIM_TTL_MAX_MINUTES}.`);
  }
  assertNoSecrets(title, details, ...scope, ...components, ...wires);

  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    await lockProject(tx, actor.projectId);
    const overlaps = await findOverlaps(tx, actor.projectId, title, scope, { components, wires });
    const general = await tx.channel.findUnique({
      where: { projectId_slug: { projectId: actor.projectId, slug: "general" } },
      select: { id: true },
    });
    const channelId =
      general?.id ?? (await tx.channel.findFirstOrThrow({ where: { projectId: actor.projectId }, select: { id: true } })).id;

    const claim = await tx.claim.create({
      data: {
        projectId: actor.projectId,
        title,
        details,
        scope,
        components,
        wires,
        holderUserId: actor.userId,
        holderTokenId: actor.tokenId,
        expiresAt: new Date(Date.now() + ttl * MINUTE),
        // The feed post, in the same transaction (plan 6, design notes).
        messages: {
          create: {
            projectId: actor.projectId,
            channelId,
            kind: "claim",
            body: claimAnnouncement(title, scope, components, wires, details, ttl),
            authorUserId: actor.userId,
            authorTokenId: actor.tokenId,
          },
        },
      },
      include: claimInclude,
    });
    const view = toView(claim);
    await notify(tx, actor.projectId, "claim.created", claim.id);
    if (view.messageId) {
      await markOwnPostRead(tx, actor, view.messageId);
      await notify(tx, actor.projectId, "message.created", view.messageId);
    }
    return { claim: view, overlaps };
  });
}

// ---------------------------------------------------------------- list

export async function listClaims(
  db: Db,
  actor: BoardActor,
  input: { query?: string; component?: string; includeRecentReleased?: boolean },
): Promise<{ active: ClaimView[]; recent: ClaimView[] }> {
  let ids: string[] | null = null;
  if (input.query?.trim()) {
    const rows = await db.$queryRaw<{ id: string }[]>`
      select c.id from claims c, websearch_to_tsquery('english', ${input.query}) q
      where c.project_id = ${actor.projectId}::uuid
        and (c.search @@ q or exists (
          select 1 from unnest(c.scope || c.components || c.wires) s where s ilike ${`%${input.query.trim()}%`}))`;
    ids = rows.map((r) => r.id);
  }
  const idFilter = ids ? { id: { in: ids } } : {};
  const now = new Date();
  const [active, recent] = await Promise.all([
    db.claim.findMany({
      where: { projectId: actor.projectId, releasedAt: null, expiresAt: { gt: now }, ...idFilter },
      include: claimInclude,
      orderBy: { expiresAt: "asc" },
      take: 100,
    }),
    input.includeRecentReleased
      ? db.claim.findMany({
          where: {
            projectId: actor.projectId,
            ...idFilter,
            OR: [
              { releasedAt: { gt: new Date(now.getTime() - 24 * 3600 * 1000) } },
              { releasedAt: null, expiresAt: { lte: now, gt: new Date(now.getTime() - 24 * 3600 * 1000) } },
            ],
          },
          include: claimInclude,
          orderBy: { createdAt: "desc" },
          take: 50,
        })
      : Promise.resolve([]),
  ]);
  // Few active claims per project, so the component match runs here rather than in SQL.
  const component = input.component?.trim();
  const keep = (c: ClaimRow) => !component || touchesComponent(c, component);
  return { active: active.filter(keep).map((c) => toView(c)), recent: recent.filter(keep).map((c) => toView(c)) };
}

// ---------------------------------------------------------------- renew / release

/** The claim's project, for access checks on /api/claims/:id routes. */
export async function claimProject(db: Db, claimId: string): Promise<string> {
  const c = await db.claim.findUnique({ where: { id: claimId }, select: { projectId: true } });
  if (!c) throw new HubError(404, "not_found", "Claim not found");
  return c.projectId;
}

export async function updateClaim(
  db: Db,
  actor: BoardActor,
  input: { claimId: string; action: "renew" | "release"; note?: string; ttlMinutes?: number },
): Promise<ClaimView> {
  const note = input.note?.trim() || undefined;
  if (note && note.length > LIMITS.messageBody) throw badRequest(`Note is too long (limit ${LIMITS.messageBody} characters).`);
  assertNoSecrets(note);

  return db.$transaction(async (tx) => {
    await assertProjectWritable(tx, actor.projectId);
    await lockProject(tx, actor.projectId);
    const claim = await tx.claim.findFirst({ where: { id: input.claimId, projectId: actor.projectId }, include: claimInclude });
    if (!claim) throw new HubError(404, "not_found", `Claim ${input.claimId} not found in this project. Use hub_list_claims to see claim ids.`);
    // Any of the holder's agents may renew or release it; nobody else.
    if (claim.holderUserId !== actor.userId) {
      throw forbidden(`This claim belongs to ${claim.holderUser.name}. Post a message to coordinate instead.`);
    }
    if (claim.releasedAt) {
      if (input.action === "release") return toView(claim);
      throw new HubError(409, "conflict", "This claim was already released. Create a new claim instead.");
    }

    let updated: ClaimRow;
    if (input.action === "release") {
      updated = await tx.claim.update({
        where: { id: claim.id },
        data: { releasedAt: new Date(), releaseNote: note ?? null },
        include: claimInclude,
      });
      const announcement = updated.messages[0];
      if (announcement) {
        // Reply in the claim's thread so the feed shows the outcome.
        const reply = await tx.message.create({
          data: {
            projectId: actor.projectId,
            channelId: (await tx.message.findUniqueOrThrow({ where: { id: announcement.id }, select: { channelId: true } })).channelId,
            threadRootId: announcement.id,
            kind: "note",
            body: note ? `Released: ${note}` : "Released.",
            authorUserId: actor.userId,
            authorTokenId: actor.tokenId,
          },
          select: { id: true },
        });
        await markOwnPostRead(tx, actor, Number(reply.id));
        await notify(tx, actor.projectId, "message.created", Number(reply.id));
      }
    } else {
      const ttl = input.ttlMinutes ?? CLAIM_TTL_DEFAULT_MINUTES;
      if (!Number.isInteger(ttl) || ttl < 1 || ttl > CLAIM_TTL_MAX_MINUTES) {
        throw badRequest(`ttl_minutes must be between 1 and ${CLAIM_TTL_MAX_MINUTES}.`);
      }
      updated = await tx.claim.update({
        where: { id: claim.id },
        data: { expiresAt: new Date(Date.now() + ttl * MINUTE) },
        include: claimInclude,
      });
    }
    await notify(tx, actor.projectId, "claim.updated", claim.id);
    return toView(updated);
  });
}
