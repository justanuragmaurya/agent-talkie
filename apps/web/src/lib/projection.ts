import { UMAP } from "umap-js";

export type Point2 = [number, number];

export interface Projection {
  method: "umap" | "pca" | "none";
  points: Point2[];
  /** Place a new vector (a search query) in the same layout. */
  project(v: number[]): Point2;
}

/** Small seeded PRNG so the layout is stable between visits (plan 10.5). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

/** Top two principal components by power iteration (no d×d matrix). */
function pca(X: number[][]): Projection {
  const d = X[0]!.length;
  const mean = new Array<number>(d).fill(0);
  for (const row of X) row.forEach((x, i) => (mean[i]! += x / X.length));
  const C = X.map((row) => row.map((x, i) => x - mean[i]!));
  const rand = mulberry32(7);
  const components: number[][] = [];
  for (let k = 0; k < 2; k++) {
    let v = Array.from({ length: d }, () => rand() - 0.5);
    for (let it = 0; it < 60; it++) {
      const Xv = C.map((row) => dot(row, v));
      const next = new Array<number>(d).fill(0);
      C.forEach((row, r) => row.forEach((x, i) => (next[i]! += x * Xv[r]!)));
      for (const c of components) {
        const p = dot(next, c);
        next.forEach((_, i) => (next[i]! -= p * c[i]!)); // deflate earlier components
      }
      const norm = Math.hypot(...next) || 1;
      v = next.map((x) => x / norm);
    }
    components.push(v);
  }
  const project = (v: number[]): Point2 => {
    const c = v.map((x, i) => x - mean[i]!);
    return [dot(c, components[0]!), dot(c, components[1]!)];
  };
  return { method: "pca", points: X.map(project), project };
}

/**
 * Lay memory vectors out in 2D: UMAP with a fixed seed when there are
 * enough entries for neighbourhoods to mean something, PCA below that.
 */
export async function projectVectors(vectors: number[][], onProgress?: (fraction: number) => void): Promise<Projection> {
  if (vectors.length === 0) return { method: "none", points: [], project: () => [0, 0] };
  if (vectors.length === 1) return { method: "none", points: [[0, 0]], project: () => [0.5, 0.5] };
  if (vectors.length < 12) return pca(vectors);

  const nEpochs = vectors.length > 2000 ? 200 : 400;
  // Neighbourhood size grows with the data. A fixed 15 on a small memory makes
  // every point a neighbour of every other and loses local structure: on 16
  // real entries the nearest point shared a topic 63% of the time with 15
  // neighbours, 88% with sqrt(n) (the embeddings themselves score 88%).
  const nNeighbors = Math.min(15, Math.max(3, Math.round(Math.sqrt(vectors.length))), vectors.length - 1);
  const umap = new UMAP({ nComponents: 2, nNeighbors, minDist: 0.15, nEpochs, random: mulberry32(42) });
  const points = (await umap.fitAsync(vectors, (epoch) => {
    onProgress?.(epoch / nEpochs);
  })) as Point2[];
  return { method: "umap", points, project: (v) => placeByNeighbours(vectors, points, v) };
}

/**
 * Place a new vector among already laid-out points: the similarity-weighted
 * average position of its nearest entries. umap-js's transform() is not used
 * because it never returned on small memories (measured on 16 entries),
 * freezing the page; this is instant and puts a query next to what it
 * resembles, which is what the overlay is for.
 */
export function placeByNeighbours(vectors: number[][], points: Point2[], v: number[], k = 5): Point2 {
  const sims = vectors.map((x, i) => ({ i, s: dot(x, v) })).sort((a, b) => b.s - a.s).slice(0, Math.min(k, vectors.length));
  const top = sims[0]!.s;
  // Sharpen so the closest entries dominate; vectors are unit length, so s is cosine similarity.
  const weights = sims.map(({ s }) => Math.exp((s - top) * 20));
  const total = weights.reduce((a, b) => a + b, 0);
  const x = sims.reduce((acc, { i }, j) => acc + points[i]![0] * weights[j]!, 0) / total;
  const y = sims.reduce((acc, { i }, j) => acc + points[i]![1] * weights[j]!, 0) / total;
  return [x, y];
}
