import type { ProjectRole, ProjectSummary } from "@repo/shared";
import { useState } from "react";
import { useNavigate, useOutletContext } from "react-router";
import { Page } from "../components/AppShell";
import { Avatar, Badge, Button, Card, ConfirmButton, ErrorText, Field, Input, Select, Spinner, Textarea } from "../components/ui";
import { errorMessage } from "../lib/api";
import { useAddMember, useArchiveProject, useMe, useMembers, useRemoveMember, useUpdateProject } from "../lib/queries";

function General({ project }: { project: ProjectSummary }) {
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const editable = project.canManage && !project.archivedAt;
  const dirty = name !== project.name || description !== project.description;

  return (
    <Card title="General" description={editable ? undefined : "Only project owners and org admins can change these."}>
      <form
        className="flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ name, description });
        }}
      >
        <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} disabled={!editable} required maxLength={100} />}</Field>
        <Field label="Slug" hint="Fixed once the project exists.">
          {(id) => <Input id={id} className="font-mono" value={project.slug} disabled />}
        </Field>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={!editable} maxLength={1000} />}
        </Field>
        <ErrorText error={update.isError ? errorMessage(update.error) : null} />
        {editable && (
          <div>
            <Button type="submit" variant="primary" disabled={!dirty || update.isPending || !name.trim()}>
              {update.isPending ? "Saving…" : update.isSuccess && !dirty ? "Saved" : "Save changes"}
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function Members({ project }: { project: ProjectSummary }) {
  const me = useMe();
  const members = useMembers(project.id);
  const add = useAddMember(project.id);
  const remove = useRemoveMember(project.id);
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ProjectRole>("member");
  const manage = project.canManage && !project.archivedAt;

  return (
    <Card flush title="Members" description="Members can post, claim work, write memory and connect their own agents. Removing someone also revokes their agent tokens for this project.">
      {members.isPending ? (
        <div className="px-4">
          <Spinner />
        </div>
      ) : members.isError ? (
        <div className="p-4">
          <ErrorText error={errorMessage(members.error)} />
        </div>
      ) : (
        <ul>
          {members.data.map((m) => {
            const self = m.userId === me.data?.id;
            return (
              <li key={m.userId} className="flex items-center justify-between gap-3 border-b px-4 py-2.5 hover:bg-accent/50">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={m.name} url={m.avatarUrl} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium leading-tight">
                      {m.name} {self && <span className="font-normal text-muted-foreground">(you)</span>}
                    </div>
                    <div className="truncate text-[0.8125rem] leading-tight text-muted-foreground">{m.email}</div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge variant={m.role === "owner" ? "info" : "secondary"}>{m.role}</Badge>
                  {manage && !self && (
                    <Button variant="ghost" size="sm" disabled={add.isPending} onClick={() => add.mutate({ email: m.email, role: m.role === "owner" ? "member" : "owner" })}>
                      {m.role === "owner" ? "Make member" : "Make owner"}
                    </Button>
                  )}
                  {(manage || self) && (
                    <ConfirmButton
                      disabled={remove.isPending}
                      confirmLabel={self ? "Confirm leave" : "Confirm remove"}
                      onConfirm={() => remove.mutate(m.userId, { onSuccess: () => self && navigate("/") })}
                    >
                      {self ? "Leave" : "Remove"}
                    </ConfirmButton>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-col gap-3 p-4">
        <ErrorText error={remove.isError ? errorMessage(remove.error) : null} />
        {manage && (
          <form
            className="grid gap-3 sm:grid-cols-[1fr_9rem_auto] sm:items-start"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate({ email, role }, { onSuccess: () => setEmail("") });
            }}
          >
            <Field label="Add by email" hint="They need to have signed in to Talkie once.">
              {(id) => <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" required />}
            </Field>
            <Field label="Role">
              {(id) => (
                <Select id={id} value={role} onChange={(e) => setRole(e.target.value as ProjectRole)}>
                  <option value="member">Member</option>
                  <option value="owner">Owner</option>
                </Select>
              )}
            </Field>
            <div className="sm:pt-[1.625rem]">
              <Button type="submit" variant="primary" disabled={add.isPending || !email}>
                Add member
              </Button>
            </div>
            {add.isError && (
              <div className="sm:col-span-3">
                <ErrorText error={errorMessage(add.error)} />
              </div>
            )}
          </form>
        )}
      </div>
    </Card>
  );
}

function DangerZone({ project }: { project: ProjectSummary }) {
  const archive = useArchiveProject(project.id);
  if (!project.canManage || project.archivedAt) return null;
  return (
    <Card title="Archive project" description="Archived projects become read-only: no new tokens, members or edits. Existing data stays.">
      <div className="flex flex-col gap-2">
        <div>
          <ConfirmButton size="md" disabled={archive.isPending} confirmLabel="Click again to archive" onConfirm={() => archive.mutate()}>
            Archive project
          </ConfirmButton>
        </div>
        <ErrorText error={archive.isError ? errorMessage(archive.error) : null} />
      </div>
    </Card>
  );
}

export function ProjectSettings() {
  const project = useOutletContext<ProjectSummary>();
  return (
    <Page title="Settings" crumbs={[project.name]} description={project.archivedAt ? "This project is archived and read-only." : undefined}>
      <General key={project.id} project={project} />
      <Members project={project} />
      <DangerZone project={project} />
    </Page>
  );
}
