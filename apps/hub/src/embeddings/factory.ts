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
