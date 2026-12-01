import { HealthResponse } from "@repo/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson(path: string): Promise<unknown> {
  const res = await fetch(path, { headers: { Accept: "application/json" }, credentials: "same-origin" });
  const body: unknown = await res.json().catch(() => null);
  // /healthz answers 503 with a valid body when degraded, so only treat
  // missing bodies as transport errors here.
  if (body === null) throw new ApiError(res.status, `${path} returned ${res.status}`);
  return body;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return HealthResponse.parse(await getJson("/healthz"));
}
