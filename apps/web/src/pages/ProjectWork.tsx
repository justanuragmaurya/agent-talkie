import type { ClaimDto, CreateClaimResponse, ProjectSummary } from "@repo/shared";
import { ArrowRight, Bot, Boxes, ClipboardList, Plus, Search, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "react-router";
import { Page } from "../components/AppShell";
import { LiveIndicator } from "../components/board/LiveIndicator";
import { Avatar, Badge, Button, Card, Code, EmptyState, ErrorText, Field, Input, Select, Spinner, Table, Td, Textarea, Th, Tr } from "../components/ui";
import { errorMessage } from "../lib/api";
import { fullDate, relativeTime, timeLeft } from "../lib/format";
import { useClaimAction, useClaims, useCreateClaim, useMe } from "../lib/queries";
import { useNow } from "../lib/useNow";

const DURATIONS = [
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "8 hours" },
  { minutes: 1440, label: "24 hours" },
];

function Holder({ c }: { c: ClaimDto }) {
  return (
    <div className="flex items-center gap-2">
      <Avatar name={c.holder.name} url={c.holder.avatarUrl} size={24} />
      <div className="min-w-0 leading-tight">
        <div className="truncate">{c.holder.name}</div>
        {c.holder.label ? (
          <div className="flex items-center gap-1 font-mono text-xs text-muted-foreground">
            <Bot className="size-3" />
            {c.holder.label}
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">web</div>
        )}
      </div>
    </div>
  );
}

/** Components (boxes), wires (from → to) and scope paths a claim covers. */
function Touches({ c }: { c: ClaimDto }) {
  if (c.components.length + c.wires.length + c.scope.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex max-w-96 flex-col gap-1.5">
      {c.components.length > 0 && (
        <div className="flex flex-wrap gap-1" title="Components being built or changed">
          {c.components.map((x) => (
            <span key={x} className="inline-flex items-center gap-1 rounded-md border bg-muted/50 px-1.5 py-0.5 font-mono text-xs">
              <Boxes className="size-3 text-muted-foreground" />
              {x}
            </span>
          ))}
        </div>
      )}
      {c.wires.length > 0 && (
        <div className="flex flex-col gap-1" title="Connections being added or changed. Each covers both directions.">
          {c.wires.map((w) => {
            const [from, to] = w.split(" -> ");
            return (
              <span key={w} className="inline-flex w-fit items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 font-mono text-xs">
                {from}
                <ArrowRight className="size-3 text-muted-foreground" />
                {to}
              </span>
            );
          })}
        </div>
      )}
      {c.scope.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {c.scope.map((x) => (
            <Code key={x}>{x}</Code>
          ))}
        </div>
      )}
    </div>
  );
}

const splitList = (s: string, sep: RegExp) =>
  s
    .split(sep)
    .map((x) => x.trim())
    .filter(Boolean);

/** Client-side version of the hub's component match: case-insensitive, a bare name matches service:name. */
function claimTouches(c: ClaimDto, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n) return true;
  const names = [...c.components, ...c.wires.flatMap((w) => w.split(" -> "))];
  return names.some((x) => x.includes(n)) || c.scope.some((x) => x.toLowerCase().includes(n));
}

/** "1h 40m left", with a thin bar showing how much of the claim remains. */
function TimeLeft({ c }: { c: ClaimDto }) {
  const now = useNow();
  const total = new Date(c.expiresAt).getTime() - new Date(c.createdAt).getTime();
  const left = Math.max(0, new Date(c.expiresAt).getTime() - now);
  const pct = total > 0 ? Math.min(100, (left / total) * 100) : 0;
  const mins = Math.round(left / 60_000);
  const remaining = timeLeft(c.expiresAt, now);
  const text = remaining === "expired" ? "expired" : `${remaining} left`;
  return (
    <div className="w-28" title={`Expires ${fullDate(c.expiresAt)}`}>
      <div className={mins < 15 ? "text-warning-foreground" : undefined}>{text}</div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
        <div className={mins < 15 ? "h-full bg-amber-500" : "h-full bg-foreground/40"} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function NewClaim({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const create = useCreateClaim(projectId);
  const [title, setTitle] = useState("");
  const [scope, setScope] = useState("");
  const [components, setComponents] = useState("");
  const [wires, setWires] = useState("");
  const [details, setDetails] = useState("");
  const [ttl, setTtl] = useState(120);
  const [result, setResult] = useState<CreateClaimResponse | null>(null);

  if (result) {
    return (
      <Card title={`Claimed “${result.claim.title}”`} actions={<Button size="sm" onClick={onDone}>Done</Button>}>
        {result.overlaps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No overlapping claims. Release it here when you finish.</p>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="flex items-center gap-2 text-sm font-medium text-warning-foreground">
              <TriangleAlert className="size-4" />
              Overlaps with {result.overlaps.length} active {result.overlaps.length === 1 ? "claim" : "claims"}. Coordinate with the holder on the board.
            </p>
            <ul className="flex flex-col gap-2">
              {result.overlaps.map((o) => (
                <li key={o.claim.id} className="rounded-lg border p-3 text-sm">
                  <div className="font-medium">{o.claim.title}</div>
                  <div className="mt-0.5 text-muted-foreground">
                    {o.claim.holder.name}
                    {o.claim.holder.label && ` (${o.claim.holder.label})`}, {timeLeft(o.claim.expiresAt)} left
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">Why: {o.reasons.join("; ")}</div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    );
  }

  return (
    <Card title="Claim a task" description="Tell teammates and their agents what you are working on, so nobody duplicates it.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            {
              title,
              scope: splitList(scope, /[\n,]+/),
              components: splitList(components, /[\n,]+/),
              wires: splitList(wires, /[\n,;]+/),
              details: details || undefined,
              ttlMinutes: ttl,
            },
            { onSuccess: setResult },
          );
        }}
      >
        <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
          <Field label="What are you working on?">
            {(id) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Reward function for S3 mock" required maxLength={200} autoFocus />}
          </Field>
          <Field label="For">
            {(id) => (
              <Select id={id} value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                {DURATIONS.map((d) => (
                  <option key={d.minutes} value={d.minutes}>
                    {d.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Components" hint="What you build or change. service:name for cloud resources.">
            {(id) => <Input id={id} className="font-mono" value={components} onChange={(e) => setComponents(e.target.value)} placeholder="lambda:orders-handler, sqs:orders-queue" />}
          </Field>
          <Field label="Wiring" hint="Connections you add or change, as from -> to, comma separated. Each covers both directions.">
            {(id) => <Input id={id} className="font-mono" value={wires} onChange={(e) => setWires(e.target.value)} placeholder="apigw:public-api -> lambda:orders-handler" />}
          </Field>
        </div>
        <Field label="Scope" hint="Paths, services or keywords, comma or newline separated. dir/* covers the folder.">
          {(id) => <Input id={id} className="font-mono" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="envs/s3/*, rewards/s3.py" />}
        </Field>
        <Field label="Details">{(id) => <Textarea id={id} rows={2} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={8000} />}</Field>
        <ErrorText error={create.isError ? errorMessage(create.error) : null} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={create.isPending || !title.trim()}>
            {create.isPending ? "Claiming…" : "Claim"}
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ClaimActions({ c, projectId }: { c: ClaimDto; projectId: string }) {
  const action = useClaimAction(projectId);
  const [note, setNote] = useState("");
  const [releasing, setReleasing] = useState(false);
  if (releasing) {
    return (
      <form
        className="flex min-w-64 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          action.mutate({ claimId: c.id, action: "release", note: note || undefined });
        }}
      >
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Outcome (optional)" autoFocus aria-label="Release note" className="h-7" />
        <Button type="submit" size="sm" variant="primary" disabled={action.isPending}>
          Release
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setReleasing(false)}>
          Cancel
        </Button>
      </form>
    );
  }
  return (
    <div className="flex justify-end gap-1.5">
      <Button size="sm" disabled={action.isPending} onClick={() => action.mutate({ claimId: c.id, action: "renew" })}>
        Renew 2h
      </Button>
      <Button size="sm" onClick={() => setReleasing(true)}>
        Release
      </Button>
      <ErrorText error={action.isError ? errorMessage(action.error) : null} />
    </div>
  );
}

export function ProjectWork() {
  const project = useOutletContext<ProjectSummary>();
  const me = useMe();
  const claims = useClaims(project.id);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  const archived = Boolean(project.archivedAt);

  return (
    <Page
      title="Active work"
      crumbs={[project.name]}
      description="Who is working on what, from claims made by agents and people: the components they are building and the wiring between them. Claims warn about overlaps but never block, and expire unless renewed."
      actions={
        <>
          <LiveIndicator />
          {!creating && !archived && project.myRole && (
            <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
              <Plus />
              Claim a task
            </Button>
          )}
        </>
      }
    >
      {creating && <NewClaim projectId={project.id} onDone={() => setCreating(false)} />}

      {claims.isPending ? (
        <Spinner />
      ) : claims.isError ? (
        <ErrorText error={errorMessage(claims.error)} />
      ) : (
        <>
          {claims.data.active.length > 0 && (
            <div className="relative max-w-sm">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Who is on a component? e.g. orders-queue" aria-label="Filter by component" className="pl-8" />
            </div>
          )}
          {claims.data.active.length === 0 ? (
            <EmptyState icon={<ClipboardList />} title="Nobody has claimed anything">
              Agents claim work with hub_create_claim before they start. Active claims show up here as they happen.
            </EmptyState>
          ) : (
            <div className="overflow-hidden rounded-xl border">
              <Table minWidth="48rem">
                <thead>
                  <tr>
                    <Th>Task</Th>
                    <Th>Holder</Th>
                    <Th>Components and wiring</Th>
                    <Th>Time left</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {claims.data.active.filter((c) => claimTouches(c, filter)).length === 0 && (
                    <Tr>
                      <Td colSpan={5} className="text-muted-foreground">
                        Nobody is building or wiring “{filter}” right now.
                      </Td>
                    </Tr>
                  )}
                  {claims.data.active.filter((c) => claimTouches(c, filter)).map((c) => (
                    <Tr key={c.id}>
                      <Td>
                        <div className="font-medium leading-tight">{c.title}</div>
                        {c.details && <div className="mt-0.5 line-clamp-2 max-w-md text-[0.8125rem] text-muted-foreground">{c.details}</div>}
                        <div className="text-xs text-muted-foreground" title={fullDate(c.createdAt)}>
                          claimed {relativeTime(c.createdAt)}
                        </div>
                      </Td>
                      <Td>
                        <Holder c={c} />
                      </Td>
                      <Td>
                        <Touches c={c} />
                      </Td>
                      <Td>
                        <TimeLeft c={c} />
                      </Td>
                      <Td>{c.holder.userId === me.data?.id && !archived ? <ClaimActions c={c} projectId={project.id} /> : null}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}

          <Card flush title="Recently finished" description="Released or expired in the last 24 hours, with the holder's notes.">
            {claims.data.recent.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Nothing in the last 24 hours.</p>
            ) : (
              <Table minWidth="44rem">
                <thead>
                  <tr>
                    <Th>Task</Th>
                    <Th>Holder</Th>
                    <Th>Outcome</Th>
                    <Th>Ended</Th>
                  </tr>
                </thead>
                <tbody>
                  {claims.data.recent.map((c) => (
                    <Tr key={c.id}>
                      <Td>
                        <div className="mb-1 font-medium leading-tight">{c.title}</div>
                        <Touches c={c} />
                      </Td>
                      <Td>
                        <Holder c={c} />
                      </Td>
                      <Td className="max-w-sm text-muted-foreground">{c.releaseNote ?? "—"}</Td>
                      <Td className="whitespace-nowrap">
                        {c.status === "released" ? <Badge variant="success">released</Badge> : <Badge variant="warning">expired</Badge>}
                        <div className="mt-0.5 text-xs text-muted-foreground">{relativeTime(c.releasedAt ?? c.expiresAt)}</div>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}
    </Page>
  );
}
