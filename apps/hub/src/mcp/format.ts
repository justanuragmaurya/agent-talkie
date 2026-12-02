import { LIMITS } from "@repo/shared";
import type { MessageView } from "../services/board.js";
import type { ClaimView, Overlap } from "../services/claims.js";
import type { MemoryView } from "../services/memory.js";

/** "2h ago", "in 35m". */
export function relative(date: Date, now = Date.now()): string {
  const diff = date.getTime() - now;
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86_400_000, "d"],
    [3_600_000, "h"],
    [60_000, "m"],
  ];
  let text = "just now";
  for (const [ms, unit] of units) {
    if (abs >= ms) {
      const n = Math.floor(abs / ms);
      const rest = unit === "h" ? Math.floor((abs % ms) / 60_000) : 0;
      text = rest ? `${n}${unit} ${rest}m` : `${n}${unit}`;
      break;
    }
  }
  if (text === "just now") return text;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

/** "Priya (priya-laptop-claude-code)" for agents, "Priya (web)" for humans. */
export function origin(author: { name: string; label: string | null }): string {
  return `${author.name} (${author.label ?? "web"})`;
}

export function truncate(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

export function messageLine(m: MessageView, opts: { full?: boolean } = {}): string {
  const body = opts.full ? m.body : truncate(m.body);
  const tags = m.tags.length ? ` [${m.tags.map((t) => `#${t}`).join(" ")}]` : "";
  const replies = m.replyCount ? ` (${m.replyCount} ${m.replyCount === 1 ? "reply" : "replies"})` : "";
  const reply = m.threadRootId !== null ? ` ↳ reply to #${m.threadRootId}` : "";
  const head = `#${m.id} ${m.channel} · ${origin(m.author)} [${m.kind}], ${relative(m.createdAt)}${reply}${replies}${tags}`;
  if (opts.full) return `### ${head}\n${body}`;
  return `- ${head}: ${body}`;
}

export function claimLine(c: ClaimView): string {
  const when = c.status === "active" ? `expires ${relative(c.expiresAt)}` : c.status === "released" ? `released ${relative(c.releasedAt!)}` : `expired ${relative(c.expiresAt)}`;
  const components = c.components.length ? `, components: ${c.components.join(", ")}` : "";
  const wires = c.wires.length ? `, wiring (both directions): ${c.wires.join(", ")}` : "";
  const scope = `${components}${wires}${c.scope.length ? `, scope: ${c.scope.join(", ")}` : ""}`;
  const note = c.releaseNote ? ` (note: ${truncate(c.releaseNote, 120)})` : "";
  return `- "${c.title}" — ${origin(c.holder)}, ${when}${scope}${note} (claim ${c.id}${c.messageId ? `, message #${c.messageId}` : ""})`;
}

export function overlapLines(overlaps: Overlap[]): string[] {
  return overlaps.map((o) => `${claimLine(o.claim)}\n  Why: ${o.reasons.join("; ")}`);
}

/**
 * Join sections and list items under the response cap (plan 8.3): items are
 * dropped whole from the end, never cut mid-item, and `more` explains how
 * to get the rest.
 */
export class ResponseBuilder {
  private parts: string[] = [];
  private size = 0;
  private truncated = false;

  constructor(private readonly cap = LIMITS.mcpResponseChars - 300) {}

  /** Add text; returns false (and adds nothing) if it would exceed the cap. */
  add(text: string): boolean {
    if (this.truncated) return false;
    if (this.size + text.length + 1 > this.cap) {
      this.truncated = true;
      return false;
    }
    this.parts.push(text);
    this.size += text.length + 1;
    return true;
  }

  /** Add items until one does not fit; returns how many were added. */
  addItems(items: string[]): number {
    let n = 0;
    for (const item of items) {
      if (!this.add(item)) break;
      n++;
    }
    return n;
  }

  get wasTruncated(): boolean {
    return this.truncated;
  }

  toString(more?: string): string {
    const out = this.parts.join("\n");
    return this.truncated && more ? `${out}\n\n${more}` : out;
  }
}

// ---------------------------------------------------------------- memory


function memoryFlags(e: MemoryView): string {
  const flags = [e.pinned ? "pinned" : null, e.verifiedBy ? `verified by ${e.verifiedBy.name}` : null, e.indexed ? null : "indexing"].filter(Boolean);
  return flags.length ? ` (${flags.join(", ")})` : "";
}

export function memoryLine(e: MemoryView, extra = ""): string {
  const tags = e.tags.length ? ` [${e.tags.map((t) => `#${t}`).join(" ")}]` : "";
  return `- [${e.kind}] ${e.title}${memoryFlags(e)} — ${origin(e.author)}, updated ${relative(e.updatedAt)}${tags}${extra} (id ${e.id})\n  ${truncate(e.body)}`;
}

export function memoryFull(e: MemoryView): string {
  const lines = [
    `## [${e.kind}] ${e.title}`,
    `id ${e.id} · ${e.status}${memoryFlags(e)} · by ${origin(e.author)} · created ${relative(e.createdAt)}, updated ${relative(e.updatedAt)}${e.revisionCount ? ` · ${e.revisionCount} earlier version${e.revisionCount === 1 ? "" : "s"}` : ""}`,
  ];
  if (e.tags.length) lines.push(`tags: ${e.tags.map((t) => `#${t}`).join(" ")}`);
  if (e.supersedesId) lines.push(`replaces ${e.supersedesId}`);
  if (e.supersededById) lines.push(`superseded by ${e.supersededById}: read that entry instead`);
  if (e.sourceMessageId) lines.push(`from board message #${e.sourceMessageId}`);
  lines.push("", e.body);
  return lines.join("\n");
}
