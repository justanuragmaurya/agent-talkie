/**
 * The embed function's request handling, kept free of Deno and Supabase
 * globals so the hub's tests can run it under Node (apps/hub/test/
 * supabase-embed-function.test.ts). index.ts wires it to Supabase.ai and to
 * withSupabase for authentication.
 *
 *   POST { "inputs": ["text", ...] }  ->  200 [[0.01, ...], ...]
 */

/** Most inputs per request. The hub sends at most 8 (embeddings/supabase.ts). */
export const MAX_INPUTS = 16;

/**
 * Longest accepted input, in characters. gte-small reads only the first 512
 * tokens (roughly 2,000 to 3,000 characters of English) and truncates the
 * rest, so the hub trims to this length before sending and nothing is lost.
 */
export const MAX_INPUT_CHARS = 8_000;

/** Largest request body accepted, in bytes (all inputs plus JSON overhead). */
export const MAX_BODY_BYTES = MAX_INPUTS * MAX_INPUT_CHARS * 4 + 1_024;

/** Auth for withSupabase: any of the project's secret keys, sent in `apikey`. No browser calls it, so no CORS. */
export const AUTH_CONFIG = { auth: "secret:*", cors: "disabled" } as const;

/** Embeds one text; the platform's model takes a single string per call. */
export type EmbedOne = (text: string) => Promise<number[]>;

function problem(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}

export function createEmbedHandler(embedOne: EmbedOne): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return problem(405, "Use POST with a JSON body {\"inputs\": [\"text\", ...]}.");

    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return problem(413, `Request body is larger than ${MAX_BODY_BYTES} bytes.`);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return problem(400, "Body is not valid JSON.");
    }

    const inputs = (body as { inputs?: unknown } | null)?.inputs;
    if (!Array.isArray(inputs)) return problem(400, "`inputs` must be an array of strings.");
    if (inputs.length > MAX_INPUTS) return problem(400, `At most ${MAX_INPUTS} inputs per request; got ${inputs.length}.`);
    for (const [i, text] of inputs.entries()) {
      if (typeof text !== "string") return problem(400, `inputs[${i}] is not a string.`);
      if (text.length > MAX_INPUT_CHARS) return problem(400, `inputs[${i}] is ${text.length} characters; the limit is ${MAX_INPUT_CHARS}.`);
    }

    try {
      const out: number[][] = [];
      // One at a time: the model takes a single string per call.
      for (const text of inputs as string[]) out.push(Array.from(await embedOne(text)));
      return Response.json(out);
    } catch (err) {
      return problem(500, `Embedding failed: ${(err as Error)?.message ?? String(err)}`);
    }
  };
}
