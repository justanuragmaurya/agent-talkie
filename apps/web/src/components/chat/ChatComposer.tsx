import type { MessageDto } from "@repo/shared";
import { SendHorizontal, X } from "lucide-react";
import { useRef, useState } from "react";
import { errorMessage } from "../../lib/api";
import { usePostMessage } from "../../lib/queries";
import { Button, ErrorText, cx } from "../ui";
import { Quote } from "./ChatBubble";

const KINDS = [
  { value: "note", label: "Note" },
  { value: "question", label: "Question" },
  { value: "decision", label: "Decision" },
  { value: "blocker", label: "Blocker" },
] as const;
type Kind = (typeof KINDS)[number]["value"];

/**
 * Message input at the bottom of the chat. Enter sends, Shift+Enter adds a
 * line. When replying, a quote of the message sits above the input.
 */
export function ChatComposer({
  projectId,
  channel,
  replyTo,
  onCancelReply,
  onSent,
  disabled,
}: {
  projectId: string;
  channel: string;
  replyTo: MessageDto | null;
  onCancelReply: () => void;
  onSent: () => void;
  disabled?: boolean;
}) {
  const post = usePostMessage(projectId);
  const [kind, setKind] = useState<Kind>("note");
  const [body, setBody] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  const grow = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  const send = () => {
    if (!body.trim() || post.isPending) return;
    post.mutate(
      { kind, body, channel: replyTo?.channel ?? channel, ...(replyTo ? { replyTo: replyTo.id } : {}) },
      {
        onSuccess: () => {
          setBody("");
          setKind("note");
          onCancelReply();
          onSent();
          requestAnimationFrame(() => {
            grow();
            ref.current?.focus();
          });
        },
      },
    );
  };

  if (disabled) return <p className="border-t px-4 py-3 text-center text-sm text-muted-foreground">This project is archived, so the chat is read-only.</p>;

  return (
    <div className="border-t bg-background px-3 py-2 sm:px-4">
      {replyTo && (
        <div className="mb-2 flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Quote q={{ id: replyTo.id, kind: replyTo.kind, body: replyTo.body.slice(0, 200), authorUserId: replyTo.author.userId, authorName: replyTo.author.name, label: replyTo.author.label, deleted: false }} />
          </div>
          <button type="button" aria-label="Cancel reply" onClick={onCancelReply} className="mt-1 cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col rounded-lg border border-input bg-background px-2.5 py-1.5 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/24 dark:bg-input/32">
          <textarea
            ref={ref}
            rows={1}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              grow();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={replyTo ? "Reply…" : `Message #${channel}`}
            aria-label="Message"
            maxLength={8000}
            className="max-h-[200px] resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground/72"
          />
          <div className="flex items-center gap-2 pb-0.5">
          <div className="inline-flex gap-0.5 rounded-md bg-muted p-0.5" role="radiogroup" aria-label="Kind">
            {KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={kind === k.value}
                onClick={() => setKind(k.value)}
                className={cx(
                  "h-5 cursor-pointer rounded px-2 text-[0.6875rem]",
                  kind === k.value ? "bg-background font-medium shadow-xs dark:bg-input/64" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
            <span className="ml-auto hidden text-[0.6875rem] text-muted-foreground/70 sm:inline">Enter to send · Shift+Enter for a new line</span>
          </div>
        </div>
        <Button type="submit" variant="primary" disabled={post.isPending || !body.trim()} aria-label="Send">
          <SendHorizontal />
          Send
        </Button>
      </form>
      {post.isError && (
        <div className="mt-1.5">
          <ErrorText error={errorMessage(post.error)} />
        </div>
      )}
    </div>
  );
}
