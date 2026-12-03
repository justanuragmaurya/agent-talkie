/**
 * Embeddings for memory search (plan 10.1). The hub embeds both entries and
 * queries itself, so one model is used consistently. Two providers:
 *   - tei: the local Text Embeddings Inference sidecar serving
 *     BAAI/bge-small-en-v1.5 (this file);
 *   - supabase: a Supabase Edge Function running gte-small
 *     (embeddings/supabase.ts, supabase/functions/embed).
 */
export interface Embedder {
  readonly model: string;
  readonly dim: number;
  /** Embed documents (memory entries) or, with `query`, search queries. */
  embed(texts: string[], opts?: { query?: boolean }): Promise<number[][]>;
}

export class EmbeddingsUnavailable extends Error {
  constructor(
    message: string,
    /** The service's HTTP status, when it answered with an error. */
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * The shared request loop: split into batches, prefix queries, POST each
 * batch, and check that every answer is one vector per input of the expected
 * size. Any failure is an EmbeddingsUnavailable, so callers can fall back to
 * keyword search and the indexer leaves entries pending.
 */
export async function embedInBatches(
  texts: string[],
  opts: {
    /** Names the service in error messages. */
    label: string;
    batchSize: number;
    dim: number;
    queryPrefix: string;
    query: boolean;
    timeoutMs: number;
    /** Applied to each text before sending (after the prefix). */
    prepare?: (text: string) => string;
    request: (inputs: string[], signal: AbortSignal) => Promise<Response>;
  },
): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += opts.batchSize) {
    const inputs = texts.slice(i, i + opts.batchSize).map((t) => {
      const text = opts.query ? opts.queryPrefix + t : t;
      return opts.prepare ? opts.prepare(text) : text;
    });
    let res: Response;
    try {
      res = await opts.request(inputs, AbortSignal.timeout(opts.timeoutMs));
    } catch (err) {
      throw new EmbeddingsUnavailable(`${opts.label} unreachable: ${(err as Error).message}`);
    }
    if (!res.ok) throw new EmbeddingsUnavailable(`${opts.label} answered ${res.status}: ${(await res.text().catch(() => "")).slice(0, 500)}`, res.status);
    let vectors: unknown;
    try {
      vectors = await res.json();
    } catch (err) {
      throw new EmbeddingsUnavailable(`${opts.label} sent a body that is not JSON: ${(err as Error).message}`);
    }
    if (!Array.isArray(vectors) || vectors.length !== inputs.length) {
      throw new EmbeddingsUnavailable(`${opts.label} returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${inputs.length} inputs.`);
    }
    for (const v of vectors as unknown[]) {
      if (!Array.isArray(v) || !v.every((x) => typeof x === "number" && Number.isFinite(x))) {
        throw new EmbeddingsUnavailable(`${opts.label} returned something other than arrays of numbers.`);
      }
      if (v.length !== opts.dim) throw new EmbeddingsUnavailable(`Expected ${opts.dim}-dimensional vectors, got ${v.length}. Check EMBEDDINGS_DIM.`);
    }
    out.push(...(vectors as number[][]));
  }
  return out;
}

const TEI_MAX_BATCH = 32; // TEI's default max_client_batch_size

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
    embed: (texts, { query = false } = {}) =>
      embedInBatches(texts, {
        label: "Embeddings sidecar",
        batchSize: TEI_MAX_BATCH,
        dim: opts.dim,
        queryPrefix: opts.queryPrefix,
        query,
        timeoutMs: opts.timeoutMs ?? 15_000,
        request: (inputs, signal) =>
          fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // truncate: long entries are cut at the model's input limit (512 tokens).
            body: JSON.stringify({ inputs, normalize: true, truncate: true }),
            signal,
          }),
      }),
  };
}

/** The text embedded for an entry (plan 10.1). */
export function entryText(e: { title: string; body: string }): string {
  return `${e.title}\n${e.body}`;
}
