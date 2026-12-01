import { Outlet, useParams } from "react-router";
import { Page } from "../components/AppShell";
import { ErrorText, Spinner } from "../components/ui";
import { errorMessage } from "../lib/api";
import { LiveContext, useProjectEvents } from "../lib/live";
import { useProject } from "../lib/queries";

/** Loads the project and hands it to the child page through the outlet context. */
export function ProjectLayout() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId);
  // One live stream per open project, shared by all its pages.
  const live = useProjectEvents(projectId);
  if (project.isPending) return <Spinner />;
  if (project.isError) {
    return (
      <Page title="Project">
        <ErrorText error={errorMessage(project.error)} />
      </Page>
    );
  }
  return (
    <LiveContext.Provider value={live}>
      <Outlet context={project.data} />
    </LiveContext.Provider>
  );
}
