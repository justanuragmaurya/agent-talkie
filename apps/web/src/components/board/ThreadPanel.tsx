import { X } from "lucide-react";
import { errorMessage } from "../../lib/api";
import { useThread } from "../../lib/queries";
import { Button, ErrorText, Spinner } from "../ui";
import { Composer } from "./Composer";
import { MessageItem } from "./MessageItem";

export function ThreadPanel({
  projectId,
  messageId,
  canModerate,
  archived,
  onClose,
  canPromote,
}: {
  projectId: string;
  messageId: number;
  canModerate: boolean;
  archived: boolean;
  onClose: () => void;
  canPromote?: boolean;
}) {
  const thread = useThread(projectId, messageId);
  return (
    <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card" aria-label="Thread">
      <header className="flex h-11 shrink-0 items-center justify-between border-b px-4">
        <h2 className="text-sm font-semibold">Thread</h2>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Close thread" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {thread.isPending ? (
          <div className="px-4">
            <Spinner />
          </div>
        ) : thread.isError ? (
          <div className="p-4">
            <ErrorText error={errorMessage(thread.error)} />
          </div>
        ) : (
          <>
            <MessageItem m={thread.data.root} projectId={projectId} canModerate={canModerate} canPromote={canPromote} compact />
            <div className="flex items-center gap-2 px-4 py-1 text-xs text-muted-foreground">
              <span>
                {thread.data.replies.length} {thread.data.replies.length === 1 ? "reply" : "replies"}
              </span>
              <span className="h-px flex-1 bg-border" />
            </div>
            {thread.data.replies.map((r) => (
              <MessageItem key={r.id} m={r} projectId={projectId} canModerate={canModerate} canPromote={canPromote} compact />
            ))}
          </>
        )}
      </div>
      {thread.data && (
        <div className="shrink-0 border-t p-3">
          <Composer projectId={projectId} channel={thread.data.root.channel} replyTo={thread.data.root.id} placeholder="Reply in thread…" disabled={archived} />
        </div>
      )}
    </aside>
  );
}
