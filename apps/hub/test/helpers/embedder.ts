import type { Embedder } from "../../src/embeddings/client.js";

/**
 * A deterministic stand-in for the embedding model. Words map to concepts
 * through a small synonym table, so texts that share meaning but not words
 * land close together: enough to prove the vector side of hybrid search
 * finds what keyword search misses, without the real model.
 */
const SYNONYMS: Record<string, string> = {
  bucket: "s3", buckets: "s3", s3: "s3", storage: "s3",
  region: "region", regions: "region", location: "region", zone: "region", "us-east-1": "region",
  wrong: "mistake", ignores: "mistake", ignored: "mistake", broken: "mistake", bug: "mistake",
  reward: "reward", rewards: "reward", payoff: "reward", score: "reward",
  clip: "clip", clipped: "clip", clamp: "clip", clamped: "clip", bounded: "clip",
  memory: "memory", oom: "memory", ram: "memory",
  localstack: "localstack", ci: "ci", runner: "ci", runners: "ci", pipeline: "ci",
  mock: "mock", mocks: "mock", moto: "mock", fake: "mock", stub: "mock",
};

// Wide enough that unrelated words rarely collide in the hash. pgvector tests
// pass 384, the width of the memory_vectors column.
export const DIM = 512;

function hash(s: string, dim: number): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Math.abs(h) % dim;
}

export function fakeVector(text: string, dim = DIM): number[] {
  const v = new Array<number>(dim).fill(0);
  for (const raw of text.toLowerCase().split(/[^a-z0-9-]+/)) {
    if (raw.length < 2) continue;
    const concept = SYNONYMS[raw] ?? raw;
    v[hash(concept, dim)]! += SYNONYMS[raw] ? 3 : 1; // shared concepts weigh more than incidental words
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export function createFakeEmbedder(dim = DIM): Embedder & { calls: number } {
  const e = {
    model: `fake-concepts-${dim}`,
    dim,
    calls: 0,
    async embed(texts: string[]) {
      e.calls++;
      return texts.map((t) => fakeVector(t, dim));
    },
  };
  return e;
}
