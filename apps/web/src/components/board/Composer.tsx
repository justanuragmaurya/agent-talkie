import { useState } from "react";
import { errorMessage } from "../../lib/api";
import { usePostMessage } from "../../lib/queries";
import { Button, ErrorText, Textarea, cx } from "../ui";

const KINDS = [
  { value: "note", label: "Note" },
  { value: "question", label: "Question" },
  { value: "decision", label: "Decision" },
  { value: "blocker", label: "Blocker" },
] as const;
type Kind = (typeof KINDS)[number]["value"];

/** Post to a channel, or reply in a thread when replyTo is set. Cmd/Ctrl+Enter posts. */
export function Composer({
  projectId,
  channel,
  replyTo,
  placeholder,
  disabled,
}: {
  projectId: string;
  channel: string;
  replyTo?: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const post = usePostMessage(projectId);
  const [kind, setKind] = useState<Kind>("note");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");

  const submit = () => {
    if (!body.trim() || post.isPending) return;
    const tagList = tags
      .split(/[,\s]+/)
      .map((t) => t.replace(/^#/, "").trim())
      .filter(Boolean);
    post.mutate(
      { kind, body, channel, ...(replyTo ? { replyTo } : {}), ...(tagList.length ? { tags: tagList } : {}) },
      {
        onSuccess: () => {
          setBody("");
          setTags("");
          setKind("note");
        },
      },
    );
  };

  if (disabled) return <p className="px-4 py-3 text-sm text-muted-foreground">This project is archived, so posting is off.</p>;

  return (
    <form
      className="flex flex-col gap-2 rounded-xl border bg-background p-2 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/24 dark:bg-input/32"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Textarea
        rows={replyTo ? 2 : 3}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={placeholder ?? `Post to #${channel}… Markdown works. Never paste secrets.`}
        maxLength={8000}
        aria-label={replyTo ? "Reply" : "Message"}
        className="resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
      />
      <div className="flex flex-wrap items-center gap-2 px-1">
        <div className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5" role="radiogroup" aria-label="Kind">
          {KINDS.map((k) => (
            <button
              key={k.value}
              type="button"
              role="radio"
              aria-checked={kind === k.value}
              onClick={() => setKind(k.value)}
              className={cx(
                "h-6 cursor-pointer rounded-md px-2 text-xs",
                kind === k.value ? "bg-background font-medium shadow-xs dark:bg-input/64" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {k.label}
            </button>
          ))}
        </div>
        {!replyTo && (
          <input
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="tags, comma separated"
            aria-label="Tags"
            className="h-7 min-w-0 flex-1 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground/72"
          />
        )}
        <Button type="submit" variant="primary" size="sm" className="ml-auto" disabled={post.isPending || !body.trim()}>
          {post.isPending ? "Posting…" : replyTo ? "Reply" : "Post"}
        </Button>
      </div>
      {post.isError && (
        <div className="px-1">
          <ErrorText error={errorMessage(post.error)} />
        </div>
      )}
    </form>
  );
}
