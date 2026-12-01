import type { AgentTokenInfo, CreatedAgentToken, ProjectSummary } from "@repo/shared";
import { useState } from "react";
import { useOutletContext } from "react-router";
import { errorMessage } from "../lib/api";
import { fullDate, relativeTime } from "../lib/format";
import { useCreateToken, useMe, useTokenAction, useTokens } from "../lib/queries";
import { AGENT_INSTRUCTIONS, CLIENT_SNIPPETS, mcpUrl } from "../lib/snippets";
import { Badge, Button, Card, CodeBlock, ConfirmButton, CopyButton, ErrorText, Field, Input, Select, Spinner, cx } from "../components/ui";

const LIFETIMES = [7, 30, 90, 180, 365];

function CreateTokenForm({ project, onCreated }: { project: ProjectSummary; onCreated: (t: CreatedAgentToken) => void }) {
  const me = useMe();
  const create = useCreateToken(project.id);
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const firstName = me.data?.name.split(" ")[0]?.toLowerCase() ?? "me";

  if (project.archivedAt) return <p className="text-sm text-zinc-500">This project is archived, so no new tokens can be created.</p>;
  if (!project.myRole) return <p className="text-sm text-zinc-500">Add yourself to the project in Settings to create a token for it.</p>;

  return (
    <form
      className="grid gap-4 sm:grid-cols-[1fr_10rem_auto] sm:items-start"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          { label, ttlDays },
          {
            onSuccess: (t) => {
              setLabel("");
              onCreated(t);
            },
          },
        );
      }}
    >
      <Field label="Label" hint="Which agent on which machine. One token per agent makes revoking easy.">
        {(id) => (
          <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`${firstName}-laptop-claude-code`} required maxLength={100} />
        )}
      </Field>
      <Field label="Expires after">
        {(id) => (
          <Select id={id} value={ttlDays} onChange={(e) => setTtlDays(Number(e.target.value))}>
            {LIFETIMES.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="sm:pt-[1.625rem]">
        <Button type="submit" disabled={create.isPending || !label.trim()}>
          {create.isPending ? "Creating…" : "Create token"}
        </Button>
      </div>
      <div className="sm:col-span-3">
        <ErrorText error={create.isError ? errorMessage(create.error) : null} />
      </div>
    </form>
  );
}

function NewTokenPanel({ token, onDone }: { token: CreatedAgentToken; onDone: () => void }) {
  const [client, setClient] = useState(CLIENT_SNIPPETS[0]!.id);
  const snippet = CLIENT_SNIPPETS.find((s) => s.id === client)!;
  return (
    <Card
      className="border-indigo-300 ring-4 ring-indigo-500/10 dark:border-indigo-500/40"
      title={`Token created: ${token.label}`}
      description="Copy it now. It is shown only once; if you lose it, revoke it and create another."
      actions={
        <Button variant="secondary" size="sm" onClick={onDone}>
          Done
        </Button>
      }
    >
      <div className="space-y-6">
        <div className="space-y-2">
          <h3 className="text-sm font-medium">1. Token</h3>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950">
              {token.token}
            </code>
            <CopyButton text={token.token} />
          </div>
          <p className="text-xs text-zinc-500">
            Endpoint: <code>{mcpUrl()}</code>
          </p>
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">2. Add the hub to your agent</h3>
          <div className="flex flex-wrap gap-1" role="tablist">
            {CLIENT_SNIPPETS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={s.id === client}
                onClick={() => setClient(s.id)}
                className={cx(
                  "rounded-md px-2.5 py-1 text-sm",
                  s.id === client
                    ? "bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                    : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-zinc-500">{snippet.where}</p>
          <CodeBlock code={snippet.code(token.token)} label={snippet.language} />
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">3. Tell the agent to use it</h3>
          <p className="text-xs text-zinc-500">
            Paste into the project's <code>CLAUDE.md</code>, <code>AGENTS.md</code> or equivalent. The tools only help if agents are told when to call them.
          </p>
          <CodeBlock code={AGENT_INSTRUCTIONS} label="markdown" />
        </div>
      </div>
    </Card>
  );
}

const STATUS_COLOR = { active: "green", expired: "amber", revoked: "red" } as const;

function TokenRow({ t, projectId, mine, showOwner }: { t: AgentTokenInfo; projectId: string; mine: boolean; showOwner: boolean }) {
  const action = useTokenAction(projectId);
  return (
    <tr className="align-top">
      <td className="py-3 pr-4">
        <div className="font-medium">{t.label}</div>
        <div className="text-xs text-zinc-500">
          <code>hub_{t.prefix}_…</code>
          {showOwner && <> · {t.userName}</>}
        </div>
      </td>
      <td className="py-3 pr-4">
        <Badge color={STATUS_COLOR[t.status]}>{t.status}</Badge>
      </td>
      <td className="py-3 pr-4 text-sm text-zinc-600 dark:text-zinc-400" title={t.lastUsedAt ? fullDate(t.lastUsedAt) : undefined}>
        {t.lastUsedAt ? relativeTime(t.lastUsedAt) : "never"}
      </td>
      <td className="py-3 pr-4 text-sm text-zinc-600 dark:text-zinc-400" title={fullDate(t.expiresAt)}>
        {t.status === "revoked" ? "—" : relativeTime(t.expiresAt)}
      </td>
      <td className="py-3 text-right">
        <div className="flex justify-end gap-2">
          {mine && t.status !== "revoked" && (
            <Button variant="secondary" size="sm" disabled={action.isPending} onClick={() => action.mutate({ tokenId: t.id, action: "renew" })}>
              Renew
            </Button>
          )}
          {t.status !== "revoked" && (
            <ConfirmButton disabled={action.isPending} confirmLabel="Confirm revoke" onConfirm={() => action.mutate({ tokenId: t.id, action: "revoke" })}>
              Revoke
            </ConfirmButton>
          )}
        </div>
        <ErrorText error={action.isError ? errorMessage(action.error) : null} />
      </td>
    </tr>
  );
}

export function ProjectConnect() {
  const project = useOutletContext<ProjectSummary>();
  const me = useMe();
  const tokens = useTokens(project.id);
  const [created, setCreated] = useState<CreatedAgentToken | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  const visible = tokens.data?.filter((t) => showInactive || t.status === "active") ?? [];
  const hidden = (tokens.data?.length ?? 0) - visible.length;

  return (
    <div className="space-y-6">
      {created && <NewTokenPanel token={created} onDone={() => setCreated(null)} />}

      <Card title="Connect an agent" description="Each token connects one agent to this project as you. Tool calls are attributed to you and the token's label.">
        <CreateTokenForm project={project} onCreated={setCreated} />
      </Card>

      <Card
        title={project.canManage ? "Agent tokens" : "Your agent tokens"}
        description={project.canManage ? "Everyone's tokens for this project. You can revoke any of them." : undefined}
        actions={
          hidden > 0 || showInactive ? (
            <Button variant="ghost" size="sm" onClick={() => setShowInactive((v) => !v)}>
              {showInactive ? "Hide expired and revoked" : `Show ${hidden} expired or revoked`}
            </Button>
          ) : undefined
        }
      >
        {tokens.isPending ? (
          <Spinner />
        ) : tokens.isError ? (
          <ErrorText error={errorMessage(tokens.error)} />
        ) : visible.length === 0 ? (
          <p className="text-sm text-zinc-500">No active tokens.</p>
        ) : (
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[36rem] text-left">
              <thead className="text-xs uppercase tracking-wide text-zinc-500">
                <tr>
                  <th className="pb-2 font-medium">Token</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium">Last used</th>
                  <th className="pb-2 font-medium">Expires</th>
                  <th className="pb-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {visible.map((t) => (
                  <TokenRow key={t.id} t={t} projectId={project.id} mine={t.userId === me.data?.id} showOwner={project.canManage} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
