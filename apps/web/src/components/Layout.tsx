import { Link, Outlet } from "react-router";
import { useMe, useSignOut } from "../lib/queries";
import { Avatar, Badge, Button } from "./ui";

export function Layout() {
  const me = useMe();
  const signOut = useSignOut();
  return (
    <div className="min-h-dvh bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-3 px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <img src="/favicon.svg" alt="" className="size-6" />
            Agent Hub
          </Link>
          {me.data && (
            <div className="flex items-center gap-3">
              {me.data.role === "admin" && <Badge color="indigo">Admin</Badge>}
              <div className="hidden items-center gap-2 text-sm sm:flex">
                <Avatar name={me.data.name} url={me.data.avatarUrl} />
                <span className="text-zinc-700 dark:text-zinc-300">{me.data.name}</span>
              </div>
              <Button variant="ghost" size="sm" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
                Sign out
              </Button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
