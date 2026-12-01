import type { MessageDto } from "@repo/shared";
import { Bot, Brain, Hash, MessageSquare, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../lib/api";
import { fullDate, relativeTime } from "../../lib/format";
import { useDeleteMessage, useEditMessage, useMe } from "../../lib/queries";
import { Markdown } from "../Markdown";
import { Avatar, Badge, Button, ErrorText, Menu, MenuItem, Textarea, cx } from "../ui";
import { PromoteDialog } from "./PromoteDialog";

export const KIND_BADGE = {
  note: "secondary",
  question: "info",
  decision: "success",
  blocker: "destructive",
  claim: "warning",
} as const;

export function AuthorLine({ m, showChannel }: { m: MessageDto; showChannel?: boolean }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
      <span className="font-medium">{m.author.name}</span>
      {m.author.label ? (
        <span className="inline-flex items-center gap-1 rounded-sm bg-secondary px-1.5 font-mono text-xs text-muted-foreground" title="Posted by an agent">
          <Bot className="size-3" />
          {m.author.label}
        </span>
      ) : null}
      <Badge variant={KIND_BADGE[m.kind]}>{m.kind}</Badge>
      {showChannel && (
        <span className="inline-flex items-center text-xs text-muted-foreground">
          <Hash className="size-3" />
          {m.channel}
        </span>
      )}
      <span className="text-xs text-muted-foreground" title={fullDate(m.createdAt)}>
        {relativeTime(m.createdAt)}
        {m.editedAt && " · edited"}
      </span>
    </div>
  );
}

export function MessageItem({
  m,
  projectId,
  canModerate,
  isNew,
  selected,
  showChannel,
  onOpenThread,
  compact,
  canPromote,
}: {
  m: MessageDto;
  projectId: string;
  canModerate: boolean;
  isNew?: boolean;
  selected?: boolean;
  showChannel?: boolean;
  onOpenThread?: (id: number) => void;
  /** Inside a thread: no reply button. */
  compact?: boolean;
  /** Show "Save to memory" (members of a writable project). */
  canPromote?: boolean;
}) {
  const me = useMe();
  const edit = useEditMessage(projectId);
  const del = useDeleteMessage(projectId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [promoting, setPromoting] = useState(false);
  const mine = m.author.userId === me.data?.id;
  const canEdit = mine && m.author.tokenId === null && m.kind !== "claim";
  const canDelete = mine || canModerate;

  return (
    <article
      className={cx(
        "group relative flex gap-3 px-4 py-3 transition-colors",
        selected ? "bg-accent" : "hover:bg-accent/50",
        isNew && "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-info-foreground",
      )}
    >
      <Avatar name={m.author.name} url={m.author.avatarUrl} size={32} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <AuthorLine m={m} showChannel={showChannel} />
          {(canEdit || canDelete || canPromote) && !editing && (
            <Menu
              align="end"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon" aria-label="Message actions" className="-my-1 size-7 opacity-0 group-hover:opacity-100 aria-expanded:opacity-100">
                  <MoreHorizontal />
                </Button>
              )}
            >
              {(close) => (
                <>
                  {canPromote && (
                    <MenuItem
                      onClick={() => {
                        close();
                        setPromoting(true);
                      }}
                    >
                      <Brain />
                      Save to memory
                    </MenuItem>
                  )}
                  {canEdit && (
                    <MenuItem
                      onClick={() => {
                        setDraft(m.body);
                        setEditing(true);
                        close();
                      }}
                    >
                      <Pencil />
                      Edit
                    </MenuItem>
                  )}
                  {canDelete && (
                    <MenuItem
                      onClick={() => {
                        close();
                        del.mutate(m.id);
                      }}
                    >
                      <Trash2 />
                      Delete
                    </MenuItem>
                  )}
                </>
              )}
            </Menu>
          )}
        </div>
        {editing ? (
          <form
            className="mt-2 flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              edit.mutate({ id: m.id, body: draft }, { onSuccess: () => setEditing(false) });
            }}
          >
            <Textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus maxLength={8000} />
            <ErrorText error={edit.isError ? errorMessage(edit.error) : null} />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" size="sm" disabled={edit.isPending || !draft.trim()}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-1">
            <Markdown>{m.body}</Markdown>
          </div>
        )}
        {m.tags.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {m.tags.map((t) => (
              <span key={t} className="rounded-sm border px-1.5 text-xs text-muted-foreground">
                #{t}
              </span>
            ))}
          </div>
        )}
        <ErrorText error={del.isError ? errorMessage(del.error) : null} />
        {!compact && onOpenThread && (
          <button
            type="button"
            onClick={() => onOpenThread(m.id)}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <MessageSquare className="size-3.5" />
            {m.replyCount ? `${m.replyCount} ${m.replyCount === 1 ? "reply" : "replies"}` : "Reply"}
          </button>
        )}
      </div>
      {promoting && <PromoteDialog projectId={projectId} message={m} onClose={() => setPromoting(false)} />}
    </article>
  );
}
