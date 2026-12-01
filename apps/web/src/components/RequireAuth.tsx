import { Navigate, Outlet, useLocation } from "react-router";
import { ApiError, errorMessage, isUnauthorized } from "../lib/api";
import { useMe } from "../lib/queries";
import { LogoMark } from "./Logo";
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
      <div className="flex min-h-dvh justify-center bg-background">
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
      <div className="flex min-h-dvh items-center justify-center bg-background px-4">
        <div role="alert" className="flex w-full max-w-sm flex-col items-center rounded-xl border bg-card p-8 text-center">
          <LogoMark size={36} />
          <h1 className="mt-4 text-lg font-semibold">{down ? "Can't reach Talkie" : "Something went wrong"}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {down
              ? "The server is not responding. If you are running it locally, check the terminal running pnpm dev for errors."
              : errorMessage(me.error)}
          </p>
          <Button className="mt-6" onClick={() => void me.refetch()} disabled={me.isFetching}>
            {me.isFetching ? "Retrying…" : "Try again"}
          </Button>
        </div>
      </div>
    );
  }
  return <Outlet />;
}
