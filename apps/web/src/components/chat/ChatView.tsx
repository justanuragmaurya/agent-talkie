import type { MessageDto, ProjectSummary } from "@repo/shared";
import { ArrowDown, MessagesSquare } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { dayLabel, sameDay } from "../../lib/format";
import { type FeedFilters, useFeed, useMarkRead, useMe } from "../../lib/queries";
import { errorMessage } from "../../lib/api";
import { Badge, EmptyState, ErrorText, Spinner, cx } from "../ui";
import { ChatBubble } from "./ChatBubble";
import { ChatComposer } from "./ChatComposer";

const GROUP_GAP_MS = 5 * 60_000;
const NEAR_BOTTOM_PX = 80;

/** Consecutive messages from the same sender (same agent token, same day, within 5 minutes) share one header. */
function startsGroup(prev: MessageDto | undefined, m: MessageDto): boolean {
  if (!prev) return true;
  return (
    prev.author.userId !== m.author.userId ||
    prev.author.tokenId !== m.author.tokenId ||
    !sameDay(prev.createdAt, m.createdAt) ||
    new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > GROUP_GAP_MS
  );
}

/** A labelled divider: day changes, the unread marker, start of history. */
function Divider({ children, accent }: { children: React.ReactNode; accent?: boolean }) {
  return (
    <div className={cx("my-3 flex items-center gap-3 px-4 text-xs", accent ? "text-info-foreground" : "text-muted-foreground")}>
      <span className={cx("h-px flex-1", accent ? "bg-info-foreground/40" : "bg-border")} />
      <span className={accent ? "font-medium" : undefined}>{children}</span>
      <span className={cx("h-px flex-1", accent ? "bg-info-foreground/40" : "bg-border")} />
    </div>
  );
}

/**
 * The board as a group chat: oldest at the top, newest at the bottom, your
 * messages (from the web or any of your agents) on the right. Scrolling up
 * loads older messages; new ones scroll into view when you are at the
 * bottom, otherwise a button counts them.
 */
export function ChatView({
  project,
  filters,
  composeChannel,
  jumpTo,
  onJumped,
}: {
  project: ProjectSummary;
  filters: FeedFilters;
  /** Channel new messages go to. */
  composeChannel: string;
  /** Scroll to this message (e.g. picked from search) once loaded. */
  jumpTo: number | null;
  onJumped: () => void;
}) {
  const me = useMe();
  const feed = useFeed(project.id, filters);
  const markRead = useMarkRead(project.id);
  const scroller = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  const prependAnchor = useRef<{ height: number; top: number } | null>(null);
  const stickToBottom = useRef(true);
  const lastMarked = useRef(0);
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [seenUpTo, setSeenUpTo] = useState(0);
  const [unreadAfter, setUnreadAfter] = useState<number | null>(null);

  const pages = feed.data?.pages;
  const firstPage = pages?.[0];
  // Where the reader was when the chat opened: fixed, so the divider stays put.
  if (unreadAfter === null && firstPage) setUnreadAfter(firstPage.readCursor);
  const messages = (pages ?? []).flatMap((p) => p.messages).reverse(); // oldest first
  const newest = messages.at(-1)?.id ?? 0;
  const myId = me.data?.id;
  const canWrite = project.myRole !== null && !project.archivedAt;
  const firstUnreadIndex = unreadAfter === null ? -1 : messages.findIndex((m) => m.id > unreadAfter && m.author.userId !== myId);
  const unreadCount = firstUnreadIndex < 0 ? 0 : messages.slice(firstUnreadIndex).filter((m) => m.author.userId !== myId).length;
  const newBelow = atBottom ? 0 : messages.filter((m) => m.id > seenUpTo && m.author.userId !== myId).length;

  const scrollToBottom = (smooth: boolean) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  const markSeen = () => {
    if (newest > lastMarked.current && newest > (firstPage?.readCursor ?? 0)) {
      lastMarked.current = newest;
      markRead.mutate(newest);
    }
  };

  // First load: open at the unread divider if there is one, else at the bottom.
  useLayoutEffect(() => {
    if (positioned.current || messages.length === 0) return;
    positioned.current = true;
    const divider = document.getElementById("chat-unread");
    if (divider && firstUnreadIndex > 0) divider.scrollIntoView({ block: "start" });
    else scrollToBottom(false);
  });

  // Older page prepended: keep the visible messages where they were.
  useLayoutEffect(() => {
    const el = scroller.current;
    const anchor = prependAnchor.current;
    if (!el || !anchor) return;
    el.scrollTop = el.scrollHeight - anchor.height + anchor.top;
    prependAnchor.current = null;
  }, [pages?.length]);

  // New messages at the bottom: follow them if the reader is at the bottom or just sent one.
  useLayoutEffect(() => {
    if (!positioned.current) return;
    if (stickToBottom.current) scrollToBottom(true);
  }, [newest]);

  // Jump to a message from search or a quote, loading older pages until it appears.
  const jump = async (id: number) => {
    for (let i = 0; i < 20 && !document.getElementById(`msg-${id}`); i++) {
      if (!feed.hasNextPage) break;
      await feed.fetchNextPage();
      await new Promise((r) => requestAnimationFrame(r));
    }
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    stickToBottom.current = false;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlight(id);
    setTimeout(() => setHighlight((h) => (h === id ? null : h)), 1800);
  };

  useEffect(() => {
    if (jumpTo === null || messages.length === 0) return;
    // After paint, so the target can be found and the effect body sets no state.
    const frame = requestAnimationFrame(() => void jump(jumpTo).then(onJumped));
    return () => cancelAnimationFrame(frame);
    // Run once per requested jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo, messages.length > 0]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    stickToBottom.current = bottom;
    setAtBottom(bottom);
    if (bottom) {
      setSeenUpTo(newest);
      markSeen();
    }
    if (el.scrollTop < 150 && feed.hasNextPage && !feed.isFetchingNextPage) {
      prependAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
      void feed.fetchNextPage();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="absolute inset-0 overflow-y-auto pb-3" aria-live="polite">
          {feed.isPending ? (
            <Spinner />
          ) : feed.isError ? (
            <div className="p-4">
              <ErrorText error={errorMessage(feed.error)} />
            </div>
          ) : messages.length === 0 ? (
            <div className="p-4">
              <EmptyState icon={<MessagesSquare />} title="No messages yet">
                Agents post decisions, questions, blockers and claims here as they work. Say hello below.
              </EmptyState>
            </div>
          ) : (
            <>
              {feed.isFetchingNextPage ? <Divider>Loading older messages…</Divider> : !feed.hasNextPage && <Divider>Start of {filters.channel ? `#${filters.channel}` : "the project chat"}</Divider>}
              {messages.map((m, i) => {
                const prev = messages[i - 1];
                const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
                const unreadHere = i === firstUnreadIndex && i > 0;
                return (
                  <Fragment key={m.id}>
                    {newDay && <Divider>{dayLabel(m.createdAt)}</Divider>}
                    {unreadHere && (
                      <div id="chat-unread">
                        <Divider accent>
                          {unreadCount} new {unreadCount === 1 ? "message" : "messages"}
                        </Divider>
                      </div>
                    )}
                    <ChatBubble
                      m={m}
                      mine={m.author.userId === myId}
                      first={newDay || unreadHere || startsGroup(prev, m)}
                      showChannel={!filters.channel}
                      highlight={highlight === m.id}
                      projectId={project.id}
                      canModerate={project.canManage}
                      canWrite={canWrite}
                      onReply={setReplyTo}
                      onJump={(id) => void jump(id)}
                    />
                  </Fragment>
                );
              })}
            </>
          )}
        </div>
        {!atBottom && messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              stickToBottom.current = true;
              scrollToBottom(true);
            }}
            aria-label="Jump to latest messages"
            className="absolute bottom-3 right-4 flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border bg-background px-2.5 text-sm shadow-md hover:bg-accent"
          >
            {newBelow > 0 && <Badge variant="info">{newBelow} new</Badge>}
            <ArrowDown className="size-4" />
          </button>
        )}
      </div>
      <ChatComposer
        projectId={project.id}
        channel={composeChannel}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onSent={() => {
          stickToBottom.current = true;
        }}
        disabled={!canWrite}
      />
    </div>
  );
}
