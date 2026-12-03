import { describe, expect, inject, it } from "vitest";
import * as memory from "../src/services/memory.js";
import { collectionName, createChromaIndex } from "../src/vectors/chroma.js";
import { DIM } from "./helpers/embedder.js";
import { memoryBehaviourSuite } from "./helpers/memorySuite.js";

// The shared memory behaviour against Chroma; memory-pgvector.test.ts runs
// the same suite against pgvector.
memoryBehaviourSuite({ name: "chroma", dim: DIM, createIndex: () => createChromaIndex(inject("chromaUrl")) });

describe("chroma collections", () => {
  it("derive one collection per project and refuse anything but a UUID", () => {
    const a = "11111111-1111-1111-1111-111111111111";
    const b = "22222222-2222-2222-2222-222222222222";
    expect(collectionName(a)).not.toBe(collectionName(b));
    expect(() => collectionName("../../etc")).toThrow();
  });
});

describe("rank fusion", () => {
  it("sums 1/(k + rank) across lists", () => {
    const s = memory.reciprocalRankFusion([["a", "b"], ["b", "c"]], 60);
    expect(s.get("b")).toBeCloseTo(1 / 62 + 1 / 61);
    expect(s.get("a")).toBeCloseTo(1 / 61);
    expect([...s.entries()].sort((x, y) => y[1] - x[1])[0]![0]).toBe("b");
  });
});
