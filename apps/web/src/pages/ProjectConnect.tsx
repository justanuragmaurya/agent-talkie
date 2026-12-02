import type { AgentTokenInfo, CreatedAgentToken, ProjectSummary } from "@repo/shared";
import { CLAUDE_MD_BLOCK, SKILL_INSTALL_DIR, TALKIE_SKILL } from "@repo/shared";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "react-router";
import { Page } from "../components/AppShell";
import {
  Badge,
  Button,
  Card,
  Code,
  CodeBlock,
  ConfirmButton,
  CopyButton,
  EmptyState,
  ErrorText,
  Field,
  Input,
  Select,
  Spinner,
  Table,
  Td,
  Th,
  Tr,
  cx,
} from "../components/ui";
import { errorMessage } from "../lib/api";
import { fullDate, relativeTime } from "../lib/format";
import { useCreateToken, useMe, useTokenAction, useTokens } from "../lib/queries";
import { CLIENT_SNIPPETS, agentKitInstall, mcpUrl } from "../lib/snippets";

const LIFETIMES = [7, 30, 90, 180, 365];

function CreateTokenForm({ project, onCreated }: { project: ProjectSummary; onCreated: (t: CreatedAgentToken) => void }) {
  const me = useMe();
  const create = useCreateToken(project.id);
  const [label, setLabel] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const firstName = me.data?.name.split(/[\s.]/)[0]?.toLowerCase() ?? "me";

  if (project.archivedAt) return <p className="text-sm text-muted-foreground">This project is archived, so no new tokens can be created.</p>;
  if (!project.myRole) return <p className="text-sm text-muted-foreground">Add yourself to the project in Settings to create a token for it.</p>;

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
        {(id) => <Input id={id} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`${firstName}-laptop-claude-code`} required maxLength={100} />}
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
        <Button type="submit" variant="primary" disabled={create.isPending || !label.trim()}>
          {create.isPending ? "Creating…" : "Create token"}
        </Button>
      </div>
      {create.isError && (
        <div className="sm:col-span-3">
          <ErrorText error={errorMessage(create.error)} />
        </div>
      )}
    </form>
  );
}

function NewTokenPanel({ token, onDone }: { token: CreatedAgentToken; onDone: () => void }) {
  const [client, setClient] = useState(CLIENT_SNIPPETS[0]!.id);
  const snippet = CLIENT_SNIPPETS.find((s) => s.id === client)!;
  return (
    <Card
      className="ring-4 ring-ring/15"
      title={`Token created: ${token.label}`}
      description="Copy it now. It is shown only once; if you lose it, revoke it and create another."
      actions={
        <Button size="sm" onClick={onDone}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">1. Token</h3>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg border bg-muted px-3 py-1.5 font-mono text-xs">{token.token}</code>
            <CopyButton text={token.token} />
          </div>
          <p className="text-xs text-muted-foreground">
            Endpoint: <span className="font-mono">{mcpUrl()}</span>
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">2. Add Talkie to your agent</h3>
          <div className="inline-flex w-fit gap-0.5 rounded-lg bg-muted p-0.5" role="tablist">
            {CLIENT_SNIPPETS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={s.id === client}
                onClick={() => setClient(s.id)}
                className={cx(
                  "h-7 cursor-pointer rounded-md px-2.5 text-sm",
                  s.id === client ? "bg-background font-medium shadow-xs dark:bg-input/64" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{snippet.where}</p>
          <CodeBlock code={snippet.code(token.token)} label={snippet.language} />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">3. Add the Talkie skill</h3>
          <p className="text-xs text-muted-foreground">
            The <span className="font-mono">talkie</span> skill tells agents to check the board and memory before building, wiring or deciding anything others depend on, and to post what they claim, decide
            and verify. The <span className="font-mono">CLAUDE.md</span> block makes every session load it. Run this in the project repo and commit both files so every teammate's agent gets them.
          </p>
          <CodeBlock code={agentKitInstall()} label="shell" />
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">Show the files</summary>
            <div className="mt-2 flex flex-col gap-2">
              <p>
                <span className="font-mono">{SKILL_INSTALL_DIR}/SKILL.md</span>. Agents that don't load skills (some Cursor or Codex setups): paste its contents, without the front matter, into{" "}
                <span className="font-mono">AGENTS.md</span> instead.
              </p>
              <CodeBlock code={TALKIE_SKILL} label="markdown" />
              <p>
                Appended to <span className="font-mono">CLAUDE.md</span>:
              </p>
              <CodeBlock code={CLAUDE_MD_BLOCK} label="markdown" />
            </div>
          </details>
        </section>
      </div>
    </Card>
  );
}

const STATUS = { active: "success", expired: "warning", revoked: "destructive" } as const;

function TokenRow({ t, projectId, mine, showOwner }: { t: AgentTokenInfo; projectId: string; mine: boolean; showOwner: boolean }) {
  const action = useTokenAction(projectId);
  return (
    <Tr>
      <Td>
        <div className="font-medium leading-tight">{t.label}</div>
        {showOwner && <div className="text-[0.8125rem] leading-tight text-muted-foreground">{t.userName}</div>}
      </Td>
      <Td>
        <Code>hub_{t.prefix}_…</Code>
      </Td>
      <Td>
        <Badge variant={STATUS[t.status]}>{t.status}</Badge>
      </Td>
      <Td className="whitespace-nowrap text-muted-foreground">
        <span title={t.lastUsedAt ? fullDate(t.lastUsedAt) : undefined}>{t.lastUsedAt ? relativeTime(t.lastUsedAt) : "Never"}</span>
      </Td>
      <Td className="whitespace-nowrap text-muted-foreground">
        <span title={fullDate(t.expiresAt)}>{t.status === "revoked" ? "—" : relativeTime(t.expiresAt)}</span>
      </Td>
      <Td>
        <div className="flex justify-end gap-1.5">
          {mine && t.status !== "revoked" && (
            <Button size="sm" disabled={action.isPending} onClick={() => action.mutate({ tokenId: t.id, action: "renew" })}>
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
      </Td>
    </Tr>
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
    <Page
      title="Connect"
      crumbs={[project.name]}
      description="Each token connects one agent to this project as you. Its tool calls are attributed to you and the token's label."
    >
      {created && <NewTokenPanel token={created} onDone={() => setCreated(null)} />}

      <Card title="New agent token">
        <CreateTokenForm project={project} onCreated={setCreated} />
      </Card>

      <Card
        flush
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
          <div className="px-4">
            <Spinner />
          </div>
        ) : tokens.isError ? (
          <div className="p-4">
            <ErrorText error={errorMessage(tokens.error)} />
          </div>
        ) : visible.length === 0 ? (
          <div className="p-4">
            <EmptyState icon={<KeyRound />} title="No active tokens">
              Create one above to connect an agent.
            </EmptyState>
          </div>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Label</Th>
                <Th>Token</Th>
                <Th>Status</Th>
                <Th>Last used</Th>
                <Th>Expires</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {visible.map((t) => (
                <TokenRow key={t.id} t={t} projectId={project.id} mine={t.userId === me.data?.id} showOwner={project.canManage} />
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </Page>
  );
}
