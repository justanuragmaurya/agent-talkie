import { type Response, Router } from "express";
import type { SignInError } from "@repo/shared";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { Logger } from "../logger.js";
import { signInWithGoogle } from "../services/users.js";
import { OAUTH_COOKIE, SESSION_COOKIE, clearCookie, cookieOptions, readCookie } from "./cookies.js";
import { randomToken, safeEqual, signValue, verifySignedValue } from "./crypto.js";
import { type GoogleAuth, checkIdentity } from "./google.js";
import { csrfProtection } from "./middleware.js";
import { createSession, destroySession } from "./sessions.js";

const OAUTH_COOKIE_TTL_MS = 10 * 60 * 1000;
const OAUTH_COOKIE_PATH = "/auth/google";

interface OAuthState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
}

/** Only same-site relative paths; anything else becomes "/". */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value.slice(0, 500);
}

export interface AuthRouterDeps {
  config: Config;
  db: Db;
  google: GoogleAuth;
  logger: Logger;
  sessionSecret: string;
  allowedDomains: readonly string[];
}

export function authRouter({ config, db, google, logger, sessionSecret, allowedDomains }: AuthRouterDeps): Router {
  const router = Router();
  const secure = config.HUB_BASE_URL.startsWith("https:");

  const failTo = (res: Response, error: SignInError) => {
    clearCookie(res, OAUTH_COOKIE, secure, OAUTH_COOKIE_PATH);
    res.redirect(302, `/signin?error=${error}`);
  };

  // Step 1: generate state, nonce and PKCE verifier; remember them in a
  // short-lived signed cookie; send the browser to Google.
  router.get("/auth/google/start", async (req, res) => {
    const { codeVerifier, codeChallenge } = await google.pkce();
    const data: OAuthState = {
      state: randomToken(16),
      nonce: randomToken(16),
      verifier: codeVerifier,
      returnTo: safeReturnTo(req.query.returnTo),
    };
    res.cookie(
      OAUTH_COOKIE,
      signValue(data, sessionSecret, OAUTH_COOKIE_TTL_MS),
      cookieOptions(secure, { path: OAUTH_COOKIE_PATH, maxAge: OAUTH_COOKIE_TTL_MS }),
    );
    res.redirect(302, google.authUrl({ state: data.state, nonce: data.nonce, codeChallenge }));
  });

  // Step 2-4: check state, exchange the code, verify the ID token, enforce
  // the domain, upsert the user and start a session.
  router.get("/auth/google/callback", async (req, res) => {
    const saved = verifySignedValue<OAuthState>(readCookie(req, OAUTH_COOKIE), sessionSecret);
    if (typeof req.query.error === "string") return failTo(res, "cancelled");
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (!saved || !code || !safeEqual(state, saved.state)) return failTo(res, "state");

    let identity;
    try {
      identity = await google.exchangeCode(code, saved.verifier);
    } catch (err) {
      logger.warn({ err }, "Google code exchange or ID token verification failed");
      return failTo(res, "failed");
    }

    const rejection = checkIdentity(identity, { nonce: saved.nonce, allowedDomains });
    if (rejection) {
      logger.info({ reason: rejection, hd: identity.hd }, "sign-in refused");
      return failTo(res, rejection);
    }

    const result = await signInWithGoogle(db, identity, { bootstrapAdminEmail: config.BOOTSTRAP_ADMIN_EMAIL });
    if (!result.ok) {
      logger.warn({ reason: result.reason }, "sign-in refused");
      return failTo(res, result.reason === "deactivated" ? "deactivated" : "failed");
    }

    const session = await createSession(db, result.user.id);
    clearCookie(res, OAUTH_COOKIE, secure, OAUTH_COOKIE_PATH);
    res.cookie(SESSION_COOKIE, session.value, cookieOptions(secure, { expires: session.expiresAt }));
    res.redirect(302, saved.returnTo);
  });

  router.post("/auth/logout", csrfProtection(config.HUB_BASE_URL), async (req, res) => {
    const value = readCookie(req, SESSION_COOKIE);
    if (value) await destroySession(db, value);
    clearCookie(res, SESSION_COOKIE, secure);
    res.status(204).end();
  });

  return router;
}
