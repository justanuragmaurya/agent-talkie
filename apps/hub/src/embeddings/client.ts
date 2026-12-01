/**
 * Embeddings come from the local sidecar (plan 10.1): Hugging Face Text
 * Embeddings Inference serving BAAI/bge-small-en-v1.5. The hub embeds both
 * entries and queries itself, so one model is used consistently.
 */
export interface Embedder {
  readonly model: string;
  readonly dim: number;
  /** Embed documents (memory entries) or, with `query`, search queries. */
  embed(texts: string[], opts?: { query?: boolean }): Promise<number[][]>;
}

export class EmbeddingsUnavailable extends Error {}

const MAX_BATCH = 32; // TEI's default max_client_batch_size

export function createTeiEmbedder(opts: {
  url: string;
  model: string;
  dim: number;
  /** Retrieval prefix the model card recommends for queries. */
  queryPrefix: string;
  timeoutMs?: number;
}): Embedder {
  const endpoint = new URL("/embed", opts.url).toString();
  return {
    model: opts.model,
    dim: opts.dim,
    async embed(texts, { query = false } = {}) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += MAX_BATCH) {
        const inputs = texts.slice(i, i + MAX_BATCH).map((t) => (query ? opts.queryPrefix + t : t));
        let res: Response;
        try {
          res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // truncate: long entries are cut at the model's input limit (512 tokens).
            body: JSON.stringify({ inputs, normalize: true, truncate: true }),
            signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
          });
        } catch (err) {
          throw new EmbeddingsUnavailable(`Embeddings sidecar unreachable: ${(err as Error).message}`);
        }
        if (!res.ok) throw new EmbeddingsUnavailable(`Embeddings sidecar answered ${res.status}: ${await res.text().catch(() => "")}`);
        const vectors = (await res.json()) as number[][];
        for (const v of vectors) {
          if (v.length !== opts.dim) throw new EmbeddingsUnavailable(`Expected ${opts.dim}-dimensional vectors, got ${v.length}. Check EMBEDDINGS_DIM.`);
        }
        out.push(...vectors);
      }
      return out;
    },
  };
}

/** The text embedded for an entry (plan 10.1). */
export function entryText(e: { title: string; body: string }): string {
  return `${e.title}\n${e.body}`;
}
