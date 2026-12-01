/** An error with an HTTP status and a stable code, safe to show to the caller. */
export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HubError";
  }
}

export const badRequest = (message: string, details?: unknown) => new HubError(400, "bad_request", message, details);
export const unauthorized = (message = "Sign in required") => new HubError(401, "unauthorized", message);
export const forbidden = (message: string) => new HubError(403, "forbidden", message);
export const notFound = (what: string) => new HubError(404, "not_found", `${what} not found`);
export const conflict = (message: string) => new HubError(409, "conflict", message);
