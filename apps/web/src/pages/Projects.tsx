import { Slug } from "@repo/shared";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { errorMessage } from "../lib/api";
import { relativeTime } from "../lib/format";
import { useCreateProject, useProjects } from "../lib/queries";
import { Badge, Button, Card, ErrorText, Field, Input, Spinner, Textarea } from "../components/ui";

function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}

function CreateProject({ onCancel }: { onCancel: () => void }) {
  const create = useCreateProject();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const effectiveSlug = slugEdited ? slug : slugify(name);
  const slugError = effectiveSlug && !Slug.safeParse(effectiveSlug).success ? "Use lowercase letters, digits and single hyphens (2–48 characters)." : null;

  return (
    <Card title="New project" description="You become its owner. Add teammates from Settings.">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { name, slug: effectiveSlug || undefined, description: description || undefined },
            { onSuccess: (p) => navigate(`/projects/${p.id}/connect`) },
          );
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="AWS RL env" required maxLength={100} autoFocus />}
          </Field>
          <Field label="Slug" hint={slugError ?? "Used in URLs and agent output."}>
            {(id) => (
              <Input
                id={id}
                value={effectiveSlug}
                onChange={(e) => {
                  setSlugEdited(true);
                  setSlug(e.target.value);
                }}
                placeholder="aws-rl-env"
              />
            )}
          </Field>
        </div>
        <Field label="Description" hint="Optional. Shown at the top of every agent's brief.">
          {(id) => <Textarea id={id} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} />}
        </Field>
        <ErrorText error={create.isError ? errorMessage(create.error) : null} />
        <div className="flex gap-2">
          <Button type="submit" disabled={create.isPending || !name.trim() || !!slugError}>
            {create.isPending ? "Creating…" : "Create project"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function Projects() {
  const projects = useProjects();
  const [creating, setCreating] = useState(false);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">Each project has its own board, memory and agent tokens.</p>
        </div>
        {!creating && <Button onClick={() => setCreating(true)}>New project</Button>}
      </div>

      {creating && <CreateProject onCancel={() => setCreating(false)} />}

      {projects.isPending ? (
        <Spinner />
      ) : projects.isError ? (
        <ErrorText error={errorMessage(projects.error)} />
      ) : projects.data.length === 0 ? (
        !creating && (
          <div className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center dark:border-zinc-700">
            <p className="font-medium">No projects yet</p>
            <p className="mt-1 text-sm text-zinc-500">Create one, or ask a teammate to add you to theirs.</p>
          </div>
        )
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {projects.data.map((p) => (
            <li key={p.id}>
              <Link to={`/projects/${p.id}`} className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.name}</span>
                    <span className="text-sm text-zinc-500">{p.slug}</span>
                    {p.archivedAt && <Badge color="amber">Archived</Badge>}
                    {p.myRole === "owner" && <Badge color="indigo">Owner</Badge>}
                    {p.myRole === null && <Badge>Not a member</Badge>}
                  </div>
                  {p.description && <p className="mt-0.5 truncate text-sm text-zinc-500 dark:text-zinc-400">{p.description}</p>}
                </div>
                <div className="shrink-0 text-right text-xs text-zinc-500">
                  <div>
                    {p.memberCount} member{p.memberCount === 1 ? "" : "s"}
                  </div>
                  <div>created {relativeTime(p.createdAt)}</div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
