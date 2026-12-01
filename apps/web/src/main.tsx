import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { AppShell } from "./components/AppShell";
import { RequireAuth } from "./components/RequireAuth";
import { isUnauthorized } from "./lib/api";
import { NotFound } from "./pages/NotFound";
import { ProjectBoard } from "./pages/ProjectBoard";
import { ProjectConnect } from "./pages/ProjectConnect";
import { ProjectMemory } from "./pages/ProjectMemory";
import { ProjectMemoryMap } from "./pages/ProjectMemoryMap";
import { ProjectLayout } from "./pages/ProjectLayout";
import { ProjectSettings } from "./pages/ProjectSettings";
import { ProjectWork } from "./pages/ProjectWork";
import { Projects } from "./pages/Projects";
import { SignIn } from "./pages/SignIn";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Never retry a 401; RequireAuth sends the user to sign in.
      retry: (count, err) => !isUnauthorized(err) && count < 1,
    },
  },
});

const router = createBrowserRouter([
  { path: "/signin", element: <SignIn /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <Projects /> },
          {
            path: "projects/:projectId",
            element: <ProjectLayout />,
            children: [
              { index: true, element: <Navigate to="board" replace /> },
              { path: "board", element: <ProjectBoard /> },
              { path: "work", element: <ProjectWork /> },
              { path: "memory", element: <ProjectMemory /> },
              { path: "memory/map", element: <ProjectMemoryMap /> },
              { path: "connect", element: <ProjectConnect /> },
              { path: "settings", element: <ProjectSettings /> },
            ],
          },
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
