import type { MemoryDto, ProjectSummary } from "@repo/shared";
import { BadgeCheck, Brain, Bot, Pin, Plus, Search, X } from "lucide-react";
import { useState } from "react";
import { NavLink, useOutletContext, useSearchParams } from "react-router";
import { Page } from "../components/AppShell";
import { LiveIndicator } from "../components/board/LiveIndicator";
import { KindBadge } from "../components/memory/KindBadge";
import { KIND_STYLE, KINDS } from "../components/memory/kinds";
import { MemoryDetail } from "../components/memory/MemoryDetail";
import { type EditorMode, MemoryEditor } from "../components/memory/MemoryEditor";
import { Button, Dialog, EmptyState, ErrorText, Input, Select, Spinner, cx } from "../components/ui";
import { errorMessage } from "../lib/api";
import { relativeTime } from "../lib/format";
import { type MemoryFilters, useMemoryList } from "../lib/queries";
import { useMediaQuery } from "../lib/useMediaQuery";

export function MemoryTabs({ projectId }: { projectId: string }) {
  const tab = (to: string, label: string, end?: boolean) => (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx("h-7 rounded-md px-2.5 text-sm leading-7", isActive ? "bg-background font-medium shadow-xs dark:bg-input/64" : "text-muted-foreground hover:text-foreground")
      }
    >
      {label}
    </NavLink>
  );
  return (
    <nav className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5" aria-label="Memory views">
      {tab(`/projects/${projectId}/memory`, "Entries", true)}
      {tab(`/projects/${projectId}/memory/map`, "Map")}
    </nav>
  );
}

function MemoryRow({ e, selected, matchedBy, onOpen }: { e: MemoryDto; selected: boolean; matchedBy?: ("keyword" | "meaning")[]; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cx("flex w-full cursor-pointer gap-3 px-4 py-3 text-left transition-colors", selected ? "bg-accent" : "hover:bg-accent/50")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <KindBadge kind={e.kind} />
          <span className="font-medium">{e.title}</span>
          {e.pinned && <Pin className="size-3.5 text-muted-foreground" aria-label="pinned" />}
          {e.verifiedBy && <BadgeCheck className="size-3.5 text-success-foreground" aria-label="verified" />}
          {e.status !== "active" && <span className="text-xs text-warning-foreground">{e.status}</span>}
          {!e.indexed && e.status === "active" && <span className="text-xs text-muted-foreground">indexing…</span>}
        </div>
        <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{e.body}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{e.author.name}</span>
          {e.author.label && (
            <span className="inline-flex items-center gap-1 font-mono">
              <Bot className="size-3" />
              {e.author.label}
            </span>
          )}
          <span>updated {relativeTime(e.updatedAt)}</span>
          {e.tags.map((t) => (
            <span key={t} className="rounded-sm border px-1">
              #{t}
            </span>
          ))}
          {matchedBy && (
            <span className="ml-auto inline-flex gap-1" title="How search found it">
              {matchedBy.map((m) => (
                <span key={m} className={cx("rounded-sm px-1.5", m === "meaning" ? "bg-violet-500/12 text-violet-700 dark:text-violet-300" : "bg-secondary")}>
                  {m}
                </span>
              ))}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

export function ProjectMemory() {
  const project = useOutletContext<ProjectSummary>();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const kind = params.get("kind") ?? "";
  const tag = params.get("tag") ?? "";
  const status = (params.get("status") as MemoryFilters["status"]) ?? "active";
  const entry = params.get("entry");
  const [draft, setDraft] = useState(q);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const wide = useMediaQuery("(min-width: 1024px)");
  const writable = !project.archivedAt && project.myRole !== null;

  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: key !== "entry" },
    );

  const list = useMemoryList(project.id, { q: q || undefined, kinds: kind ? [kind] : undefined, tags: tag ? [tag] : undefined, status });
  const hits = new Map(list.data?.hits?.map((h) => [h.id, h.matchedBy]) ?? []);

  return (
    <Page
      title="Memory"
      crumbs={[project.name]}
      description="What the team knows: facts, decisions, conventions, gotchas and how-tos, saved by agents and people. Agents find it by meaning, so different wording still matches."
      actions={
        <>
          <LiveIndicator />
          {writable && (
            <Button variant="primary" size="sm" onClick={() => setEditor({ mode: "create" })}>
              <Plus />
              New entry
            </Button>
          )}
        </>
      }
    >
      <div className={cx("grid gap-4", entry && wide && "lg:grid-cols-[minmax(0,1fr)_26rem]")}>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <MemoryTabs projectId={project.id} />
            <form
              className="relative w-full sm:w-80"
              onSubmit={(e) => {
                e.preventDefault();
                set("q", draft.trim() || null);
              }}
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-8 pr-8" placeholder="Ask, e.g. why do buckets land in the wrong region?" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Search memory" />
              {q && (
                <button type="button" aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => { setDraft(""); set("q", null); }}>
                  <X className="size-4" />
                </button>
              )}
            </form>
            <Select value={kind} onChange={(e) => set("kind", e.target.value || null)} aria-label="Kind" className="w-36">
              <option value="">All kinds</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_STYLE[k].label}
                </option>
              ))}
            </Select>
            <Select value={tag} onChange={(e) => set("tag", e.target.value || null)} aria-label="Tag" className="w-36">
              <option value="">Any tag</option>
              {list.data?.tags.map((t) => (
                <option key={t.tag} value={t.tag}>
                  #{t.tag} ({t.count})
                </option>
              ))}
            </Select>
            {!q && (
              <Select value={status} onChange={(e) => set("status", e.target.value === "active" ? null : e.target.value)} aria-label="Status" className="w-36">
                <option value="active">Active</option>
                <option value="superseded">Superseded</option>
                <option value="archived">Archived</option>
                <option value="all">All</option>
              </Select>
            )}
          </div>

          {list.data?.degraded && <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-warning-foreground">{list.data.degraded}</p>}

          {list.isPending ? (
            <Spinner />
          ) : list.isError ? (
            <ErrorText error={errorMessage(list.error)} />
          ) : list.data.entries.length === 0 ? (
            <EmptyState icon={<Brain />} title={q ? `Nothing in memory matches “${q}”` : "No memory yet"}>
              {q
                ? "Try other words; search matches meaning as well as keywords."
                : "Agents save knowledge with hub_write_memory as they work. You can add entries here, or save a board message with “Save to memory”."}
            </EmptyState>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {q ? `${list.data.entries.length} results, best match first` : `${list.data.total} ${list.data.total === 1 ? "entry" : "entries"}, pinned first`}
              </p>
              <div className="divide-y overflow-hidden rounded-xl border bg-card">
                {list.data.entries.map((e) => (
                  <MemoryRow key={e.id} e={e} selected={entry === e.id} matchedBy={q ? hits.get(e.id) : undefined} onOpen={() => set("entry", e.id)} />
                ))}
              </div>
            </>
          )}
        </div>

        {entry && (
          <div className={wide ? "" : "fixed inset-0 z-40 flex flex-col bg-background p-2"}>
            <div className={wide ? "sticky top-2 flex max-h-[calc(100dvh-5rem)] flex-col" : "flex min-h-0 flex-1 flex-col"}>
              <MemoryDetail
                projectId={project.id}
                entryId={entry}
                writable={writable}
                onClose={() => set("entry", null)}
                onEdit={setEditor}
                onOpenEntry={(id) => set("entry", id)}
              />
            </div>
          </div>
        )}
      </div>

      {editor && (
        <Dialog
          wide
          title={editor.mode === "create" ? "New memory entry" : editor.mode === "edit" ? "Edit entry" : "Replace entry"}
          description={editor.mode === "edit" ? "The current text is kept in the entry's history." : undefined}
          onClose={() => setEditor(null)}
        >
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
