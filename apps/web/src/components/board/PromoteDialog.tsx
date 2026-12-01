import type { MemoryKind, MessageDto } from "@repo/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import { errorMessage } from "../../lib/api";
import { usePromoteMessage } from "../../lib/queries";
import { KIND_STYLE, KINDS } from "../memory/kinds";
import { Button, Dialog, ErrorText, Field, Input, Select, Textarea } from "../ui";

const DEFAULT_KIND: Partial<Record<MessageDto["kind"], MemoryKind>> = { decision: "decision", blocker: "gotcha", question: "fact" };

/** "Promote to memory" (plan section 11): turn a board message into a memory entry linked back to it. */
export function PromoteDialog({ projectId, message, onClose }: { projectId: string; message: MessageDto; onClose: () => void }) {
  const promote = usePromoteMessage(projectId);
  const navigate = useNavigate();
  const firstLine = message.body.split("\n")[0]!.replace(/[*_`#>]/g, "").trim();
  const [kind, setKind] = useState<MemoryKind>(DEFAULT_KIND[message.kind] ?? "fact");
  const [title, setTitle] = useState(firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine);
  const [body, setBody] = useState(message.body);
  const [dupes, setDupes] = useState<{ id: string; title: string }[] | null>(null);

  const submit = (allowDuplicate = false) =>
    promote.mutate(
      { messageId: message.id, kind, title, body, tags: message.tags, ...(allowDuplicate ? { allowDuplicate } : {}) },
      {
        onSuccess: (r) => {
          if (r.outcome === "duplicate") setDupes(r.matches);
          else navigate(`/projects/${projectId}/memory?entry=${r.entry.id}`);
        },
      },
    );

  return (
    <Dialog wide title="Save to memory" description="Keep this as durable team knowledge that agents find with hub_search_memory. It links back to the message." onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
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
            {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus />}
          </Field>
        </div>
        <Field label="Body">{(id) => <Textarea id={id} rows={6} value={body} onChange={(e) => setBody(e.target.value)} required maxLength={16000} />}</Field>
        {dupes && (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/8 p-3 text-sm">
            <p className="font-medium text-warning-foreground">Memory already has a very similar entry. Not saved.</p>
            {dupes.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-2">
                <span className="truncate">{d.title}</span>
                <Button size="sm" onClick={() => navigate(`/projects/${projectId}/memory?entry=${d.id}`)}>
                  Open it
                </Button>
              </div>
            ))}
            <div>
              <Button size="sm" variant="ghost" onClick={() => submit(true)} disabled={promote.isPending}>
                Save anyway
              </Button>
            </div>
          </div>
        )}
        <ErrorText error={promote.isError ? errorMessage(promote.error) : null} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={promote.isPending || !title.trim() || !body.trim()}>
            {promote.isPending ? "Saving…" : "Save to memory"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
