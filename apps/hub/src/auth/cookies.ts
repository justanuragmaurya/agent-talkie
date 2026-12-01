import { parseCookie } from "cookie";
import type { CookieOptions, Request, Response } from "express";

export const SESSION_COOKIE = "hub_session";
export const OAUTH_COOKIE = "hub_oauth";

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  return parseCookie(header)[name];
}

export function cookieOptions(secure: boolean, extra: CookieOptions = {}): CookieOptions {
  return { httpOnly: true, secure, sameSite: "lax", path: "/", ...extra };
}

export function clearCookie(res: Response, name: string, secure: boolean, path = "/"): void {
  res.clearCookie(name, cookieOptions(secure, { path }));
}
