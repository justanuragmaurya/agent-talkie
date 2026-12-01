import type { MapQueryResponse, MemoryKind, ProjectSummary } from "@repo/shared";
import { Map as MapIcon, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "../components/AppShell";
import { LiveIndicator } from "../components/board/LiveIndicator";
import { KIND_STYLE, KINDS } from "../components/memory/kinds";
import { MemoryDetail } from "../components/memory/MemoryDetail";
import { type EditorMode, MemoryEditor } from "../components/memory/MemoryEditor";
import { Dialog, EmptyState, ErrorText, Input, Select, Spinner, cx } from "../components/ui";
import { errorMessage } from "../lib/api";
import { type Point2, type Projection, projectVectors } from "../lib/projection";
import { useMapQuery, useMemoryMap } from "../lib/queries";
import { useMediaQuery } from "../lib/useMediaQuery";
import { MemoryTabs } from "./ProjectMemory";

const W = 1000;
const H = 620;
const PAD = 40;

function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function ProjectMemoryMap() {
  const project = useOutletContext<ProjectSummary>();
  const [params, setParams] = useSearchParams();
  const entry = params.get("entry");
  const kindFilter = params.get("kind") ?? "";
  const tagFilter = params.get("tag") ?? "";
  const map = useMemoryMap(project.id);
  const mapQuery = useMapQuery(project.id);
  const [layout, setLayout] = useState<{ key: string; projection: Projection } | null>(null);
  const [progress, setProgress] = useState(0);
  const [hover, setHover] = useState<{ i: number; x: number; y: number; width: number } | null>(null);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState<(MapQueryResponse & { q: string }) | null>(null);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery("(min-width: 1024px)");

  const set = (key: string, value: string | null) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });

  // Re-run the projection when the set of vectors changes (not on every refetch).
  const points = map.data?.points;
  const key = points?.map((p) => p.id).join(",") ?? "";
  useEffect(() => {
    if (!points) return;
    let cancelled = false;
    void projectVectors(
      points.map((p) => p.embedding),
      (f) => !cancelled && setProgress(f),
    ).then((projection) => {
      if (!cancelled) setLayout({ key, projection });
    });
    return () => {
      cancelled = true;
    };
    // `key` captures the identity of `points`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const ready = layout && layout.key === key ? layout.projection : null;
  const queryPoint = ready && query?.embedding ? ready.project(query.embedding) : null;

  // Fit everything (including the query) into the viewBox.
  const toScreen = (() => {
    const all: Point2[] = [...(ready?.points ?? []), ...(queryPoint ? [queryPoint] : [])];
    if (all.length === 0) return (_p: Point2): Point2 => [W / 2, H / 2];
    const xs = all.map((p) => p[0]);
    const ys = all.map((p) => p[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const sx = (W - 2 * PAD) / (maxX - minX || 1);
    const sy = (H - 2 * PAD) / (maxY - minY || 1);
    const s = Math.min(sx, sy);
    const ox = (W - (maxX - minX) * s) / 2;
    const oy = (H - (maxY - minY) * s) / 2;
    return (p: Point2): Point2 => [ox + (p[0] - minX) * s, oy + (p[1] - minY) * s];
  })();

  const results = new Set(query?.results ?? []);
  const rank = new Map((query?.results ?? []).map((id, i) => [id, i]));
  const matchesFilter = (p: { kind: MemoryKind; tags: string[] }) => (!kindFilter || p.kind === kindFilter) && (!tagFilter || p.tags.includes(tagFilter));
  const tags = [...new Set(points?.flatMap((p) => p.tags) ?? [])].sort();
  const counts = Object.fromEntries(KINDS.map((k) => [k, points?.filter((p) => p.kind === k).length ?? 0]));

  return (
    <Page
      title="Memory map"
      crumbs={[project.name]}
      description="Every active entry placed by meaning: entries that say similar things sit close together, so clusters, duplicates and gaps stand out. Type a question to see where it lands and what search would return."
      actions={<LiveIndicator />}
    >
      <div className={cx("grid gap-4", entry && wide && "lg:grid-cols-[minmax(0,1fr)_26rem]")}>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <MemoryTabs projectId={project.id} />
            <form
              className="relative w-full sm:w-80"
              onSubmit={(e) => {
                e.preventDefault();
                const q = draft.trim();
                if (!q) return setQuery(null);
                mapQuery.mutate(q, { onSuccess: (r) => setQuery({ ...r, q }) });
              }}
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-8 pr-8" placeholder="Place a question on the map…" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Query" />
              {query && (
                <button type="button" aria-label="Clear query" className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => { setDraft(""); setQuery(null); }}>
                  <X className="size-4" />
                </button>
              )}
            </form>
            <Select value={kindFilter} onChange={(e) => set("kind", e.target.value || null)} aria-label="Kind" className="w-36">
              <option value="">All kinds</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_STYLE[k].label}
                </option>
              ))}
            </Select>
            <Select value={tagFilter} onChange={(e) => set("tag", e.target.value || null)} aria-label="Tag" className="w-36">
              <option value="">Any tag</option>
              {tags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </Select>
          </div>

          {mapQuery.isError && <ErrorText error={errorMessage(mapQuery.error)} />}
          {query?.degraded && <p className="text-sm text-warning-foreground">{query.degraded}</p>}

          {map.isPending ? (
            <Spinner label="Loading vectors" />
          ) : map.isError ? (
            <EmptyState icon={<MapIcon />} title="The map is unavailable">
              {errorMessage(map.error)}
            </EmptyState>
          ) : map.data.points.length === 0 ? (
            <EmptyState icon={<MapIcon />} title="Nothing to map yet">
              {map.data.pending.length ? `${map.data.pending.length} entries are waiting to be indexed; they appear here within seconds.` : "Entries appear here once agents or people save memory."}
            </EmptyState>
          ) : (
            <div ref={boxRef} className="relative overflow-hidden rounded-xl border bg-card">
              {!ready && (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-card/70 text-sm text-muted-foreground">
                  Laying out {map.data.points.length} entries… {Math.round(progress * 100)}%
                </div>
              )}
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" className="block h-[min(62vw,68vh)] w-full" role="img" aria-label="Memory entries placed by meaning">
                {ready && queryPoint && (
                  <g aria-hidden>
                    {query!.results.slice(0, 5).map((id) => {
                      const i = map.data.points.findIndex((p) => p.id === id);
                      if (i < 0) return null;
                      const [x1, y1] = toScreen(queryPoint);
                      const [x2, y2] = toScreen(ready.points[i]!);
                      return <line key={id} x1={x1} y1={y1} x2={x2} y2={y2} className="stroke-foreground/30" strokeDasharray="4 4" />;
                    })}
                  </g>
                )}
                {ready &&
                  map.data.points.map((p, i) => {
                    const [x, y] = toScreen(ready.points[i]!);
                    const dim = !matchesFilter(p) || (query !== null && !results.has(p.id));
                    const hit = rank.has(p.id);
                    return (
                      <g
                        key={p.id}
                        transform={`translate(${x} ${y})`}
                        className="cursor-pointer"
                        opacity={dim ? 0.15 : 1}
                        onMouseEnter={(e) => {
                          const box = boxRef.current?.getBoundingClientRect();
                          if (box) setHover({ i, x: e.clientX - box.left, y: e.clientY - box.top, width: box.width });
                        }}
                        onMouseLeave={() => setHover(null)}
                        onClick={() => set("entry", p.id)}
                      >
                        {p.pinned && <circle r={hit ? 12 : 10} className="fill-none stroke-foreground/60" strokeWidth={1.5} />}
                        <circle r={hit ? 8 : 6} className={cx(KIND_STYLE[p.kind].fill, p.verified ? "stroke-emerald-400" : "stroke-card", entry === p.id && "stroke-foreground")} strokeWidth={entry === p.id ? 3 : 2} />
                        {hit && (
                          <text x={12} y={4} className="fill-foreground text-[13px]" style={{ pointerEvents: "none" }}>
                            {rank.get(p.id)! + 1}. {truncate(p.title, 34)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                {ready && queryPoint && (
                  <g transform={`translate(${toScreen(queryPoint)[0]} ${toScreen(queryPoint)[1]})`} aria-label="Your query">
                    <rect x={-8} y={-8} width={16} height={16} transform="rotate(45)" className="fill-foreground stroke-card" strokeWidth={2} />
                    <text x={0} y={26} textAnchor="middle" className="fill-foreground text-[13px] font-semibold" style={{ pointerEvents: "none" }}>
                      “{truncate(query!.q, 40)}”
                    </text>
                  </g>
                )}
              </svg>
              {hover && ready && (
                <div className="pointer-events-none absolute z-20 max-w-72 rounded-lg border bg-popover px-2.5 py-1.5 text-sm shadow-lg" style={{ left: Math.min(hover.x + 12, hover.width - 290), top: hover.y + 12 }}>
                  <div className="font-medium">{map.data.points[hover.i]!.title}</div>
                  <div className="text-xs text-muted-foreground">
                    {KIND_STYLE[map.data.points[hover.i]!.kind].label}
                    {map.data.points[hover.i]!.pinned && " · pinned"}
                    {map.data.points[hover.i]!.verified && " · verified"}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2.5 text-xs text-muted-foreground">
                {KINDS.filter((k) => counts[k]).map((k) => (
                  <span key={k} className="inline-flex items-center gap-1.5">
                    <span className={cx("size-2.5 rounded-full", KIND_STYLE[k].dot)} />
                    {KIND_STYLE[k].label} ({counts[k]})
                  </span>
                ))}
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-3 rounded-full border border-foreground/60" /> pinned
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-full border-2 border-emerald-400" /> verified
                </span>
                <span className="ml-auto">
                  {ready?.method === "umap" ? "UMAP" : ready?.method === "pca" ? "PCA (few entries)" : ""} of {map.data.model ?? "embeddings"}
                  {map.data.pending.length > 0 && ` · ${map.data.pending.length} waiting to be indexed`}
                </span>
              </div>
            </div>
          )}
        </div>

        {entry && (
          <div className={wide ? "" : "fixed inset-0 z-40 flex flex-col bg-background p-2"}>
            <div className={wide ? "sticky top-2 flex max-h-[calc(100dvh-5rem)] flex-col" : "flex min-h-0 flex-1 flex-col"}>
              <MemoryDetail projectId={project.id} entryId={entry} writable={!project.archivedAt && project.myRole !== null} onClose={() => set("entry", null)} onEdit={setEditor} onOpenEntry={(id) => set("entry", id)} />
            </div>
          </div>
        )}
      </div>

      {editor && (
        <Dialog wide title={editor.mode === "edit" ? "Edit entry" : "Replace entry"} onClose={() => setEditor(null)}>
          <MemoryEditor
            projectId={project.id}
            state={editor}
            onCancel={() => setEditor(null)}
            onSaved={(e) => {
              setEditor(null);
              set("entry", e.id);
            }}
            onOpenEntry={(id) => {
              setEditor(null);
              set("entry", id);
            }}
          />
        </Dialog>
      )}
    </Page>
  );
}
