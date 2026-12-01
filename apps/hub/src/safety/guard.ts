import { HubError } from "../errors.js";
import { findSecret } from "./secrets.js";

/** Refuse writes containing credentials, with a next step for the agent. */
export function assertNoSecrets(...texts: (string | undefined | null)[]): void {
  const kind = findSecret(...texts);
  if (kind) {
    throw new HubError(
      400,
      "secret_detected",
      `This looks like it contains ${kind}. Remove the secret (refer to it by name or location instead) and try again. Nothing was saved.`,
    );
  }
}

/** Trim, drop empties and duplicates. */
export function cleanList(items: readonly string[] | undefined): string[] {
  return [...new Set((items ?? []).map((s) => s.trim()).filter(Boolean))];
}
