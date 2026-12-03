import { type Embedder, embedInBatches } from "./client.js";

/**
 * Inputs per request. The function accepts up to 16 (MAX_INPUTS in
 * supabase/functions/embed/handler.ts) and embeds them one after another;
 * smaller batches keep each call well inside the Edge Function time limits.
 */
const SUPABASE_BATCH = 8;

/**
 * Longest input sent, in characters; must not exceed MAX_INPUT_CHARS in the
 * function. gte-small only reads the first 512 tokens (a few thousand
 * characters), so trimming here loses nothing and keeps long entries from
 * being refused, which would leave them pending forever.
 */
export const SUPABASE_MAX_INPUT_CHARS = 8_000;

/**
 * Embeddings from the Supabase Edge Function in supabase/functions/embed
 * (Supabase's built-in gte-small, 384 dimensions). Same contract as the TEI
 * client: batches, a timeout, a size check, EmbeddingsUnavailable on any
 * failure. The function key is a Supabase secret key (sb_secret_...) sent in
 * the `apikey` header, which is where @supabase/server looks for it. It is
 * never put in an error message or log.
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
  return {
    model: opts.model,
    dim: opts.dim,
    embed: (texts, { query = false } = {}) =>
      embedInBatches(texts, {
        label: "Supabase embeddings function",
        batchSize: SUPABASE_BATCH,
        dim: opts.dim,
        queryPrefix: opts.queryPrefix,
        query,
        // A cold function downloads and loads the model first.
        timeoutMs: opts.timeoutMs ?? 30_000,
        prepare: (text) => text.slice(0, SUPABASE_MAX_INPUT_CHARS),
        request: (inputs, signal) =>
          fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: opts.functionKey },
            body: JSON.stringify({ inputs }),
            signal,
          }),
      }),
  };
}
