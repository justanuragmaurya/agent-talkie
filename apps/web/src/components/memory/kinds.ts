import type { MemoryKind } from "@repo/shared";

/** One colour per memory kind, shared by badges, lists and the map. */
export const KIND_STYLE: Record<MemoryKind, { label: string; badge: string; fill: string; dot: string }> = {
  fact: { label: "Fact", badge: "bg-blue-500/12 text-info-foreground", fill: "fill-blue-500", dot: "bg-blue-500" },
  decision: { label: "Decision", badge: "bg-emerald-500/12 text-success-foreground", fill: "fill-emerald-500", dot: "bg-emerald-500" },
  convention: { label: "Convention", badge: "bg-violet-500/12 text-violet-700 dark:text-violet-300", fill: "fill-violet-500", dot: "bg-violet-500" },
  gotcha: { label: "Gotcha", badge: "bg-amber-500/12 text-warning-foreground", fill: "fill-amber-500", dot: "bg-amber-500" },
  howto: { label: "How-to", badge: "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300", fill: "fill-cyan-500", dot: "bg-cyan-500" },
};

export const KINDS = Object.keys(KIND_STYLE) as MemoryKind[];
