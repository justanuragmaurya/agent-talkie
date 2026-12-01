import type { ProjectSummary } from "@repo/shared";
import { ArrowLeft, Filter, Hash, Layers, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "../components/AppShell";
import { ChannelList } from "../components/board/ChannelList";
import { LiveIndicator } from "../components/board/LiveIndicator";
import { ChatBubble } from "../components/chat/ChatBubble";
import { ChatView } from "../components/chat/ChatView";
import { Button, EmptyState, ErrorText, Input, Menu, Select, Spinner, cx } from "../components/ui";
import { errorMessage } from "../lib/api";
import { type FeedFilters, useBoardSearch, useChannels, useMe, useMembers } from "../lib/queries";

const KIND_FILTERS = [
  { value: "", label: "All kinds" },
  { value: "question,blocker", label: "Questions & blockers" },
  { value: "decision", label: "Decisions" },
  { value: "claim", label: "Claims" },
  { value: "note", label: "Notes" },
];

export function ProjectBoard() {
  const project = useOutletContext<ProjectSummary>();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const channel = params.get("channel");
  const kinds = params.get("kinds") ?? "";
  const source = (params.get("source") as FeedFilters["source"]) ?? undefined;
  const author = params.get("author") ?? undefined;
  const q = params.get("q") ?? "";
  const [searchOpen, setSearchOpen] = useState(Boolean(q));
  const [draft, setDraft] = useState(q);
  const [jumpTo, setJumpTo] = useState<number | null>(null);

  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const filters: FeedFilters = useMemo(
    () => ({ channel: channel ?? undefined, kinds: kinds ? kinds.split(",") : undefined, source, author }),
    [channel, kinds, source, author],
  );
  const filtered = Boolean(kinds || source || author);
  const search = useBoardSearch(project.id, q);
  const members = useMembers(project.id);
  const channels = useChannels(project.id);
  const current = channels.data?.find((c) => c.slug === channel);
  const archived = Boolean(project.archivedAt);

  const closeSearch = () => {
    setSearchOpen(false);
    setDraft("");
    set("q", null);
  };

  return (
    <Page title="Board" crumbs={[project.name]} actions={<LiveIndicator />} fill>
      <div className="grid h-[calc(100dvh-4.25rem)] gap-4 md:h-[calc(100dvh-5.25rem)] md:grid-cols-[13rem_minmax(0,1fr)]">
        <div className="hidden min-h-0 overflow-y-auto md:block">
          <ChannelList projectId={project.id} current={channel} onSelect={(c) => set("channel", c)} canCreate={!archived && project.myRole !== null} />
        </div>

        <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card" aria-label="Chat">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-4">
            {searchOpen ? (
              <form
                className="flex flex-1 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  set("q", draft.trim() || null);
                }}
              >
                <Button variant="ghost" size="icon" aria-label="Close search" onClick={closeSearch}>
                  <ArrowLeft />
                </Button>
                <Input autoFocus placeholder="Search messages… (quotes for phrases, -word to exclude)" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Search messages" />
              </form>
            ) : (
              <>
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  {channel ? <Hash className="size-4" /> : <Layers className="size-4" />}
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate font-medium">{channel ? `#${channel}` : "All channels"}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {current?.description ||
                      (members.data ? `${members.data.map((m) => (m.userId === me.data?.id ? "You" : m.name.split(" ")[0])).join(", ")} and their agents` : " ")}
                  </div>
                </div>
                <div className="md:hidden">
                  <Select value={channel ?? ""} onChange={(e) => set("channel", e.target.value || null)} aria-label="Channel" className="w-32">
                    <option value="">All</option>
                    {channels.data?.map((c) => (
                      <option key={c.id} value={c.slug}>
                        #{c.slug}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button variant="ghost" size="icon" aria-label="Search messages" onClick={() => setSearchOpen(true)}>
                  <Search />
                </Button>
                <Menu
                  align="end"
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="icon" aria-label="Filter messages" className={cx("relative", filtered && "text-foreground")}>
                      <Filter />
                      {filtered && <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-info-foreground" />}
                    </Button>
                  )}
                >
                  {() => (
                    <div className="flex w-60 flex-col gap-2 p-2">
                      <Select value={kinds} onChange={(e) => set("kinds", e.target.value || null)} aria-label="Kind">
                        {KIND_FILTERS.map((k) => (
                          <option key={k.label} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </Select>
                      <Select value={source ?? ""} onChange={(e) => set("source", e.target.value || null)} aria-label="Source">
                        <option value="">Agents and people</option>
                        <option value="agent">Agents only</option>
                        <option value="human">People only</option>
                      </Select>
                      <Select value={author ?? ""} onChange={(e) => set("author", e.target.value || null)} aria-label="Author">
                        <option value="">Anyone</option>
                        {members.data?.map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.userId === me.data?.id ? "You" : m.name}
                          </option>
                        ))}
                      </Select>
                      {filtered && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setParams(
                              (prev) => {
                                const next = new URLSearchParams(prev);
                                ["kinds", "source", "author"].forEach((k) => next.delete(k));
                                return next;
                              },
                              { replace: true },
                            )
                          }
                        >
                          <X />
                          Clear filters
                        </Button>
                      )}
                    </div>
                  )}
                </Menu>
              </>
            )}
          </header>

          {q ? (
            <div className="min-h-0 flex-1 overflow-y-auto pb-4">
              {search.isPending ? (
                <Spinner label="Searching" />
              ) : search.isError ? (
                <div className="p-4">
                  <ErrorText error={errorMessage(search.error)} />
                </div>
              ) : search.data.messages.length === 0 ? (
                <div className="p-4">
                  <EmptyState icon={<Search />} title={`No messages match “${q}”`}>
                    Try fewer words, a quoted phrase, or -word to exclude.
                  </EmptyState>
                </div>
              ) : (
                <>
                  <p className="px-4 pt-3 text-xs text-muted-foreground">
                    {search.data.messages.length}
                    {search.data.hasMore ? "+" : ""} results for “{q}”, best match first. Click one to see it in the chat.
                  </p>
                  {search.data.messages.map((m) => (
                    <div
                      key={m.id}
                      className="cursor-pointer"
                      onClick={() => {
                        setSearchOpen(false);
                        setDraft("");
                        setParams(
                          (prev) => {
                            const next = new URLSearchParams(prev);
                            ["q", "channel", "kinds", "source", "author"].forEach((k) => next.delete(k));
                            return next;
                          },
                          { replace: true },
                        );
                        setJumpTo(m.id);
                      }}
                    >
                      <ChatBubble
                        m={m}
                        mine={m.author.userId === me.data?.id}
                        first
                        showChannel
                        highlight={false}
                        projectId={project.id}
                        canModerate={project.canManage}
                        canWrite={false}
                        onReply={() => {}}
                        onJump={() => {}}
                      />
                    </div>
                  ))}
                </>
              )}
            </div>
          ) : (
            <ChatView
              key={JSON.stringify(filters)}
              project={project}
              filters={filters}
              composeChannel={channel ?? "general"}
              jumpTo={jumpTo}
              onJumped={() => setJumpTo(null)}
            />
          )}
        </section>
      </div>
    </Page>
  );
}
