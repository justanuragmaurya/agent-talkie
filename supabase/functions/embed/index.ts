/**
 * Embeddings for Talkie's memory search (docs/deploy-free.md), replacing the
 * TEI container when EMBEDDINGS_PROVIDER=supabase. Runs Supabase's built-in
 * gte-small model: 384 dimensions, mean pooled and normalised, English.
 *
 * Callers authenticate with one of the project's secret keys (sb_secret_...)
 * in the `apikey` header, checked by withSupabase. Those keys are not JWTs,
 * so the platform's JWT check is switched off for this function in
 * supabase/config.toml (verify_jwt = false); see the @supabase/server docs.
 *
 *   supabase functions deploy embed
 */
import { withSupabase } from "npm:@supabase/server@1.9.2";
// @supabase/server's peer, imported here only so Deno resolves it to this
// pinned version instead of the newest 2.x.
import "npm:@supabase/supabase-js@2.119.2";
import { AUTH_CONFIG, createEmbedHandler } from "./handler.ts";

// The Supabase global the Edge Runtime provides (only the part used here).
declare const Supabase: {
  ai: {
    Session: new (model: "gte-small") => {
      run(input: string, opts: { mean_pool: boolean; normalize: boolean }): Promise<number[]>;
    };
  };
};

const model = new Supabase.ai.Session("gte-small");
const handle = createEmbedHandler((text) => model.run(text, { mean_pool: true, normalize: true }));

export default {
  fetch: withSupabase(AUTH_CONFIG, (req) => handle(req)),
};
