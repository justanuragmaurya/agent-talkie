import type { Request, Response } from "express";
import type { EventHub } from "../events/listener.js";

const HEARTBEAT_MS = 25_000;

/**
 * Stream a project's events to the browser (plan section 9). The caller has
 * already checked access. A heartbeat comment every 25 seconds keeps proxies
 * from closing the idle connection.
 */
export function streamProjectEvents(events: EventHub, projectId: string, req: Request, res: Response): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    // Ask any buffering proxy (nginx-style) to pass events through immediately.
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\nevent: ready\ndata: {}\n\n");

  const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
  const unsubscribe = events.subscribe(projectId, {
    onEvent: (e) => res.write(`event: ${e.t}\ndata: ${JSON.stringify(e)}\n\n`),
    onClose: () => res.end(),
  });
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}
