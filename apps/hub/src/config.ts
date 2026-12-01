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

  // Milestone 4: memory search.
  CHROMA_URL: z.url().optional(),
  EMBEDDINGS_URL: z.url().optional(),
  EMBEDDINGS_MODEL: z.string().default("BAAI/bge-small-en-v1.5"),
  EMBEDDINGS_DIM: z.coerce.number().int().positive().default(384),
  /** Vector matches below this cosine similarity are ignored (plan 10.4). */
  MEMORY_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.6),
  EMBEDDINGS_QUERY_PREFIX: z
    .string()
    .default("Represent this sentence for searching relevant passages: "),
});

export type Env = z.infer<typeof EnvSchema>;

export type Config = Env & {
  /** Host (and port) of HUB_BASE_URL, for Host header validation. */
  hubHost: string;
  /** Full URL of the MCP endpoint, the protected resource for bearer auth. */
  mcpUrl: string;
  /** Where Google sends the browser back after sign-in. */
  googleRedirectUri: string;
};

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat `FOO=` the same as an unset variable.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const base = new URL(parsed.data.HUB_BASE_URL);
  return {
    ...parsed.data,
    HUB_BASE_URL: base.origin,
    hubHost: base.host,
    mcpUrl: new URL("/mcp", base).toString(),
    googleRedirectUri: new URL("/auth/google/callback", base).toString(),
  };
}
