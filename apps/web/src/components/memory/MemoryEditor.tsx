import type { MemoryDto, MemoryKind } from "@repo/shared";
import { useState } from "react";
import { errorMessage } from "../../lib/api";
import { useWriteMemory } from "../../lib/queries";
import { Button, ErrorText, Field, Input, Select, Textarea } from "../ui";
import { KIND_STYLE, KINDS } from "./kinds";

export type EditorMode = { mode: "create" } | { mode: "edit"; entry: MemoryDto } | { mode: "supersede"; entry: MemoryDto };

/**
 * Create an entry, edit one (the old text is kept as a revision), or write a
 * replacement that supersedes it. Near-duplicates come back from the hub
 * instead of being saved; the user can open the existing entry or save anyway.
 */
export function MemoryEditor({
  projectId,
  state,
  onSaved,
  onCancel,
  onOpenEntry,
}: {
  projectId: string;
  state: EditorMode;
  onSaved: (entry: MemoryDto) => void;
  onCancel: () => void;
  onOpenEntry: (id: string) => void;
}) {
  const write = useWriteMemory(projectId);
  const base = state.mode === "create" ? null : state.entry;
  const [kind, setKind] = useState<MemoryKind>(base?.kind ?? "fact");
  const [title, setTitle] = useState(base?.title ?? "");
  const [body, setBody] = useState(base?.body ?? "");
  const [tags, setTags] = useState(base?.tags.join(", ") ?? "");
  const [duplicates, setDuplicates] = useState<MemoryDto[] | null>(null);

  const submit = (allowDuplicate = false) => {
    const tagList = tags
      .split(/[,\s]+/)
      .map((t) => t.replace(/^#/, "").trim())
      .filter(Boolean);
    const input =
      state.mode === "edit"
        ? { entryId: state.entry.id, kind, title, body, tags: tagList }
        : { kind, title, body, tags: tagList, ...(state.mode === "supersede" ? { supersedes: state.entry.id } : {}), ...(allowDuplicate ? { allowDuplicate } : {}) };
    write.mutate(input, {
      onSuccess: (r) => {
        if (r.outcome === "duplicate") setDuplicates(r.matches);
        else onSaved(r.entry);
      },
    });
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {state.mode === "supersede" && (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
          The new entry replaces “{state.entry.title}”, which will be marked superseded and leave search. Its pin carries over.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        <Field label="Kind">
          {(id) => (
            <Select id={id} value={kind} onChange={(e) => setKind(e.target.value as MemoryKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_STYLE[k].label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Title" hint="One line someone would search for.">
          {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} placeholder="moto S3 ignores bucket region" autoFocus />}
        </Field>
      </div>
      <Field label="Body" hint="The knowledge itself, with the why and any steps. Markdown. Never paste secrets.">
        {(id) => <Textarea id={id} rows={8} value={body} onChange={(e) => setBody(e.target.value)} required maxLength={16000} className="font-mono text-[0.8125rem]" />}
      </Field>
      <Field label="Tags">{(id) => <Input id={id} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="s3, tests" />}</Field>

      {duplicates && (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/8 p-3 text-sm">
          <p className="font-medium text-warning-foreground">The team already has a very similar entry. Not saved.</p>
          {duplicates.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-2">
              <span className="truncate">{d.title}</span>
              <Button size="sm" onClick={() => onOpenEntry(d.id)}>
                Open existing
              </Button>
            </div>
          ))}
          <div>
            <Button size="sm" variant="ghost" onClick={() => submit(true)} disabled={write.isPending}>
              Mine is different, save anyway
            </Button>
          </div>
        </div>
      )}
      <ErrorText error={write.isError ? errorMessage(write.error) : null} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={write.isPending || !title.trim() || !body.trim()}>
          {write.isPending ? "Saving…" : state.mode === "edit" ? "Save changes" : state.mode === "supersede" ? "Save replacement" : "Save to memory"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
