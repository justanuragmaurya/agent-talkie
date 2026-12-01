import { Hash, Layers, Plus } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../lib/api";
import { useChannels, useCreateChannel } from "../../lib/queries";
import { Button, ErrorText, Input, cx } from "../ui";

export function ChannelList({
  projectId,
  current,
  onSelect,
  canCreate,
}: {
  projectId: string;
  current: string | null;
  onSelect: (slug: string | null) => void;
  canCreate: boolean;
}) {
  const channels = useChannels(projectId);
  const create = useCreateChannel(projectId);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  const item = (active: boolean) =>
    cx(
      "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm [&_svg]:size-4 [&_svg]:shrink-0",
      active ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent hover:text-foreground",
    );

  return (
    <nav aria-label="Channels" className="flex flex-col gap-0.5">
      <div className="flex h-8 items-center justify-between px-2 text-xs font-medium text-muted-foreground">
        Channels
        {canCreate && (
          <button type="button" aria-label="New channel" onClick={() => setAdding((a) => !a)} className="cursor-pointer rounded p-0.5 hover:bg-accent hover:text-foreground">
            <Plus className="size-3.5" />
          </button>
        )}
      </div>
      <button type="button" className={item(current === null)} onClick={() => onSelect(null)}>
        <Layers />
        All channels
      </button>
      {channels.data?.map((c) => (
        <button key={c.id} type="button" className={item(current === c.slug)} onClick={() => onSelect(c.slug)} title={c.description || c.name}>
          <Hash />
          <span className="truncate">{c.slug}</span>
        </button>
      ))}
      {adding && (
        <form
          className="mt-1 flex flex-col gap-1.5 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { slug, name: name.trim() },
              {
                onSuccess: (c) => {
                  setName("");
                  setAdding(false);
                  onSelect(c.slug);
                },
              },
            );
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Channel name" autoFocus aria-label="Channel name" />
          {slug && <span className="px-1 font-mono text-xs text-muted-foreground">#{slug}</span>}
          <ErrorText error={create.isError ? errorMessage(create.error) : null} />
          <Button type="submit" size="sm" variant="primary" disabled={slug.length < 2 || create.isPending}>
            Add channel
          </Button>
        </form>
      )}
    </nav>
  );
}
