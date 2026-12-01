import { randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { SignJWT, exportSPKI, generateKeyPair } from "jose";
import { createGoogleAuth, type GoogleAuth } from "../../src/auth/google.js";

export const CLIENT_ID = "test-client.apps.googleusercontent.com";
const KID = "test-key";

export interface IdClaims {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  hd?: string;
  nonce?: string;
  aud?: string;
  iss?: string;
  /** Seconds from now; negative for an expired token. */
  expiresIn?: number;
}

/**
 * A real OAuth2Client whose two network calls are replaced: the code
 * exchange returns ID tokens we sign, and the certificate fetch returns our
 * public key. Signature, issuer, audience and expiry checks are the
 * library's own.
 */
export async function createFakeGoogle() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const pem = await exportSPKI(publicKey);
  const codes = new Map<string, string>();
  const oauth = new OAuth2Client({ clientId: CLIENT_ID, clientSecret: "secret" });

  oauth.getToken = (async (opts: { code: string }) => {
    const idToken = codes.get(opts.code);
    if (!idToken) throw new Error("invalid_grant");
    codes.delete(opts.code);
    return { tokens: { id_token: idToken }, res: null };
  }) as unknown as OAuth2Client["getToken"];
  oauth.getFederatedSignonCertsAsync = (async () => ({
    certs: { [KID]: pem },
    format: "PEM",
  })) as unknown as OAuth2Client["getFederatedSignonCertsAsync"];

  async function signIdToken(c: IdClaims): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const { aud, iss, expiresIn, ...claims } = c;
    return new SignJWT({ email_verified: true, name: c.email.split("@")[0], ...claims })
      .setProtectedHeader({ alg: "RS256", kid: KID, typ: "JWT" })
      .setIssuer(iss ?? "https://accounts.google.com")
      .setAudience(aud ?? CLIENT_ID)
      .setIssuedAt(now - 10)
      .setExpirationTime(now + (expiresIn ?? 3600))
      .sign(privateKey);
  }

  const google: GoogleAuth = createGoogleAuth(
    { clientId: CLIENT_ID, clientSecret: "secret", redirectUri: "http://localhost:3000/auth/google/callback" },
    oauth,
  );

  return {
    google,
    /** Register an authorization code that exchanges for an ID token with these claims. */
    async issueCode(claims: IdClaims): Promise<string> {
      const code = randomBytes(8).toString("hex");
      codes.set(code, await signIdToken(claims));
      return code;
    },
  };
}

export type FakeGoogle = Awaited<ReturnType<typeof createFakeGoogle>>;

/** Claims for a Workspace user; `hd` comes from the email's domain. */
export function workspaceUser(email: string, extra: Partial<IdClaims> = {}): IdClaims {
  return { sub: `sub-${email}`, email, hd: email.split("@")[1], ...extra };
}
