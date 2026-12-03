import { type Embedder, EmbeddingsUnavailable, embedInBatches } from "./client.js";

/** Most inputs per request (the function accepts up to 16, MAX_INPUTS in handler.ts). */
const SUPABASE_MAX_BATCH = 8;

/**
 * Longest input sent, in characters; must not exceed MAX_INPUT_CHARS in the
 * function. gte-small only reads the first 512 tokens (a few thousand
 * characters), so trimming here loses nothing and keeps long entries from
 * being refused, which would leave them pending forever.
 */
export const SUPABASE_MAX_INPUT_CHARS = 8_000;

/**
 * How much text one request may carry. The function embeds its inputs one
 * after another inside one invocation, and Supabase stops an invocation that
 * uses too much compute (HTTP 546, WORKER_RESOURCE_LIMIT). Measured on the
 * free plan: a full-length input (512 tokens) takes about 0.65 s, two take
 * 1.3 s and always passed, three to four sometimes hit the limit at about 2 s;
 * eight short inputs take about 1 s. So an input costs a fixed overhead plus
 * its length up to what the model reads, and a request carries roughly two
 * full-length inputs' worth.
 */
const MODEL_READS_CHARS = 2_500; // about 512 tokens of English
const INPUT_OVERHEAD_CHARS = 250;
export const SUPABASE_REQUEST_BUDGET = 2 * (MODEL_READS_CHARS + INPUT_OVERHEAD_CHARS);

function cost(text: string): number {
  return Math.min(text.length, MODEL_READS_CHARS) + INPUT_OVERHEAD_CHARS;
}

/** Consecutive groups of at most SUPABASE_MAX_BATCH texts within the request budget (always at least one text). */
export function planBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let used = 0;
  for (const t of texts) {
    const c = cost(t);
    if (current.length && (current.length >= SUPABASE_MAX_BATCH || used + c > SUPABASE_REQUEST_BUDGET)) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(t);
    used += c;
  }
  if (current.length) batches.push(current);
  return batches;
}

/**
 * Supabase stopped the invocation for using too much compute or memory (546),
 * or answered 503, which we saw for oversized batches too. Splitting costs at
 * most 2n - 1 requests before the error is passed on.
 */
const OVERLOADED = new Set([503, 546]);

/**
 * Embeddings from the Supabase Edge Function in supabase/functions/embed
 * (Supabase's built-in gte-small, 384 dimensions). Same contract as the TEI
 * client: batches, a timeout, a size check, EmbeddingsUnavailable on any
 * failure. Batches are sized by the compute budget above; if Supabase still
 * stops one as overloaded, it is split in half and retried, down to single
 * texts, so a heavy batch can't keep entries pending forever.
 *
 * The function key is a Supabase secret key (sb_secret_...) sent in the
 * `apikey` header, which is where @supabase/server looks for it. It is never
 * put in an error message or log.
 */
export function createSupabaseEmbedder(opts: {
  /** The function's URL, e.g. https://<ref>.supabase.co/functions/v1/embed */
  url: string;
  /** A Supabase secret key (sb_secret_...). */
  functionKey: string;
  model: string;
  dim: number;
  /** gte-small needs none, so this is usually the empty string. */
  queryPrefix: string;
  timeoutMs?: number;
}): Embedder {
  const endpoint = new URL(opts.url).toString();

  const send = (inputs: string[]): Promise<number[][]> =>
    embedInBatches(inputs, {
      label: "Supabase embeddings function",
      batchSize: inputs.length,
      dim: opts.dim,
      queryPrefix: "",
      query: false,
      // A cold function downloads and loads the model first.
      timeoutMs: opts.timeoutMs ?? 30_000,
      request: (body, signal) =>
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", apikey: opts.functionKey },
          body: JSON.stringify({ inputs: body }),
          signal,
        }),
    });

  const sendSplitting = async (inputs: string[]): Promise<number[][]> => {
    try {
      return await send(inputs);
    } catch (err) {
      if (!(err instanceof EmbeddingsUnavailable) || !OVERLOADED.has(err.status ?? 0) || inputs.length === 1) throw err;
      const half = Math.ceil(inputs.length / 2);
      return [...(await sendSplitting(inputs.slice(0, half))), ...(await sendSplitting(inputs.slice(half)))];
    }
  };

  return {
    model: opts.model,
    dim: opts.dim,
    async embed(texts, { query = false } = {}) {
      const prepared = texts.map((t) => (query ? opts.queryPrefix + t : t).slice(0, SUPABASE_MAX_INPUT_CHARS));
      const out: number[][] = [];
      for (const batch of planBatches(prepared)) out.push(...(await sendSplitting(batch)));
      return out;
    },
  };
}
