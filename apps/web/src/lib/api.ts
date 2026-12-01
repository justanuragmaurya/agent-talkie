import { ApiErrorBody, CSRF_HEADER, HealthResponse } from "@repo/shared";
import type * as z from "zod/v4";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<S extends z.ZodType>(method: string, path: string, schema: S | null, body?: unknown): Promise<z.infer<S>> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers[CSRF_HEADER] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as z.infer<S>;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = ApiErrorBody.safeParse(json);
    throw err.success
      ? new ApiError(res.status, err.data.error, err.data.message)
      : new ApiError(res.status, "http_error", `Request failed (${res.status})`);
  }
  return schema ? schema.parse(json) : (json as z.infer<S>);
}

export const api = {
  get: <S extends z.ZodType>(path: string, schema: S) => request("GET", path, schema),
  post: <S extends z.ZodType>(path: string, schema: S | null, body?: unknown) => request("POST", path, schema, body ?? {}),
  patch: <S extends z.ZodType>(path: string, schema: S, body: unknown) => request("PATCH", path, schema, body),
  del: (path: string) => request("DELETE", path, null),
};

export async function fetchHealth(): Promise<HealthResponse> {
  // /healthz answers 503 with a valid body when degraded.
  const res = await fetch("/healthz", { headers: { Accept: "application/json" } });
  return HealthResponse.parse(await res.json());
}

export function isUnauthorized(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Something went wrong";
}
