import { Link, NavLink, Outlet, useParams } from "react-router";
import { errorMessage } from "../lib/api";
import { useProject } from "../lib/queries";
import { Badge, ErrorText, Spinner, cx } from "../components/ui";

const TABS = [
  { to: "connect", label: "Connect" },
  { to: "settings", label: "Settings" },
];

export function ProjectLayout() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId);

  if (project.isPending) return <Spinner />;
  if (project.isError) {
    return (
      <div className="space-y-3">
        <ErrorText error={errorMessage(project.error)} />
        <Link to="/" className="text-sm text-indigo-600 hover:underline">
          Back to projects
        </Link>
      </div>
    );
  }
  const p = project.data;
  return (
    <div className="space-y-6">
      <div>
        <Link to="/" className="text-sm text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
          ← Projects
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{p.name}</h1>
          {p.archivedAt && <Badge color="amber">Archived</Badge>}
        </div>
        {p.description && <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{p.description}</p>}
      </div>
      <nav className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            className={({ isActive }) =>
              cx(
                "-mb-px border-b-2 px-3 py-2 text-sm font-medium",
                isActive
                  ? "border-indigo-600 text-indigo-700 dark:text-indigo-300"
                  : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200",
              )
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={p} />
    </div>
  );
}
