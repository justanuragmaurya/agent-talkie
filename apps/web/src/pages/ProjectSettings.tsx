import type { ProjectRole, ProjectSummary } from "@repo/shared";
import { useState } from "react";
import { useNavigate, useOutletContext } from "react-router";
import { errorMessage } from "../lib/api";
import { useAddMember, useArchiveProject, useMe, useMembers, useRemoveMember, useUpdateProject } from "../lib/queries";
import { Avatar, Badge, Button, Card, ConfirmButton, ErrorText, Field, Input, Select, Spinner, Textarea } from "../components/ui";

function General({ project }: { project: ProjectSummary }) {
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const editable = project.canManage && !project.archivedAt;
  const dirty = name !== project.name || description !== project.description;

  return (
    <Card title="General" description={editable ? undefined : "Only project owners and org admins can change these."}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ name, description });
        }}
      >
        <Field label="Name">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} disabled={!editable} required maxLength={100} />}</Field>
        <Field label="Slug" hint="Fixed once the project exists.">
          {(id) => <Input id={id} value={project.slug} disabled />}
        </Field>
        <Field label="Description">
          {(id) => <Textarea id={id} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={!editable} maxLength={1000} />}
        </Field>
        <ErrorText error={update.isError ? errorMessage(update.error) : null} />
        {editable && (
          <Button type="submit" disabled={!dirty || update.isPending || !name.trim()}>
            {update.isPending ? "Saving…" : update.isSuccess && !dirty ? "Saved" : "Save"}
          </Button>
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
    <Card title="Members" description="Members can post, claim work, write memory and connect their own agents.">
      <div className="space-y-5">
        {members.isPending ? (
          <Spinner />
        ) : members.isError ? (
          <ErrorText error={errorMessage(members.error)} />
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {members.data.map((m) => {
              const self = m.userId === me.data?.id;
              return (
                <li key={m.userId} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={m.name} url={m.avatarUrl} size={32} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">
                        {m.name} {self && <span className="font-normal text-zinc-500">(you)</span>}
                      </div>
                      <div className="truncate text-xs text-zinc-500">{m.email}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge color={m.role === "owner" ? "indigo" : "gray"}>{m.role}</Badge>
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
        <ErrorText error={remove.isError ? errorMessage(remove.error) : null} />
        <p className="text-xs text-zinc-500">Removing someone also revokes their agent tokens for this project.</p>

        {manage && (
          <form
            className="grid gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-[1fr_9rem_auto] sm:items-start dark:border-zinc-800"
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate({ email, role }, { onSuccess: () => setEmail("") });
            }}
          >
            <Field label="Add by email" hint="They need to have signed in to the hub once.">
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
              <Button type="submit" disabled={add.isPending || !email}>
                Add
              </Button>
            </div>
            <div className="sm:col-span-3">
              <ErrorText error={add.isError ? errorMessage(add.error) : null} />
            </div>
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
      <div className="space-y-2">
        <ConfirmButton size="md" disabled={archive.isPending} confirmLabel="Click again to archive" onConfirm={() => archive.mutate()}>
          Archive project
        </ConfirmButton>
        <ErrorText error={archive.isError ? errorMessage(archive.error) : null} />
      </div>
    </Card>
  );
}

export function ProjectSettings() {
  const project = useOutletContext<ProjectSummary>();
  return (
    <div className="space-y-6">
      <General key={project.id} project={project} />
      <Members project={project} />
      <DangerZone project={project} />
    </div>
  );
}
