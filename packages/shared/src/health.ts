import * as z from "zod/v4";

export const HealthResponse = z.object({
  status: z.enum(["ok", "degraded"]),
  version: z.string(),
  checks: z.object({
    database: z.enum(["ok", "error"]),
  }),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
