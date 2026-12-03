import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { createChromaIndex } from "./chroma.js";
import { createPgvectorIndex } from "./pgvector.js";
import type { VectorIndex } from "./vectorIndex.js";

/**
 * The configured vector index (VECTOR_STORE, see config.ts), or null when
 * none is configured and memory search is keyword-only.
 */
export function createVectorIndex(config: Pick<Config, "vectorStore" | "CHROMA_URL">, db: Db): VectorIndex | null {
  switch (config.vectorStore) {
    case "chroma":
      return createChromaIndex(config.CHROMA_URL!);
    case "pgvector":
      return createPgvectorIndex(db);
    default:
      return null;
  }
}
