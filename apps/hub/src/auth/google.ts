import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";

/** The claims we use from a verified Google ID token. */
export interface GoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
  /** Workspace domain; absent for consumer accounts. */
  hd: string | null;
  nonce: string | null;
}

export interface GoogleAuth {
  /** URL of Google's consent page for the authorization code flow with PKCE. */
  authUrl(params: { state: string; nonce: string; codeChallenge: string }): string;
  /**
   * Exchange the code, then verify the ID token's signature, issuer,
   * audience and expiry with google-auth-library.
   */
  exchangeCode(code: string, codeVerifier: string): Promise<GoogleIdentity>;
  /** A PKCE verifier and its S256 challenge. */
  pkce(): Promise<{ codeVerifier: string; codeChallenge: string }>;
}

export interface GoogleAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Passed as `hd` to pre-select the account picker. Not enforcement. */
  hostedDomain?: string;
}

export function createGoogleAuth(cfg: GoogleAuthConfig, client?: OAuth2Client): GoogleAuth {
  const oauth = client ?? new OAuth2Client({ clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri });
  return {
    authUrl({ state, nonce, codeChallenge }) {
      return oauth.generateAuthUrl({
        response_type: "code",
        scope: ["openid", "email", "profile"],
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
        prompt: "select_account",
        ...(cfg.hostedDomain ? { hd: cfg.hostedDomain } : {}),
      });
    },
    async exchangeCode(code, codeVerifier) {
      const { tokens } = await oauth.getToken({ code, codeVerifier, redirect_uri: cfg.redirectUri });
      if (!tokens.id_token) throw new Error("Google did not return an ID token");
      const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: cfg.clientId });
      const p = ticket.getPayload();
      if (!p?.sub || !p.email) throw new Error("ID token is missing sub or email");
      return {
        sub: p.sub,
        email: p.email,
        emailVerified: p.email_verified === true,
        name: p.name ?? p.email,
        picture: p.picture ?? null,
        hd: p.hd ?? null,
        nonce: p.nonce ?? null,
      };
    },
    async pkce() {
      const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
      if (!codeChallenge) throw new Error("PKCE challenge was not generated");
      return { codeVerifier, codeChallenge };
    },
  };
}

export type IdentityRejection = "state" | "unverified" | "domain";

/**
 * The checks google-auth-library does not do for us (plan 7.2): nonce,
 * verified email, and the Workspace domain allow-list. The `hd` claim is
 * the real enforcement; the `hd` URL parameter only steers the picker.
 */
export function checkIdentity(
  id: GoogleIdentity,
  expected: { nonce: string; allowedDomains: readonly string[] },
): IdentityRejection | null {
  if (id.nonce === null || id.nonce !== expected.nonce) return "state";
  if (!id.emailVerified) return "unverified";
  if (!id.hd || !expected.allowedDomains.includes(id.hd.toLowerCase())) return "domain";
  return null;
}
