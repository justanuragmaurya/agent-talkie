import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, memorySearchWarning } from "../src/config.js";

const minimal = {
  HUB_BASE_URL: "https://hub.example.com/",
  DATABASE_URL: "postgres://x",
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
  ALLOWED_GOOGLE_DOMAINS: "example.com",
  SESSION_SECRET: "s".repeat(32),
};

describe("loadConfig", () => {
  it("applies defaults and derives host and MCP URL", () => {
    const c = loadConfig(minimal);
    expect(c.PORT).toBe(3000);
    expect(c.TOKEN_TTL_DAYS).toBe(90);
    expect(c.HUB_BASE_URL).toBe("https://hub.example.com");
    expect(c.hubHost).toBe("hub.example.com");
    expect(c.mcpUrl).toBe("https://hub.example.com/mcp");
    expect(c.googleRedirectUri).toBe("https://hub.example.com/auth/google/callback");
  });

  it("splits and normalises allowed domains", () => {
    const c = loadConfig({ ...minimal, ALLOWED_GOOGLE_DOMAINS: " Example.com, other.org ,," });
    expect(c.ALLOWED_GOOGLE_DOMAINS).toEqual(["example.com", "other.org"]);
  });

  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...minimal, PORT: "", BOOTSTRAP_ADMIN_EMAIL: "" });
    expect(c.PORT).toBe(3000);
    expect(c.BOOTSTRAP_ADMIN_EMAIL).toBeUndefined();
  });

  it("rejects missing or invalid required values with a readable error", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/HUB_BASE_URL/);
    expect(() => loadConfig({ ...minimal, HUB_BASE_URL: "not a url" })).toThrow(ConfigError);
  });

  it("requires the sign-in settings", () => {
    expect(() => loadConfig({ ...minimal, GOOGLE_CLIENT_ID: "" })).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => loadConfig({ ...minimal, ALLOWED_GOOGLE_DOMAINS: " , " })).toThrow(/ALLOWED_GOOGLE_DOMAINS/);
    expect(() => loadConfig({ ...minimal, SESSION_SECRET: "too-short" })).toThrow(/openssl rand -hex 32/);
  });
});

describe("memory search settings", () => {
  const KEY = "sb_secret_config_test_value";
  const supabase = { VECTOR_STORE: "pgvector", EMBEDDINGS_PROVIDER: "supabase", SUPABASE_EMBEDDINGS_URL: "https://abcd.supabase.co/functions/v1/embed", SUPABASE_FUNCTION_KEY: KEY };

  it("is keyword-only when nothing is set, and says what to set", () => {
    const c = loadConfig(minimal);
    expect(c).toMatchObject({ vectorStore: null, embeddingsProvider: null });
    expect(memorySearchWarning(c)).toMatch(/no vector store and no embeddings provider.*CHROMA_URL.*VECTOR_STORE=pgvector.*EMBEDDINGS_URL.*EMBEDDINGS_PROVIDER=supabase/);
  });

  it("keeps today's setup when only CHROMA_URL and EMBEDDINGS_URL are set", () => {
    const c = loadConfig({ ...minimal, CHROMA_URL: "http://chroma:8000", EMBEDDINGS_URL: "http://embeddings:80" });
    expect(c).toMatchObject({
      vectorStore: "chroma",
      embeddingsProvider: "tei",
      EMBEDDINGS_MODEL: "BAAI/bge-small-en-v1.5",
      EMBEDDINGS_QUERY_PREFIX: "Represent this sentence for searching relevant passages: ",
      MEMORY_MIN_SIMILARITY: 0.6,
      EMBEDDINGS_DIM: 384,
    });
    expect(memorySearchWarning(c)).toBeNull();
  });

  it("names the missing half when only one side is set", () => {
    expect(memorySearchWarning(loadConfig({ ...minimal, CHROMA_URL: "http://chroma:8000" }))).toMatch(/vector store chroma is set but no embeddings provider/);
    expect(memorySearchWarning(loadConfig({ ...minimal, VECTOR_STORE: "pgvector" }))).toMatch(/vector store pgvector is set but no embeddings provider/);
    expect(memorySearchWarning(loadConfig({ ...minimal, EMBEDDINGS_URL: "http://embeddings:80" }))).toMatch(/embeddings provider tei is set but no vector store/);
  });

  it("selects pgvector and Supabase with gte-small defaults", () => {
    const c = loadConfig({ ...minimal, ...supabase });
    expect(c).toMatchObject({
      vectorStore: "pgvector",
      embeddingsProvider: "supabase",
      EMBEDDINGS_MODEL: "Supabase/gte-small",
      EMBEDDINGS_QUERY_PREFIX: "",
      MEMORY_MIN_SIMILARITY: 0.8,
      SUPABASE_EMBEDDINGS_URL: "https://abcd.supabase.co/functions/v1/embed",
      SUPABASE_FUNCTION_KEY: KEY,
    });
    expect(memorySearchWarning(c)).toBeNull();
  });

  it("lets the explicit choice win over the URL-based guess, and mixes stores and providers", () => {
    const c = loadConfig({ ...minimal, CHROMA_URL: "http://chroma:8000", EMBEDDINGS_URL: "http://embeddings:80", VECTOR_STORE: "pgvector" });
    expect(c).toMatchObject({ vectorStore: "pgvector", embeddingsProvider: "tei", EMBEDDINGS_MODEL: "BAAI/bge-small-en-v1.5" });
    const d = loadConfig({ ...minimal, ...supabase, VECTOR_STORE: "chroma", CHROMA_URL: "http://chroma:8000" });
    expect(d).toMatchObject({ vectorStore: "chroma", embeddingsProvider: "supabase" });
  });

  it("takes SUPABASE_URL and SUPABASE_SECRET_KEY as fallbacks", () => {
    const c = loadConfig({ ...minimal, VECTOR_STORE: "pgvector", EMBEDDINGS_PROVIDER: "supabase", SUPABASE_URL: "https://abcd.supabase.co", SUPABASE_SECRET_KEY: KEY });
    expect(c.SUPABASE_EMBEDDINGS_URL).toBe("https://abcd.supabase.co/functions/v1/embed");
    expect(c.SUPABASE_FUNCTION_KEY).toBe(KEY);
    // The dedicated variables win.
    const d = loadConfig({ ...minimal, ...supabase, SUPABASE_URL: "https://other.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_other" });
    expect(d).toMatchObject({ SUPABASE_EMBEDDINGS_URL: supabase.SUPABASE_EMBEDDINGS_URL, SUPABASE_FUNCTION_KEY: KEY });
  });

  it("honours an empty query prefix and explicit overrides", () => {
    const tei = loadConfig({ ...minimal, CHROMA_URL: "http://chroma:8000", EMBEDDINGS_URL: "http://embeddings:80", EMBEDDINGS_QUERY_PREFIX: "" });
    expect(tei.EMBEDDINGS_QUERY_PREFIX).toBe("");
    const c = loadConfig({ ...minimal, ...supabase, EMBEDDINGS_QUERY_PREFIX: "query: ", MEMORY_MIN_SIMILARITY: "0.75", EMBEDDINGS_MODEL: "Supabase/gte-small@v2" });
    expect(c).toMatchObject({ EMBEDDINGS_QUERY_PREFIX: "query: ", MEMORY_MIN_SIMILARITY: 0.75, EMBEDDINGS_MODEL: "Supabase/gte-small@v2" });
  });

  it("requires EMBEDDINGS_DIM=384 for pgvector and for Supabase", () => {
    expect(() => loadConfig({ ...minimal, VECTOR_STORE: "pgvector", EMBEDDINGS_DIM: "768" })).toThrow(/VECTOR_STORE=pgvector needs EMBEDDINGS_DIM=384.*it is 768/);
    expect(() => loadConfig({ ...minimal, ...supabase, VECTOR_STORE: "chroma", CHROMA_URL: "http://chroma:8000", EMBEDDINGS_DIM: "768" })).toThrow(/EMBEDDINGS_PROVIDER=supabase needs EMBEDDINGS_DIM=384/);
    // Chroma with TEI may use another width.
    expect(loadConfig({ ...minimal, CHROMA_URL: "http://chroma:8000", EMBEDDINGS_URL: "http://embeddings:80", EMBEDDINGS_DIM: "768" }).EMBEDDINGS_DIM).toBe(768);
  });

  it("requires both Supabase settings, and never puts the key in the message", () => {
    let err: Error | undefined;
    try {
      loadConfig({ ...minimal, VECTOR_STORE: "pgvector", EMBEDDINGS_PROVIDER: "supabase", SUPABASE_FUNCTION_KEY: KEY });
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeInstanceOf(ConfigError);
    expect(err!.message).toMatch(/needs SUPABASE_EMBEDDINGS_URL/);
    expect(err!.message).not.toMatch(/needs SUPABASE_FUNCTION_KEY/);
    expect(err!.message).not.toContain(KEY);
    expect(() => loadConfig({ ...minimal, VECTOR_STORE: "pgvector", EMBEDDINGS_PROVIDER: "supabase", SUPABASE_EMBEDDINGS_URL: supabase.SUPABASE_EMBEDDINGS_URL })).toThrow(/needs SUPABASE_FUNCTION_KEY/);
    expect(() => loadConfig({ ...minimal, EMBEDDINGS_PROVIDER: "supabase" })).toThrow(/SUPABASE_EMBEDDINGS_URL[\s\S]*SUPABASE_FUNCTION_KEY/);
  });

  it("requires the URL for an explicitly chosen Chroma or TEI, and rejects unknown names", () => {
    expect(() => loadConfig({ ...minimal, VECTOR_STORE: "chroma" })).toThrow(/VECTOR_STORE=chroma needs CHROMA_URL/);
    expect(() => loadConfig({ ...minimal, EMBEDDINGS_PROVIDER: "tei" })).toThrow(/EMBEDDINGS_PROVIDER=tei needs EMBEDDINGS_URL/);
    expect(() => loadConfig({ ...minimal, VECTOR_STORE: "qdrant" })).toThrow(/VECTOR_STORE/);
    expect(() => loadConfig({ ...minimal, EMBEDDINGS_PROVIDER: "openai" })).toThrow(/EMBEDDINGS_PROVIDER/);
  });
});
