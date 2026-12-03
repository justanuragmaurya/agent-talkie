import { withSupabase } from "@supabase/server";
import { describe, expect, it } from "vitest";
import { AUTH_CONFIG, MAX_INPUTS, MAX_INPUT_CHARS, createEmbedHandler } from "../../../supabase/functions/embed/handler.js";

// The Edge Function's handler (supabase/functions/embed), run under Node with
// a fake model, wrapped exactly as index.ts wraps it. No Supabase calls.
const SECRET = "sb_secret_function_test";
const fakeModel = async (text: string) => [text.length, 1, 2];
const handler = createEmbedHandler(fakeModel);
const deployed = withSupabase(
  { ...AUTH_CONFIG, env: { url: "https://abcd.supabase.co", secretKeys: { default: SECRET }, publishableKeys: { default: "sb_publishable_function_test" } } },
  (req) => handler(req),
);

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://abcd.supabase.co/functions/v1/embed", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("embed function", () => {
  it("embeds each input in order and returns number[][]", async () => {
    const res = await handler(post({ inputs: ["a", "bbb", ""] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([[1, 1, 2], [3, 1, 2], [0, 1, 2]]);
  });

  it("refuses bad input with 400", async () => {
    const bad: [unknown, RegExp][] = [
      ["{not json", /not valid JSON/],
      [{ inputs: "one string" }, /must be an array/],
      [{}, /must be an array/],
      [null, /must be an array/],
      [{ inputs: [1] }, /inputs\[0\] is not a string/],
      [{ inputs: Array.from({ length: MAX_INPUTS + 1 }, () => "x") }, new RegExp(`At most ${MAX_INPUTS} inputs`)],
      [{ inputs: ["ok", "y".repeat(MAX_INPUT_CHARS + 1)] }, /inputs\[1\] is .* the limit is/],
    ];
    for (const [body, message] of bad) {
      const res = await handler(post(body));
      expect(res.status, JSON.stringify(body)?.slice(0, 40)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(message);
    }
  });

  it("refuses other methods and oversized bodies", async () => {
    expect((await handler(new Request("https://x/embed"))).status).toBe(405);
    expect((await handler(post("x".repeat(MAX_INPUTS * MAX_INPUT_CHARS * 4 + 2_000)))).status).toBe(413);
  });

  it("answers 500 when the model fails", async () => {
    const res = await createEmbedHandler(() => Promise.reject(new Error("model not loaded")))(post({ inputs: ["a"] }));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/model not loaded/);
  });

  it("only runs for a secret key in the apikey header", async () => {
    expect((await deployed(post({ inputs: ["a"] }))).status).toBe(401);
    expect((await deployed(post({ inputs: ["a"] }, { apikey: "sb_secret_wrong" }))).status).toBe(401);
    expect((await deployed(post({ inputs: ["a"] }, { apikey: "sb_publishable_function_test" }))).status).toBe(401);
    // A secret key as a bearer token is not how secret keys are sent.
    expect((await deployed(post({ inputs: ["a"] }, { Authorization: `Bearer ${SECRET}` }))).status).toBe(401);
    const ok = await deployed(post({ inputs: ["abc"] }, { apikey: SECRET }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual([[3, 1, 2]]);
  });
});
