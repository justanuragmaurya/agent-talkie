import { Navigate, Outlet, useLocation } from "react-router";
import { ApiError, errorMessage, isUnauthorized } from "../lib/api";
import { useMe } from "../lib/queries";
import { Button, Spinner } from "./ui";

/** 502/503/504 from the proxy, or no response at all: the hub process is down. */
function hubUnreachable(err: unknown): boolean {
  return !(err instanceof ApiError) || [502, 503, 504].includes(err.status);
}

/** Renders child routes for signed-in users; sends everyone else to /signin. */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) {
    return (
      <div className="flex min-h-dvh justify-center bg-zinc-50 dark:bg-zinc-950">
        <Spinner />
      </div>
    );
  }
  if (me.isError) {
    if (isUnauthorized(me.error)) {
      const returnTo = location.pathname + location.search;
      return <Navigate to={`/signin?returnTo=${encodeURIComponent(returnTo)}`} replace />;
    }
    const down = hubUnreachable(me.error);
    return (
      <div className="flex min-h-dvh items-center justify-center bg-zinc-50 px-4 dark:bg-zinc-950">
        <div role="alert" className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            {down ? "Can't reach the hub" : "Something went wrong"}
          </h1>
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            {down
              ? "The hub server is not responding. If you are running it locally, check the terminal running pnpm dev for errors."
              : errorMessage(me.error)}
          </p>
          <Button className="mt-6" variant="secondary" onClick={() => void me.refetch()} disabled={me.isFetching}>
            {me.isFetching ? "Retrying…" : "Try again"}
          </Button>
        </div>
      </div>
    );
  }
  return <Outlet />;
}
