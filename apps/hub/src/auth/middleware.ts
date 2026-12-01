import type { NextFunction, Request, RequestHandler, Response } from "express";
import { CSRF_HEADER } from "@repo/shared";
import type { Db } from "../db/client.js";
import { forbidden, unauthorized } from "../errors.js";
import type { User } from "../generated/prisma/client.js";
import { SESSION_COOKIE, cookieOptions, readCookie } from "./cookies.js";
import { lookupSession } from "./sessions.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by `loadSession` when the request carries a valid session cookie. */
      user?: User;
    }
  }
}

/** Attach `req.user` from the session cookie, if any, and slide its expiry. */
export function loadSession(db: Db, secureCookies: boolean): RequestHandler {
  return async (req, res, next) => {
    const value = readCookie(req, SESSION_COOKIE);
    if (value) {
      const found = await lookupSession(db, value);
      if (found) {
        req.user = found.user;
        if (found.renewedUntil) {
          res.cookie(SESSION_COOKIE, value, cookieOptions(secureCookies, { expires: found.renewedUntil }));
        }
      }
    }
    next();
  };
}

export function requireUser(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(unauthorized());
  next();
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Mutating requests must carry the X-Hub-CSRF header and come from our own
 * origin (plan 7.2 step 5). A cross-site page cannot set a custom header
 * without a CORS preflight, which the hub never approves.
 */
export function csrfProtection(allowedOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (!req.get(CSRF_HEADER)) return next(forbidden(`Missing ${CSRF_HEADER} header`));
    const origin = req.get("Origin");
    if (origin !== allowedOrigin) return next(forbidden("Cross-origin request refused"));
    next();
  };
}
