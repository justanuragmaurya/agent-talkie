import type { ClaimDto, CreateClaimResponse, ProjectSummary } from "@repo/shared";
import { Bot, ClipboardList, Plus, TriangleAlert } from "lucide-react";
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

function Scope({ scope }: { scope: string[] }) {
  if (scope.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex max-w-80 flex-wrap gap-1">
      {scope.map((s) => (
        <Code key={s}>{s}</Code>
      ))}
    </div>
  );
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
              scope: scope
                .split(/[\n,]+/)
                .map((s) => s.trim())
                .filter(Boolean),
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
  const archived = Boolean(project.archivedAt);

  return (
    <Page
      title="Active work"
      crumbs={[project.name]}
      description="Who is working on what, from claims made by agents and people. Claims warn about overlaps but never block, and expire unless renewed."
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
                    <Th>Scope</Th>
                    <Th>Time left</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {claims.data.active.map((c) => (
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
                        <Scope scope={c.scope} />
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
                        <div className="font-medium leading-tight">{c.title}</div>
                        <Scope scope={c.scope} />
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
