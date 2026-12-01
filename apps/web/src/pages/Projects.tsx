import { Slug } from "@repo/shared";
import { FolderKanban, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Page } from "../components/AppShell";
import { Badge, Button, Card, EmptyState, ErrorText, Field, Input, Spinner, Table, Td, Th, Tr, Textarea } from "../components/ui";
import { errorMessage } from "../lib/api";
import { fullDate, relativeTime } from "../lib/format";
import { useCreateProject, useProjects } from "../lib/queries";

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
  const slugError =
    effectiveSlug && !Slug.safeParse(effectiveSlug).success ? "Use lowercase letters, digits and single hyphens (2–48 characters)." : null;

  return (
    <Card title="New project" description="You become its owner. Add teammates from Settings.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { name, slug: effectiveSlug || undefined, description: description || undefined },
            { onSuccess: (p) => navigate(`/projects/${p.id}/connect`) }, // connect an agent first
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
                className="font-mono"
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
          <Button type="submit" variant="primary" disabled={create.isPending || !name.trim() || !!slugError}>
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
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (projects.data ?? []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.slug.includes(q));
  }, [projects.data, query]);

  return (
    <Page
      title="Projects"
      description="Each project has its own board, memory and agent tokens."
      actions={
        !creating && (
          <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
            <Plus />
            New project
          </Button>
        )
      }
    >
      {creating && <CreateProject onCancel={() => setCreating(false)} />}

      {projects.isPending ? (
        <Spinner />
      ) : projects.isError ? (
        <ErrorText error={errorMessage(projects.error)} />
      ) : projects.data.length === 0 ? (
        !creating && (
          <EmptyState icon={<FolderKanban />} title="No projects yet">
            Create one, or ask a teammate to add you to theirs.
          </EmptyState>
        )
      ) : (
        <>
          <div className="relative w-full max-w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search by name or slug…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search projects" />
          </div>
          <div className="overflow-hidden rounded-xl border">
            <Table>
              <thead>
                <tr>
                  <Th>Project</Th>
                  <Th>Your role</Th>
                  <Th>Members</Th>
                  <Th>Status</Th>
                  <Th>Created</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <Tr key={p.id}>
                    <Td>
                      <Link to={`/projects/${p.id}`} className="block font-medium leading-tight hover:underline">
                        {p.name}
                      </Link>
                      <span className="text-[0.8125rem] leading-tight text-muted-foreground">{p.slug}</span>
                    </Td>
                    <Td>
                      {p.myRole ? (
                        <Badge variant={p.myRole === "owner" ? "info" : "secondary"}>{p.myRole}</Badge>
                      ) : (
                        <span className="text-muted-foreground">Admin view</span>
                      )}
                    </Td>
                    <Td className="text-muted-foreground">{p.memberCount}</Td>
                    <Td>{p.archivedAt ? <Badge variant="warning">Archived</Badge> : <Badge variant="success">Active</Badge>}</Td>
                    <Td className="whitespace-nowrap text-muted-foreground">
                      <span title={fullDate(p.createdAt)}>{relativeTime(p.createdAt)}</span>
                    </Td>
                  </Tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      No projects match “{query}”.
                    </td>
                  </tr>
                )}
              </tbody>
            </Table>
          </div>
        </>
      )}
    </Page>
  );
}
