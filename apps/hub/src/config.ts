import * as z from "zod/v4";

const csv = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));

export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).default("info"),
  /** Version string reported by /healthz; set at image build time. */
  HUB_VERSION: z.string().default("dev"),

  /** Public URL, used for redirects and MCP resource checks. */
  HUB_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  /** Built UI to serve. Defaults to apps/web/dist next to this package. */
  WEB_DIST_DIR: z.string().optional(),

  // Google sign-in (plan 7.1, 7.2)
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  /** Workspace domains allowed to sign in; checked against the ID token's `hd`. */
  ALLOWED_GOOGLE_DOMAINS: csv.pipe(z.array(z.string()).min(1, "List at least one domain")),
  BOOTSTRAP_ADMIN_EMAIL: z.email().optional(),
  /** Signs the short-lived OAuth state cookie. Generate with `openssl rand -hex 32`. */
  SESSION_SECRET: z.string().min(32, "Must be at least 32 characters; generate one with `openssl rand -hex 32`"),
  TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(90),

  // Memory search (plan 10). A vector store plus an embeddings provider turn
  // on meaning-based search; without both, search is keyword-only.
  /** Unset: chroma when CHROMA_URL is set. */
  VECTOR_STORE: z.enum(["chroma", "pgvector"]).optional(),
  /** Unset: tei when EMBEDDINGS_URL is set. */
  EMBEDDINGS_PROVIDER: z.enum(["tei", "supabase"]).optional(),
  CHROMA_URL: z.url().optional(),
  EMBEDDINGS_URL: z.url().optional(),
  /** The embed Edge Function, e.g. https://<ref>.supabase.co/functions/v1/embed. Unset: derived from SUPABASE_URL. */
  SUPABASE_EMBEDDINGS_URL: z.url().optional(),
  SUPABASE_URL: z.url().optional(),
  /** A Supabase secret key (sb_secret_...) for the function. Secret: never log it. Unset: SUPABASE_SECRET_KEY. */
  SUPABASE_FUNCTION_KEY: z.string().min(1).optional(),
  SUPABASE_SECRET_KEY: z.string().min(1).optional(),
  /** Recorded on every indexed entry; changing it re-indexes. Default depends on the provider. */
  EMBEDDINGS_MODEL: z.string().optional(),
  EMBEDDINGS_DIM: z.coerce.number().int().positive().default(384),
  /** Vector matches below this cosine similarity are ignored (plan 10.4). Default depends on the provider. */
  MEMORY_MIN_SIMILARITY: z.coerce.number().min(0).max(1).optional(),
  /** Prepended to search queries. May be set to the empty string. Default depends on the provider. */
  EMBEDDINGS_QUERY_PREFIX: z.string().optional(),
});

export type VectorStore = "chroma" | "pgvector";
export type EmbeddingsProvider = "tei" | "supabase";

/**
 * Per-provider defaults. bge-small-en-v1.5 (TEI) wants a retrieval prefix on
 * queries and puts unrelated text at a cosine similarity of about 0.4 to 0.5,
 * related at about 0.7. gte-small (Supabase) takes no prefix and scores
 * everything higher: measured on our test entries, unrelated text came out at
 * 0.71 to 0.84, a query against its matching entry at 0.78 to 0.88, and
 * reworded duplicates at 0.94 to 0.96. A small sample: tune
 * MEMORY_MIN_SIMILARITY on real data.
 */
export const PROVIDER_DEFAULTS: Record<EmbeddingsProvider, { model: string; queryPrefix: string; minSimilarity: number }> = {
  tei: { model: "BAAI/bge-small-en-v1.5", queryPrefix: "Represent this sentence for searching relevant passages: ", minSimilarity: 0.6 },
  supabase: { model: "Supabase/gte-small", queryPrefix: "", minSimilarity: 0.8 },
};

/** pgvector's column is vector(384); gte-small is 384-dimensional. */
export const FIXED_DIM = 384;

export type Env = z.infer<typeof EnvSchema>;

export type Config = Omit<Env, "EMBEDDINGS_MODEL" | "EMBEDDINGS_QUERY_PREFIX" | "MEMORY_MIN_SIMILARITY"> & {
  /** Host (and port) of HUB_BASE_URL, for Host header validation. */
  hubHost: string;
  /** Full URL of the MCP endpoint, the protected resource for bearer auth. */
  mcpUrl: string;
  /** Where Google sends the browser back after sign-in. */
  googleRedirectUri: string;
  /** The vector store in use, or null (keyword-only search). */
  vectorStore: VectorStore | null;
  /** The embeddings provider in use, or null (keyword-only search). */
  embeddingsProvider: EmbeddingsProvider | null;
  EMBEDDINGS_MODEL: string;
  EMBEDDINGS_QUERY_PREFIX: string;
  MEMORY_MIN_SIMILARITY: number;
};

export class ConfigError extends Error {}

/** Variables where an empty value means "empty", not "unset". */
const EMPTY_ALLOWED = new Set(["EMBEDDINGS_QUERY_PREFIX"]);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat `FOO=` the same as an unset variable (except where empty is meaningful).
  const cleaned = Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && (v !== "" || EMPTY_ALLOWED.has(k))));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const vectorStore: VectorStore | null = e.VECTOR_STORE ?? (e.CHROMA_URL ? "chroma" : null);
  const embeddingsProvider: EmbeddingsProvider | null = e.EMBEDDINGS_PROVIDER ?? (e.EMBEDDINGS_URL ? "tei" : null);
  const supabaseUrl = e.SUPABASE_EMBEDDINGS_URL ?? (e.SUPABASE_URL ? new URL("/functions/v1/embed", e.SUPABASE_URL).toString() : undefined);
  const functionKey = e.SUPABASE_FUNCTION_KEY ?? e.SUPABASE_SECRET_KEY;

  // Messages name variables only, never values: SUPABASE_FUNCTION_KEY is a secret.
  const problems: string[] = [];
  if (vectorStore === "chroma" && !e.CHROMA_URL) problems.push("VECTOR_STORE=chroma needs CHROMA_URL.");
  if (vectorStore === "pgvector" && e.EMBEDDINGS_DIM !== FIXED_DIM) {
    problems.push(`VECTOR_STORE=pgvector needs EMBEDDINGS_DIM=${FIXED_DIM} (the memory_vectors column is vector(${FIXED_DIM})); it is ${e.EMBEDDINGS_DIM}.`);
  }
  if (embeddingsProvider === "tei" && !e.EMBEDDINGS_URL) problems.push("EMBEDDINGS_PROVIDER=tei needs EMBEDDINGS_URL.");
  if (embeddingsProvider === "supabase") {
    if (!supabaseUrl) problems.push("EMBEDDINGS_PROVIDER=supabase needs SUPABASE_EMBEDDINGS_URL (or SUPABASE_URL, to use <SUPABASE_URL>/functions/v1/embed).");
    if (!functionKey) problems.push("EMBEDDINGS_PROVIDER=supabase needs SUPABASE_FUNCTION_KEY (or SUPABASE_SECRET_KEY): a Supabase secret key, sb_secret_...");
    if (e.EMBEDDINGS_DIM !== FIXED_DIM) problems.push(`EMBEDDINGS_PROVIDER=supabase needs EMBEDDINGS_DIM=${FIXED_DIM} (gte-small); it is ${e.EMBEDDINGS_DIM}.`);
  }
  if (problems.length) throw new ConfigError(`Invalid configuration:\n${problems.map((p) => `✖ ${p}`).join("\n")}`);

  const defaults = PROVIDER_DEFAULTS[embeddingsProvider ?? "tei"];
  const base = new URL(e.HUB_BASE_URL);
  return {
    ...e,
    SUPABASE_EMBEDDINGS_URL: supabaseUrl,
    SUPABASE_FUNCTION_KEY: functionKey,
    EMBEDDINGS_MODEL: e.EMBEDDINGS_MODEL ?? defaults.model,
    EMBEDDINGS_QUERY_PREFIX: e.EMBEDDINGS_QUERY_PREFIX ?? defaults.queryPrefix,
    MEMORY_MIN_SIMILARITY: e.MEMORY_MIN_SIMILARITY ?? defaults.minSimilarity,
    vectorStore,
    embeddingsProvider,
    HUB_BASE_URL: base.origin,
    hubHost: base.host,
    mcpUrl: new URL("/mcp", base).toString(),
    googleRedirectUri: new URL("/auth/google/callback", base).toString(),
  };
}

/**
 * Why meaning-based memory search is off, for the startup warning; null when
 * it is on. Names variables only, never their values.
 */
export function memorySearchWarning(c: Pick<Config, "vectorStore" | "embeddingsProvider">): string | null {
  const howStore = "set CHROMA_URL for Chroma, or VECTOR_STORE=pgvector to use this Postgres";
  const howEmbed = "set EMBEDDINGS_URL for the TEI sidecar, or EMBEDDINGS_PROVIDER=supabase with SUPABASE_EMBEDDINGS_URL and SUPABASE_FUNCTION_KEY";
  if (c.vectorStore && c.embeddingsProvider) return null;
  if (!c.vectorStore && !c.embeddingsProvider) {
    return `Memory search is keyword-only and the map is unavailable: no vector store and no embeddings provider. To turn it on, ${howStore}; and ${howEmbed}.`;
  }
  if (!c.vectorStore) return `Memory search is keyword-only and the map is unavailable: embeddings provider ${c.embeddingsProvider} is set but no vector store; ${howStore}.`;
  return `Memory search is keyword-only and the map is unavailable: vector store ${c.vectorStore} is set but no embeddings provider; ${howEmbed}.`;
}
