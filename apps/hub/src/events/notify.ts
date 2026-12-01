import type { HubEventType as SharedEventType } from "@repo/shared";
import type { DbOrTx } from "../db/client.js";

export type HubEventType = Exclude<SharedEventType, "resync">;

/**
 * Signal a change to every hub process (plan section 9). Called inside the
 * write transaction, so Postgres delivers it only if the transaction
 * commits. Payloads carry ids only; listeners refetch.
 */
export async function notify(db: DbOrTx, projectId: string, type: HubEventType, id: string | number): Promise<void> {
  const payload = JSON.stringify({ p: projectId, t: type, id: String(id) });
  await db.$executeRaw`select pg_notify('hub_events', ${payload})`;
}

/** Serialise writes within one project so message ids are handed out in commit order. */
export async function lockProject(db: DbOrTx, projectId: string): Promise<void> {
  await db.$executeRaw`select pg_advisory_xact_lock(hashtext(${projectId}))`;
}
