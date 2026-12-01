import type { HubEvent } from "@repo/shared";
import pg from "pg";
import type { Logger } from "../logger.js";

export interface Subscriber {
  onEvent(event: HubEvent): void;
  /** The hub is shutting down: end the stream. */
  onClose(): void;
}

/**
 * One dedicated LISTEN connection per hub process (plan section 9), separate
 * from Prisma, fanning NOTIFY payloads out to subscribers by project.
 * Events are refetch signals only, so a missed event only delays an update;
 * after a reconnect every subscriber gets `resync` to refetch everything.
 */
export class EventHub {
  private client: pg.Client | null = null;
  private readonly subs = new Map<string, Set<Subscriber>>();
  private readonly global = new Set<(event: HubEvent & { projectId: string }) => void>();
  private stopped = false;
  private retryMs = 1000;
  private retryTimer: NodeJS.Timeout | null = null;
  private connectedOnce = false;

  constructor(
    private readonly databaseUrl: string,
    private readonly logger: Logger,
  ) {}

  async start(): Promise<void> {
    await this.connect();
  }

  /** Listen for one project's events; returns the unsubscribe function. */
  subscribe(projectId: string, sub: Subscriber): () => void {
    let set = this.subs.get(projectId);
    if (!set) this.subs.set(projectId, (set = new Set()));
    set.add(sub);
    return () => {
      set.delete(sub);
      if (set.size === 0) this.subs.delete(projectId);
    };
  }

  /** Every event in every project, for in-process workers (the memory indexer). */
  onAny(fn: (event: HubEvent & { projectId: string }) => void): () => void {
    this.global.add(fn);
    return () => this.global.delete(fn);
  }

  get subscriberCount(): number {
    let n = 0;
    for (const s of this.subs.values()) n += s.size;
    return n;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    for (const set of this.subs.values()) for (const s of set) s.onClose();
    this.subs.clear();
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => {});
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: this.databaseUrl });
    client.on("notification", (msg) => this.dispatch(msg.payload));
    client.on("error", (err) => {
      this.logger.warn({ err }, "event listener connection error");
      this.reconnect(client);
    });
    client.on("end", () => this.reconnect(client));
    try {
      await client.connect();
      await client.query("LISTEN hub_events");
    } catch (err) {
      this.logger.warn({ err, retryMs: this.retryMs }, "event listener could not connect; retrying");
      await client.end().catch(() => {});
      this.scheduleRetry();
      return;
    }
    this.client = client;
    this.retryMs = 1000;
    if (this.connectedOnce) {
      // Anything published while we were away was lost: tell everyone to refetch.
      this.broadcast({ t: "resync", id: "" });
    }
    this.connectedOnce = true;
    this.logger.debug("event listener connected");
  }

  private reconnect(client: pg.Client): void {
    if (this.stopped || this.client !== client) return;
    this.client = null;
    client.removeAllListeners();
    client.end().catch(() => {});
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
  }

  private dispatch(payload: string | undefined): void {
    if (!payload) return;
    let parsed: { p?: string; t?: string; id?: string };
    try {
      parsed = JSON.parse(payload) as typeof parsed;
    } catch {
      this.logger.warn({ payload }, "ignoring malformed event payload");
      return;
    }
    if (!parsed.p || !parsed.t) return;
    const event = { t: parsed.t, id: parsed.id ?? "" } as HubEvent;
    for (const fn of this.global) fn({ ...event, projectId: parsed.p });
    const set = this.subs.get(parsed.p);
    if (!set) return;
    for (const s of set) s.onEvent(event);
  }

  private broadcast(event: HubEvent): void {
    for (const set of this.subs.values()) for (const s of set) s.onEvent(event);
  }
}
