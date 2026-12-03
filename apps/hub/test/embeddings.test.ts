import { afterEach, describe, expect, it, vi } from "vitest";
import { EmbeddingsUnavailable, createTeiEmbedder } from "../src/embeddings/client.js";
import { SUPABASE_MAX_INPUT_CHARS, SUPABASE_REQUEST_BUDGET, createSupabaseEmbedder, planBatches } from "../src/embeddings/supabase.js";
import { createEmbedder, indexerBatchSize } from "../src/embeddings/factory.js";
import { loadConfig } from "../src/config.js";

// No network: fetch is stubbed. Nothing here calls Supabase or TEI.
const URL_ = "https://abcd.supabase.co/functions/v1/embed";
const KEY = "sb_secret_unit_test_key_do_not_log";
const vec = (dim: number, x = 0.1) => new Array<number>(dim).fill(x);

interface Call { url: string; headers: Record<string, string>; body: { inputs: string[]; [k: string]: unknown } }

/** Stub fetch; `answer` gets each request's inputs. Returns the recorded calls. */
function stubFetch(answer: (inputs: string[]) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Call["body"];
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body });
    return answer(body.inputs);
  });
  return calls;
}

const supabase = (over: Partial<Parameters<typeof createSupabaseEmbedder>[0]> = {}) =>
  createSupabaseEmbedder({ url: URL_, functionKey: KEY, model: "Supabase/gte-small", dim: 384, queryPrefix: "", ...over });

afterEach(() => vi.restoreAllMocks());

describe("Supabase embedder", () => {
  it("posts {inputs} with the key in the apikey header and returns the vectors", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map((_, i) => vec(384, i))));
    const e = supabase();
    expect(e).toMatchObject({ model: "Supabase/gte-small", dim: 384 });
    const out = await e.embed(["a", "b"]);
    expect(out).toEqual([vec(384, 0), vec(384, 1)]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(URL_);
    expect(calls[0]!.headers).toMatchObject({ apikey: KEY, "Content-Type": "application/json" });
    expect(calls[0]!.headers).not.toHaveProperty("Authorization");
    expect(calls[0]!.body).toEqual({ inputs: ["a", "b"] });
  });

  it("adds no query prefix by default, and the configured one when set", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map(() => vec(384))));
    await supabase().embed(["find this"], { query: true });
    await supabase({ queryPrefix: "query: " }).embed(["find this"], { query: true });
    await supabase({ queryPrefix: "query: " }).embed(["an entry"]);
    expect(calls.map((c) => c.body.inputs[0])).toEqual(["find this", "query: find this", "an entry"]);
  });

  it("sends batches of 8 and keeps the order", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map((t) => vec(384, Number(t) / 100))));
    const texts = Array.from({ length: 20 }, (_, i) => String(i));
    const out = await supabase().embed(texts);
    expect(calls.map((c) => c.body.inputs.length)).toEqual([8, 8, 4]);
    expect(out.map((v) => v[0])).toEqual(texts.map((t) => Number(t) / 100));
  });

  it("sizes batches by how much text the model has to read", () => {
    const long = "x".repeat(6_000);
    const sizes = (texts: string[]) => planBatches(texts).map((b) => b.length);
    expect(sizes(Array.from({ length: 6 }, () => long))).toEqual([2, 2, 2]);
    expect(sizes(Array.from({ length: 20 }, () => "short"))).toEqual([8, 8, 4]);
    expect(sizes(["a", long, "b", long, long])).toEqual([3, 2]);
    expect(sizes(["x".repeat(SUPABASE_REQUEST_BUDGET * 3)])).toEqual([1]); // one text always goes alone
    expect(planBatches(["a", long, "b"]).flat()).toEqual(["a", long, "b"]);
  });

  it("splits a batch Supabase stops as overloaded, and keeps the order", async () => {
    // Pretend more than two inputs per call exceed the compute limit.
    const calls = stubFetch((inputs) =>
      inputs.length > 2 ? Response.json({ code: "WORKER_RESOURCE_LIMIT" }, { status: 546 }) : Response.json(inputs.map((t) => vec(384, Number(t) / 100))),
    );
    const texts = Array.from({ length: 7 }, (_, i) => String(i));
    const out = await supabase().embed(texts);
    expect(out.map((v) => v[0])).toEqual(texts.map((t) => Number(t) / 100));
    expect(calls.map((c) => c.body.inputs.length)).toEqual([7, 4, 2, 2, 3, 2, 1]);
  });

  it("gives up when a single text is still too much, and never splits other errors", async () => {
    const overloaded = stubFetch(() => Response.json({ code: "WORKER_RESOURCE_LIMIT" }, { status: 546 }));
    await expect(supabase().embed(["a", "b"])).rejects.toThrow(/answered 546/);
    expect(overloaded.map((c) => c.body.inputs.length)).toEqual([2, 1]);
    vi.restoreAllMocks();
    const denied = stubFetch(() => Response.json({ code: "INVALID_API_KEY" }, { status: 401 }));
    await expect(supabase().embed(["a", "b", "c"])).rejects.toThrow(/answered 401/);
    expect(denied).toHaveLength(1);
  });

  it("trims long inputs to what the function accepts", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map(() => vec(384))));
    await supabase().embed(["x".repeat(SUPABASE_MAX_INPUT_CHARS + 500)]);
    expect(calls[0]!.body.inputs[0]).toHaveLength(SUPABASE_MAX_INPUT_CHARS);
  });

  it("refuses vectors of the wrong size", async () => {
    stubFetch((inputs) => Response.json(inputs.map(() => vec(512))));
    await expect(supabase().embed(["a"])).rejects.toThrow(EmbeddingsUnavailable);
    await expect(supabase().embed(["a"])).rejects.toThrow(/384-dimensional.*got 512.*EMBEDDINGS_DIM/);
  });

  it("refuses answers that are not one vector per input", async () => {
    stubFetch(() => Response.json([vec(384)]));
    await expect(supabase().embed(["a", "b"])).rejects.toThrow(/1 vectors for 2 inputs/);
    vi.restoreAllMocks();
    stubFetch(() => Response.json({ error: "nope" }));
    await expect(supabase().embed(["a"])).rejects.toThrow(EmbeddingsUnavailable);
    vi.restoreAllMocks();
    stubFetch(() => new Response("<html>gateway</html>", { status: 200 }));
    await expect(supabase().embed(["a"])).rejects.toThrow(/not JSON/);
    vi.restoreAllMocks();
    stubFetch(() => Response.json([[0.1, "x"]]));
    await expect(supabase().embed(["a"])).rejects.toThrow(/arrays of numbers/);
  });

  it("turns HTTP errors and network failures into EmbeddingsUnavailable, without the key", async () => {
    stubFetch(() => Response.json({ code: "INVALID_API_KEY" }, { status: 401 }));
    const err = (await supabase().embed(["a"]).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(EmbeddingsUnavailable);
    expect(err.message).toMatch(/answered 401/);
    expect(err.message).not.toContain(KEY);

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const down = (await supabase().embed(["a"]).catch((e: unknown) => e)) as Error;
    expect(down).toBeInstanceOf(EmbeddingsUnavailable);
    expect(down.message).toMatch(/unreachable: fetch failed/);
    expect(down.message).not.toContain(KEY);
  });

  it("gives up after the timeout", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error))),
    );
    const t0 = Date.now();
    await expect(supabase({ timeoutMs: 50 }).embed(["a"])).rejects.toThrow(/unreachable/);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("makes no request for no texts", async () => {
    const calls = stubFetch(() => Response.json([]));
    expect(await supabase().embed([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("TEI embedder", () => {
  it("still posts to /embed with normalize and truncate, in batches of 32, with the query prefix", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map(() => vec(384))));
    const tei = createTeiEmbedder({ url: "http://tei:80", model: "BAAI/bge-small-en-v1.5", dim: 384, queryPrefix: "Represent: " });
    await tei.embed(Array.from({ length: 40 }, (_, i) => `t${i}`));
    await tei.embed(["q"], { query: true });
    expect(calls.map((c) => c.url)).toEqual(["http://tei/embed", "http://tei/embed", "http://tei/embed"]);
    expect(calls.map((c) => c.body.inputs.length)).toEqual([32, 8, 1]);
    expect(calls[0]!.body).toMatchObject({ normalize: true, truncate: true });
    expect(calls[2]!.body.inputs).toEqual(["Represent: q"]);
  });
});

describe("embedder from config", () => {
  const base = { HUB_BASE_URL: "https://hub.example.com", DATABASE_URL: "postgres://x", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", ALLOWED_GOOGLE_DOMAINS: "example.com", SESSION_SECRET: "s".repeat(32) };

  it("indexes in smaller batches with the Supabase provider", () => {
    expect(indexerBatchSize({ embeddingsProvider: "supabase" })).toBe(8);
    expect(indexerBatchSize({ embeddingsProvider: "tei" })).toBe(16);
    expect(indexerBatchSize({ embeddingsProvider: null })).toBe(16);
  });

  it("is null without a provider", () => {
    expect(createEmbedder(loadConfig(base))).toBeNull();
  });

  it("builds the Supabase client from SUPABASE_URL and SUPABASE_SECRET_KEY", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map(() => vec(384))));
    const e = createEmbedder(loadConfig({ ...base, VECTOR_STORE: "pgvector", EMBEDDINGS_PROVIDER: "supabase", SUPABASE_URL: "https://abcd.supabase.co", SUPABASE_SECRET_KEY: KEY }))!;
    expect(e.model).toBe("Supabase/gte-small");
    await e.embed(["q"], { query: true });
    expect(calls[0]).toMatchObject({ url: URL_, headers: { apikey: KEY }, body: { inputs: ["q"] } });
  });

  it("builds the TEI client from EMBEDDINGS_URL", async () => {
    const calls = stubFetch((inputs) => Response.json(inputs.map(() => vec(384))));
    const e = createEmbedder(loadConfig({ ...base, EMBEDDINGS_URL: "http://tei:80" }))!;
    expect(e.model).toBe("BAAI/bge-small-en-v1.5");
    await e.embed(["q"], { query: true });
    expect(calls[0]).toMatchObject({ url: "http://tei/embed", body: { inputs: ["Represent this sentence for searching relevant passages: q"] } });
  });
});
