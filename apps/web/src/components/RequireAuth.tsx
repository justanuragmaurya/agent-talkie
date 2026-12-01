import { Navigate, Outlet, useLocation } from "react-router";
import { errorMessage, isUnauthorized } from "../lib/api";
import { useMe } from "../lib/queries";
import { ErrorText, Spinner } from "./ui";

/** Renders child routes for signed-in users; sends everyone else to /signin. */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();
  if (me.isPending) return <Spinner />;
  if (me.isError) {
    if (isUnauthorized(me.error)) {
      const returnTo = location.pathname + location.search;
      return <Navigate to={`/signin?returnTo=${encodeURIComponent(returnTo)}`} replace />;
    }
    return <ErrorText error={errorMessage(me.error)} />;
  }
  return <Outlet />;
}
