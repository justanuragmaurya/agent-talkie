import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { createChromaIndex } from "./chroma.js";
import type { VectorIndex } from "./vectorIndex.js";

/**
 * The configured vector index, or null when none is configured (memory
 * search is then keyword-only).
 */
export function createVectorIndex(config: Pick<Config, "CHROMA_URL">, _db: Db): VectorIndex | null {
  return config.CHROMA_URL ? createChromaIndex(config.CHROMA_URL) : null;
}
