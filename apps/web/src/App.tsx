import { useQuery } from "@tanstack/react-query";
import { fetchHealth } from "./lib/api";

function StatusDot({ ok }: { ok: boolean | undefined }) {
  const color = ok === undefined ? "bg-zinc-400" : ok ? "bg-emerald-500" : "bg-amber-500";
  return <span aria-hidden className={`inline-block size-2.5 rounded-full ${color}`} />;
}

export function App() {
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth, refetchInterval: 30_000 });

  const label = health.isPending
    ? "Checking hub…"
    : health.isError
      ? "Hub unreachable"
      : health.data.status === "ok"
        ? "Hub is healthy"
        : "Hub is degraded (database unavailable)";

  return (
    <div className="min-h-dvh bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="border-b border-zinc-200 dark:border-zinc-800">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <img src="/favicon.svg" alt="" className="size-6" />
          <span className="font-semibold">Agent Hub</span>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">Shared board and memory for your agents</h1>
        <p className="mt-2 max-w-prose text-zinc-600 dark:text-zinc-400">
          Sign-in, projects and agent tokens arrive in the next milestone.
        </p>
        <div className="mt-8 inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-900">
          <StatusDot ok={health.isError ? false : health.data ? health.data.status === "ok" : undefined} />
          <span>{label}</span>
          {health.data && <span className="text-zinc-500">· {health.data.version}</span>}
        </div>
      </main>
    </div>
  );
}
