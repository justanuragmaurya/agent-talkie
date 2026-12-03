import type { Config } from "../config.js";
import { type Embedder, createTeiEmbedder } from "./client.js";
import { createSupabaseEmbedder } from "./supabase.js";

type EmbedderConfig = Pick<
  Config,
  "embeddingsProvider" | "EMBEDDINGS_URL" | "SUPABASE_EMBEDDINGS_URL" | "SUPABASE_FUNCTION_KEY" | "EMBEDDINGS_MODEL" | "EMBEDDINGS_DIM" | "EMBEDDINGS_QUERY_PREFIX"
>;

/**
 * The configured embeddings provider (EMBEDDINGS_PROVIDER, see config.ts),
 * or null when none is configured and memory search is keyword-only.
 * loadConfig has already checked each provider's required settings.
 */
export function createEmbedder(config: EmbedderConfig): Embedder | null {
  const common = { model: config.EMBEDDINGS_MODEL, dim: config.EMBEDDINGS_DIM, queryPrefix: config.EMBEDDINGS_QUERY_PREFIX };
  switch (config.embeddingsProvider) {
    case "tei":
      return createTeiEmbedder({ url: config.EMBEDDINGS_URL!, ...common });
    case "supabase":
      return createSupabaseEmbedder({ url: config.SUPABASE_EMBEDDINGS_URL!, functionKey: config.SUPABASE_FUNCTION_KEY!, ...common });
    default:
      return null;
  }
}

/**
 * Entries the indexer embeds per transaction. The transaction holds row locks
 * while it waits for the embeddings and times out after 60 s. TEI answers 16
 * entries in well under a second; the Supabase function needs about 0.7 s per
 * full-length entry and must split work into small requests, so 16 of them
 * take about 11 s and a cold start or a retry adds more. 8 keeps the
 * worst case far inside the timeout.
 */
export function indexerBatchSize(config: Pick<Config, "embeddingsProvider">): number {
  return config.embeddingsProvider === "supabase" ? 8 : 16;
}
