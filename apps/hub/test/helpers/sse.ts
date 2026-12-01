/** Minimal SSE reader over fetch, for tests: collects events as they arrive. */
export interface SseStream {
  events: { event: string; data: string; at: number }[];
  /** Resolves with the first event matching `pred`, or rejects after `ms`. */
  waitFor(pred: (e: { event: string; data: string; at: number }) => boolean, ms?: number): Promise<{ event: string; data: string; at: number }>;
  close(): void;
  status: number;
}

export async function openSse(url: string, headers: Record<string, string>): Promise<SseStream> {
  const controller = new AbortController();
  const res = await fetch(url, { headers: { Accept: "text/event-stream", ...headers }, signal: controller.signal });
  const events: SseStream["events"] = [];
  const waiters: { pred: (e: { event: string; data: string; at: number }) => boolean; resolve: (e: SseStream["events"][number]) => void }[] = [];

  if (res.ok && res.body) {
    void (async () => {
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let idx;
          while ((idx = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let event = "message";
            const data: string[] = [];
            for (const line of block.split("\n")) {
              if (line.startsWith("event: ")) event = line.slice(7);
              else if (line.startsWith("data: ")) data.push(line.slice(6));
            }
            if (!data.length) continue;
            const e = { event, data: data.join("\n"), at: Date.now() };
            events.push(e);
            for (const w of [...waiters]) {
              if (w.pred(e)) {
                waiters.splice(waiters.indexOf(w), 1);
                w.resolve(e);
              }
            }
          }
        }
      } catch {
        // aborted
      }
    })();
  }

  return {
    events,
    status: res.status,
    waitFor(pred, ms = 2000) {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error(`no matching event within ${ms}ms; got ${events.map((e) => e.event).join(", ") || "none"}`));
          }
        }, ms);
      });
    },
    close: () => controller.abort(),
  };
}
