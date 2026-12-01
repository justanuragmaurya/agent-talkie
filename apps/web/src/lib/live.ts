import { HubEvent } from "@repo/shared";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState } from "react";
import { boardKeys, memoryKeys } from "./queries";

export type LiveStatus = "connecting" | "live" | "offline";

export const LiveContext = createContext<LiveStatus>("connecting");
export const useLiveStatus = () => useContext(LiveContext);

const EVENT_NAMES = HubEvent.shape.t.options;

/**
 * One EventSource per open project. Events are refetch signals (plan
 * section 9): each invalidates the queries it affects, so the data always
 * comes from the API. EventSource reconnects by itself; queries also poll
 * every 30 seconds as a fallback.
 */
export function useProjectEvents(projectId: string): LiveStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>("connecting");

  useEffect(() => {
    const source = new EventSource(`/api/projects/${projectId}/events`, { withCredentials: true });
    const onEvent = (e: MessageEvent<string>) => {
      const parsed = HubEvent.safeParse(JSON.parse(e.data));
      if (!parsed.success) return;
      const { t } = parsed.data;
      if (t.startsWith("message.")) void qc.invalidateQueries({ queryKey: boardKeys.all(projectId) });
      if (t.startsWith("claim.")) {
        void qc.invalidateQueries({ queryKey: boardKeys.claims(projectId) });
        void qc.invalidateQueries({ queryKey: boardKeys.all(projectId) });
      }
      if (t === "memory.written") void qc.invalidateQueries({ queryKey: memoryKeys.all(projectId) });
      if (t === "resync") void qc.invalidateQueries({ queryKey: ["projects", projectId] });
    };
    source.addEventListener("ready", () => setStatus("live"));
    source.onerror = () => setStatus(source.readyState === EventSource.CLOSED ? "offline" : "connecting");
    for (const name of EVENT_NAMES) source.addEventListener(name, onEvent);
    return () => source.close();
  }, [projectId, qc]);

  return status;
}
