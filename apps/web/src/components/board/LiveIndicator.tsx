import { useLiveStatus } from "../../lib/live";
import { cx } from "../ui";

const LABEL = { live: "Live", connecting: "Connecting…", offline: "Offline, refreshing every 30s" } as const;

export function LiveIndicator() {
  const status = useLiveStatus();
  return (
    <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex" role="status" title={LABEL[status]}>
      <span className="relative flex size-2">
        {status === "live" && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500/60" />}
        <span className={cx("relative inline-flex size-2 rounded-full", status === "live" ? "bg-emerald-500" : status === "connecting" ? "bg-amber-500" : "bg-muted-foreground")} />
      </span>
      {LABEL[status]}
    </span>
  );
}
