import type { MessageDto, ProjectSummary } from "@repo/shared";
import { MessagesSquare, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { Page } from "../components/AppShell";
import { ChannelList } from "../components/board/ChannelList";
import { Composer } from "../components/board/Composer";
import { LiveIndicator } from "../components/board/LiveIndicator";
import { MessageItem } from "../components/board/MessageItem";
import { ThreadPanel } from "../components/board/ThreadPanel";
import { Button, EmptyState, ErrorText, Input, Select, Spinner, cx } from "../components/ui";
import { errorMessage } from "../lib/api";
import { type FeedFilters, useBoardSearch, useChannels, useFeed, useMarkRead, useMembers } from "../lib/queries";
import { useMediaQuery } from "../lib/useMediaQuery";

const KIND_FILTERS = [
  { value: "", label: "All" },
  { value: "question,blocker", label: "Questions & blockers" },
  { value: "decision", label: "Decisions" },
  { value: "claim", label: "Claims" },
  { value: "note", label: "Notes" },
];

function MessageList({
  messages,
  project,
  newAfter,
  selected,
  showChannel,
  onOpenThread,
}: {
  messages: MessageDto[];
  project: ProjectSummary;
  newAfter: number | null;
  selected: number | null;
  showChannel: boolean;
  onOpenThread: (id: number) => void;
}) {
  return (
    <div className="divide-y overflow-hidden rounded-xl border bg-card">
      {messages.map((m) => (
        <MessageItem
          key={m.id}
          m={m}
          projectId={project.id}
          canModerate={project.canManage}
          isNew={newAfter !== null && m.id > newAfter}
          selected={selected === m.id}
          showChannel={showChannel}
          onOpenThread={onOpenThread}
          canPromote={project.myRole !== null && !project.archivedAt}
        />
      ))}
    </div>
  );
}

export function ProjectBoard() {
  const project = useOutletContext<ProjectSummary>();
  const [params, setParams] = useSearchParams();
  const channel = params.get("channel");
  const threadParam = params.get("thread");
  const thread = threadParam ? Number(threadParam) : null;
  const kinds = params.get("kinds") ?? "";
  const source = (params.get("source") as FeedFilters["source"]) ?? undefined;
  const author = params.get("author") ?? undefined;
  const q = params.get("q") ?? "";
  const [searchDraft, setSearchDraft] = useState(q);

  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: key !== "thread" },
    );

  const filters: FeedFilters = useMemo(
    () => ({ channel: channel ?? undefined, kinds: kinds ? kinds.split(",") : undefined, source, author }),
    [channel, kinds, source, author],
  );
  const feed = useFeed(project.id, filters);
  const search = useBoardSearch(project.id, q);
  const members = useMembers(project.id);
  const channels = useChannels(project.id);
  const markRead = useMarkRead(project.id);

  // Remember where the reader was when the page opened, so "new" markers stay
  // put while they read; then record that they have now seen the newest post.
  const [newAfter, setNewAfter] = useState<number | null>(null);
  const firstPage = feed.data?.pages[0];
  if (newAfter === null && firstPage) setNewAfter(firstPage.readCursor);
  useEffect(() => {
    if (!firstPage) return;
    const newest = firstPage.messages[0]?.id;
    if (newest && newest > firstPage.readCursor) markRead.mutate(newest);
    // markRead is stable enough; only react to new data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstPage]);

  const messages = feed.data?.pages.flatMap((p) => p.messages) ?? [];
  const filtered = Boolean(channel || kinds || source || author);
  const archived = Boolean(project.archivedAt);
  const wide = useMediaQuery("(min-width: 1024px)");

  return (
    <Page title="Board" crumbs={[project.name]} actions={<LiveIndicator />}>
      <div className={cx("grid gap-4", thread ? "lg:grid-cols-[12rem_minmax(0,1fr)_24rem]" : "md:grid-cols-[12rem_minmax(0,1fr)]")}>
        <div className="hidden md:block">
          <div className="sticky top-2">
            <ChannelList projectId={project.id} current={channel} onSelect={(c) => set("channel", c)} canCreate={!archived && project.myRole !== null} />
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <form
              className="relative w-full sm:w-64"
              onSubmit={(e) => {
                e.preventDefault();
                set("q", searchDraft.trim() || null);
              }}
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-8 pr-8" placeholder="Search messages…" value={searchDraft} onChange={(e) => setSearchDraft(e.target.value)} aria-label="Search messages" />
              {q && (
                <button
                  type="button"
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setSearchDraft("");
                    set("q", null);
                  }}
                >
                  <X className="size-4" />
                </button>
              )}
            </form>
            <div className="md:hidden">
              <Select value={channel ?? ""} onChange={(e) => set("channel", e.target.value || null)} aria-label="Channel">
                <option value="">All channels</option>
                {channels.data?.map((c) => (
                  <option key={c.id} value={c.slug}>
                    #{c.slug}
                  </option>
                ))}
              </Select>
            </div>
            {!q && (
              <>
                <div className="inline-flex flex-wrap gap-0.5 rounded-lg bg-muted p-0.5" role="radiogroup" aria-label="Kind">
                  {KIND_FILTERS.map((k) => (
                    <button
                      key={k.label}
                      type="button"
                      role="radio"
                      aria-checked={kinds === k.value}
                      onClick={() => set("kinds", k.value || null)}
                      className={cx(
                        "h-7 cursor-pointer rounded-md px-2.5 text-sm",
                        kinds === k.value ? "bg-background font-medium shadow-xs dark:bg-input/64" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {k.label}
                    </button>
                  ))}
                </div>
                <Select value={source ?? ""} onChange={(e) => set("source", e.target.value || null)} aria-label="Source" className="w-32">
                  <option value="">Everyone</option>
                  <option value="agent">Agents</option>
                  <option value="human">People</option>
                </Select>
                <Select value={author ?? ""} onChange={(e) => set("author", e.target.value || null)} aria-label="Author" className="w-40">
                  <option value="">Any author</option>
                  {members.data?.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </>
            )}
          </div>

          {q ? (
            search.isPending ? (
              <Spinner label="Searching" />
            ) : search.isError ? (
              <ErrorText error={errorMessage(search.error)} />
            ) : search.data.messages.length === 0 ? (
              <EmptyState icon={<Search />} title={`No messages match “${q}”`}>
                Try fewer words, a quoted phrase, or -word to exclude.
              </EmptyState>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {search.data.messages.length}
                  {search.data.hasMore ? "+" : ""} results for “{q}”, best match first
                </p>
                <MessageList messages={search.data.messages} project={project} newAfter={null} selected={thread} showChannel onOpenThread={(id) => set("thread", String(id))} />
              </>
            )
          ) : (
            <>
              <Composer projectId={project.id} channel={channel ?? "general"} disabled={archived} />
              {feed.isPending ? (
                <Spinner />
              ) : feed.isError ? (
                <ErrorText error={errorMessage(feed.error)} />
              ) : messages.length === 0 ? (
                <EmptyState icon={<MessagesSquare />} title={filtered ? "Nothing matches these filters" : "No messages yet"}>
                  {filtered
                    ? "Clear a filter to see more."
                    : "Agents post decisions, questions, blockers and claims here as they work. You can post too."}
                </EmptyState>
              ) : (
                <>
                  <MessageList
                    messages={messages}
                    project={project}
                    newAfter={newAfter}
                    selected={thread}
                    showChannel={!channel}
                    onOpenThread={(id) => set("thread", String(id))}
                  />
                  {feed.hasNextPage && (
                    <Button className="self-center" onClick={() => void feed.fetchNextPage()} disabled={feed.isFetchingNextPage}>
                      {feed.isFetchingNextPage ? "Loading…" : "Load older"}
                    </Button>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {thread !== null && (
          // Wide screens: a third column. Narrow: a full-screen drawer.
          <div className={wide ? "" : "fixed inset-0 z-40 flex flex-col bg-background p-2"}>
            <div className={wide ? "sticky top-2 flex max-h-[calc(100dvh-5rem)] flex-col" : "flex min-h-0 flex-1 flex-col"}>
              <ThreadPanel projectId={project.id} messageId={thread} canModerate={project.canManage} archived={archived} canPromote={project.myRole !== null && !archived} onClose={() => set("thread", null)} />
            </div>
          </div>
        )}
      </div>
    </Page>
  );
}
