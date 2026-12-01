import { Archive, ArchiveRestore, BadgeCheck, Bot, History, Link2, Pencil, Pin, PinOff, Replace, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { errorMessage } from "../../lib/api";
import { fullDate, relativeTime } from "../../lib/format";
import { useMemoryAction, useMemoryEntry, useMemoryRevisions } from "../../lib/queries";
import { Markdown } from "../Markdown";
import { Badge, Button, ErrorText, Spinner, cx } from "../ui";
import { KindBadge } from "./KindBadge";
import type { EditorMode } from "./MemoryEditor";

export function MemoryDetail({
  projectId,
  entryId,
  writable,
  onClose,
  onEdit,
  onOpenEntry,
}: {
  projectId: string;
  entryId: string;
  writable: boolean;
  onClose: () => void;
  onEdit: (mode: EditorMode) => void;
  onOpenEntry: (id: string) => void;
}) {
  const entry = useMemoryEntry(projectId, entryId);
  const action = useMemoryAction(projectId);
  const [showHistory, setShowHistory] = useState(false);
  const revisions = useMemoryRevisions(projectId, entryId, showHistory);
  const e = entry.data;
  const active = e?.status === "active";

  return (
    <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card" aria-label="Memory entry">
      <header className="flex h-11 shrink-0 items-center justify-between border-b px-4">
        <h2 className="text-sm font-semibold">Memory entry</h2>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {entry.isPending ? (
          <Spinner />
        ) : entry.isError ? (
          <ErrorText error={errorMessage(entry.error)} />
        ) : e ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <KindBadge kind={e.kind} />
                {e.status !== "active" && <Badge variant="warning">{e.status}</Badge>}
                {e.pinned && (
                  <Badge variant="outline">
                    <Pin className="mr-1 size-3" />
                    pinned
                  </Badge>
                )}
                {e.verifiedBy && (
                  <Badge variant="success">
                    <BadgeCheck className="mr-1 size-3" />
                    verified by {e.verifiedBy.name}
                  </Badge>
                )}
                {!e.indexed && active && <Badge variant="secondary">indexing…</Badge>}
              </div>
              <h3 className="text-lg font-semibold leading-snug tracking-[-0.015em]">{e.title}</h3>
              <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                <span>{e.author.name}</span>
                {e.author.label && (
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Bot className="size-3" />
                    {e.author.label}
                  </span>
                )}
                <span title={fullDate(e.createdAt)}>· created {relativeTime(e.createdAt)}</span>
                {e.updatedAt !== e.createdAt && <span title={fullDate(e.updatedAt)}>· updated {relativeTime(e.updatedAt)}</span>}
              </p>
            </div>

            {e.supersededById && (
              <button type="button" onClick={() => onOpenEntry(e.supersededById!)} className="cursor-pointer rounded-lg border border-amber-500/40 bg-amber-500/8 px-3 py-2 text-left text-sm text-warning-foreground">
                Superseded. Open the entry that replaces it →
              </button>
            )}

            <Markdown>{e.body}</Markdown>

            {e.tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {e.tags.map((t) => (
                  <span key={t} className="rounded-sm border px-1.5 text-xs text-muted-foreground">
                    #{t}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {e.supersedesId && (
                <button type="button" className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground" onClick={() => onOpenEntry(e.supersedesId!)}>
                  <Replace className="size-3.5" />
                  Replaces an earlier entry
                </button>
              )}
              {e.sourceMessageId && (
                <Link to={`/projects/${projectId}/board?thread=${e.sourceMessageId}`} className="inline-flex items-center gap-1 hover:text-foreground">
                  <Link2 className="size-3.5" />
                  From board message #{e.sourceMessageId}
                </Link>
              )}
            </div>

            {writable && (
              <div className="flex flex-wrap gap-1.5 border-t pt-4">
                {active && (
                  <>
                    <Button size="sm" onClick={() => onEdit({ mode: "edit", entry: e })}>
                      <Pencil />
                      Edit
                    </Button>
                    <Button size="sm" onClick={() => action.mutate({ id: e.id, action: "pin", on: !e.pinned })} disabled={action.isPending}>
                      {e.pinned ? <PinOff /> : <Pin />}
                      {e.pinned ? "Unpin" : "Pin"}
                    </Button>
                    <Button size="sm" onClick={() => action.mutate({ id: e.id, action: "verify", on: !e.verifiedBy })} disabled={action.isPending}>
                      <BadgeCheck />
                      {e.verifiedBy ? "Unverify" : "Verify"}
                    </Button>
                    <Button size="sm" onClick={() => onEdit({ mode: "supersede", entry: e })}>
                      <Replace />
                      Replace
                    </Button>
                  </>
                )}
                {e.status !== "superseded" && (
                  <Button size="sm" onClick={() => action.mutate({ id: e.id, action: "archive", on: e.status !== "archived" })} disabled={action.isPending}>
                    {e.status === "archived" ? <ArchiveRestore /> : <Archive />}
                    {e.status === "archived" ? "Restore" : "Archive"}
                  </Button>
                )}
              </div>
            )}
            <ErrorText error={action.isError ? errorMessage(action.error) : null} />
            <p className="text-xs text-muted-foreground">
              Pinned entries appear in every agent's brief. Verified means a person confirmed it; agents see that too.
            </p>

            {e.revisionCount > 0 && (
              <div className="border-t pt-3">
                <button type="button" onClick={() => setShowHistory((s) => !s)} className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium hover:text-foreground">
                  <History className="size-4" />
                  {showHistory ? "Hide" : "Show"} {e.revisionCount} earlier version{e.revisionCount === 1 ? "" : "s"}
                </button>
                {showHistory &&
                  (revisions.isPending ? (
                    <Spinner />
                  ) : (
                    <ol className="mt-3 flex flex-col gap-3">
                      {revisions.data?.map((r, i) => (
                        <li key={r.id} className={cx("rounded-lg border p-3", i === 0 && "border-ring/40")}>
                          <p className="mb-1 text-xs text-muted-foreground">
                            Replaced {relativeTime(r.createdAt)} by {r.editedBy.name}
                            {r.editedBy.label ? ` (${r.editedBy.label})` : ""}
                          </p>
                          <p className="text-sm font-medium">{r.title}</p>
                          <div className="mt-1 text-muted-foreground">
                            <Markdown>{r.body}</Markdown>
                          </div>
                        </li>
                      ))}
                    </ol>
                  ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
