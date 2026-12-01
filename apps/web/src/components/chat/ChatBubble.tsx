import type { MessageDto } from "@repo/shared";
import { Bot, Brain, ChevronDown, CornerUpLeft, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../lib/api";
import { fullDate, timeOfDay } from "../../lib/format";
import { useDeleteMessage, useEditMessage } from "../../lib/queries";
import { PromoteDialog } from "../board/PromoteDialog";
import { Markdown } from "../Markdown";
import { Avatar, Badge, Button, ErrorText, Menu, MenuItem, Textarea, cx } from "../ui";

/** Kind badges, as elsewhere in the app; notes need none. */
const KIND_BADGE = { question: "info", decision: "success", blocker: "destructive", claim: "warning" } as const;

export function Quote({ q, onClick }: { q: NonNullable<MessageDto["replyTo"]>; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-1.5 block w-full cursor-pointer overflow-hidden rounded-md border-l-2 border-foreground/30 bg-muted px-2 py-1 text-left text-xs hover:bg-accent"
    >
      <span className="font-medium text-foreground">
        {q.authorName}
        {q.label && <span className="ml-1 font-mono font-normal opacity-70">{q.label}</span>}
      </span>
      <span className="mt-0.5 line-clamp-2 text-muted-foreground">{q.deleted ? "Message deleted" : q.body}</span>
    </button>
  );
}

export function ChatBubble({
  m,
  mine,
  first,
  showChannel,
  highlight,
  projectId,
  canModerate,
  canWrite,
  onReply,
  onJump,
}: {
  m: MessageDto;
  /** Posted by the signed-in person, from the web or any of their agents. */
  mine: boolean;
  /** First of a run of consecutive messages from the same sender. */
  first: boolean;
  showChannel: boolean;
  highlight: boolean;
  projectId: string;
  canModerate: boolean;
  canWrite: boolean;
  onReply: (m: MessageDto) => void;
  onJump: (id: number) => void;
}) {
  const edit = useEditMessage(projectId);
  const del = useDeleteMessage(projectId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [promoting, setPromoting] = useState(false);
  const canEdit = mine && m.author.tokenId === null && m.kind !== "claim" && canWrite;
  const canDelete = (mine || canModerate) && canWrite;
  const kindBadge = m.kind === "note" ? null : KIND_BADGE[m.kind];

  return (
    <div id={`msg-${m.id}`} className={cx("flex gap-2 px-3 sm:px-4", mine ? "justify-end" : "justify-start", first ? "mt-3" : "mt-0.5")}>
      {!mine && <div className="w-8 shrink-0">{first && <Avatar name={m.author.name} url={m.author.avatarUrl} size={32} />}</div>}
      <div
        className={cx(
          "group relative min-w-24 max-w-[min(40rem,80%)] rounded-xl px-3 pb-1.5 pt-1.5 transition-shadow",
          mine ? "bg-secondary" : "border bg-background",
          highlight && "ring-2 ring-ring",
        )}
      >
        {first && (
          <div className="flex flex-wrap items-center gap-x-1.5 pr-6 text-[0.8125rem] leading-5">
            {!mine && <span className="font-medium">{m.author.name}</span>}
            {m.author.label && (
              <span className="inline-flex items-center gap-1 font-mono text-[0.6875rem] text-muted-foreground" title="Sent by an agent">
                <Bot className="size-3" />
                {m.author.label}
              </span>
            )}
          </div>
        )}
        {(kindBadge || showChannel) && (
          <div className="mb-0.5 flex flex-wrap items-center gap-1 pr-6">
            {kindBadge && <Badge variant={kindBadge}>{m.kind}</Badge>}
            {showChannel && <span className="text-[0.6875rem] text-muted-foreground">#{m.channel}</span>}
          </div>
        )}
        {m.replyTo && <Quote q={m.replyTo} onClick={() => onJump(m.replyTo!.id)} />}

        {editing ? (
          <form
            className="mt-1 flex min-w-64 flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              edit.mutate({ id: m.id, body: draft }, { onSuccess: () => setEditing(false) });
            }}
          >
            <Textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus maxLength={8000} />
            <ErrorText error={edit.isError ? errorMessage(edit.error) : null} />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={edit.isPending || !draft.trim()}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <div className="pr-1">
            <Markdown>{m.body}</Markdown>
          </div>
        )}
        {m.tags.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.tags.map((t) => (
              <span key={t} className="text-xs text-muted-foreground">
                #{t}
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center justify-end gap-1.5 text-[0.6875rem] leading-4 text-muted-foreground" title={fullDate(m.createdAt)}>
          {m.editedAt && <span>edited</span>}
          {m.replyCount ? <span>{m.replyCount} {m.replyCount === 1 ? "reply" : "replies"} ·</span> : null}
          <span>{timeOfDay(m.createdAt)}</span>
        </div>
        <ErrorText error={del.isError ? errorMessage(del.error) : null} />

        {!editing && (
          <div className="absolute right-1 top-1 opacity-0 transition-opacity group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100">
            <Menu
              align="end"
              trigger={(p) => (
                <button
                  type="button"
                  {...p}
                  aria-label="Message actions"
                  className="flex size-6 cursor-pointer items-center justify-center rounded-md border bg-background text-muted-foreground hover:text-foreground"
                >
                  <ChevronDown className="size-4" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {canWrite && (
                    <MenuItem
                      onClick={() => {
                        close();
                        onReply(m);
                      }}
                    >
                      <CornerUpLeft />
                      Reply
                    </MenuItem>
                  )}
                  {canWrite && (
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
                        close();
                        setDraft(m.body);
                        setEditing(true);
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
          </div>
        )}
      </div>
      {promoting && <PromoteDialog projectId={projectId} message={m} onClose={() => setPromoting(false)} />}
    </div>
  );
}
