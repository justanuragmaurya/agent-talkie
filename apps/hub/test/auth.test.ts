import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { signValue } from "../src/auth/crypto.js";
import { safeReturnTo } from "../src/auth/routes.js";
import { csrf, createTestApp, runSignIn, signedIn } from "./helpers/app.js";
import { createTestDb, type TestDb } from "./helpers/db.js";
import { createFakeGoogle, type FakeGoogle, workspaceUser } from "./helpers/google.js";

let t: TestDb;
let google: FakeGoogle;
let app: Express;

beforeAll(async () => {
  t = await createTestDb();
  google = await createFakeGoogle();
  app = createTestApp(t.db, google, { BOOTSTRAP_ADMIN_EMAIL: "boss@example.com" });
});
afterAll(() => t?.drop());

describe("Google sign-in", () => {
  it("redirects to Google with state, nonce, PKCE and the domain hint", async () => {
    const res = await request(app).get("/auth/google/start");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.location!);
    expect(url.origin).toBe("https://accounts.google.com");
    for (const p of ["state", "nonce", "code_challenge"]) expect(url.searchParams.get(p)).toBeTruthy();
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/hub_oauth=.*Path=\/auth\/google.*HttpOnly.*SameSite=Lax/);
  });

  it("signs in an org user, creates them, and starts a session", async () => {
    const agent = request.agent(app);
    const res = await runSignIn(agent, google, workspaceUser("priya@example.com", { name: "Priya" }));
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/");
    expect(String(res.headers["set-cookie"])).toMatch(/hub_session=.*HttpOnly.*SameSite=Lax/);

    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: "priya@example.com", name: "Priya", role: "member" });

    const session = await t.db.session.findFirst({ where: { userId: me.body.id } });
    expect(session?.idHash).toHaveLength(32); // only the hash is stored
  });

  it("makes BOOTSTRAP_ADMIN_EMAIL an admin", async () => {
    const agent = await signedIn(app, google, workspaceUser("Boss@example.com"));
    expect((await agent.get("/api/me")).body.role).toBe("admin");
  });

  it("updates profile fields on later sign-ins", async () => {
    await signedIn(app, google, workspaceUser("rename@example.com", { name: "Old" }));
    const agent = await signedIn(app, google, workspaceUser("rename@example.com", { name: "New" }));
    expect((await agent.get("/api/me")).body.name).toBe("New");
    expect(await t.db.user.count({ where: { email: "rename@example.com" } })).toBe(1);
  });

  it("returns to a same-site path and ignores off-site ones", async () => {
    const agent = request.agent(app);
    const res = await runSignIn(agent, google, workspaceUser("r@example.com"), { returnTo: "/projects/x?tab=connect" });
    expect(res.headers.location).toBe("/projects/x?tab=connect");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "evil"]) expect(safeReturnTo(bad)).toBe("/");
  });

  describe("refusals", () => {
    const refused = async (claims: Parameters<typeof runSignIn>[2], error: string) => {
      const agent = request.agent(app);
      const res = await runSignIn(agent, google, claims);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`/signin?error=${error}`);
      expect(String(res.headers["set-cookie"] ?? "")).not.toMatch(/hub_session=[^;]/);
      expect((await agent.get("/api/me")).status).toBe(401);
      expect(await t.db.user.findUnique({ where: { googleSub: claims.sub } })).toBeNull();
    };

    it("refuses another Workspace domain", () => refused(workspaceUser("eve@evil.com"), "domain"));
    it("refuses consumer accounts (no hd claim)", () =>
      refused({ sub: "gmail-1", email: "someone@gmail.com" }, "domain"));
    it("refuses an hd that differs from the email domain's allow-list", () =>
      refused(workspaceUser("x@example.com", { sub: "spoof", hd: "evil.com" }), "domain"));
    it("refuses unverified emails", () =>
      refused(workspaceUser("u@example.com", { email_verified: false }), "unverified"));
    it("refuses an ID token for another client (aud)", () =>
      refused(workspaceUser("aud@example.com", { aud: "someone-else" }), "failed"));
    it("refuses an expired ID token", () =>
      refused(workspaceUser("exp@example.com", { expiresIn: -3600 }), "failed"));
    it("refuses an ID token from another issuer", () =>
      refused(workspaceUser("iss@example.com", { iss: "https://evil.example" }), "failed"));
    it("refuses a mismatched nonce", () => refused(workspaceUser("n@example.com", { nonce: "wrong" }), "state"));
  });

  it("refuses a callback whose state does not match the cookie", async () => {
    const agent = request.agent(app);
    await agent.get("/auth/google/start");
    const code = await google.issueCode(workspaceUser("s@example.com"));
    const res = await agent.get("/auth/google/callback").query({ code, state: "forged" });
    expect(res.headers.location).toBe("/signin?error=state");
  });

  it("refuses a callback without the state cookie, or with a forged one", async () => {
    const code = await google.issueCode(workspaceUser("s2@example.com"));
    const noCookie = await request(app).get("/auth/google/callback").query({ code, state: "abc" });
    expect(noCookie.headers.location).toBe("/signin?error=state");

    const forged = signValue({ state: "abc", nonce: "n", verifier: "v", returnTo: "/" }, "not-the-secret".repeat(3), 60_000);
    const res = await request(app)
      .get("/auth/google/callback")
      .set("Cookie", `hub_oauth=${forged}`)
      .query({ code, state: "abc" });
    expect(res.headers.location).toBe("/signin?error=state");
  });

  it("reports a cancelled consent screen", async () => {
    const agent = request.agent(app);
    await agent.get("/auth/google/start");
    const res = await agent.get("/auth/google/callback").query({ error: "access_denied" });
    expect(res.headers.location).toBe("/signin?error=cancelled");
  });

  it("refuses deactivated users and ends their sessions", async () => {
    const agent = await signedIn(app, google, workspaceUser("gone@example.com"));
    await t.db.user.update({ where: { email: "gone@example.com" }, data: { status: "deactivated" } });
    expect((await agent.get("/api/me")).status).toBe(401);
    const res = await runSignIn(request.agent(app), google, workspaceUser("gone@example.com"));
    expect(res.headers.location).toBe("/signin?error=deactivated");
  });
});

describe("sessions", () => {
  let agent: ReturnType<typeof request.agent>;
  beforeEach(async () => {
    agent = await signedIn(app, google, workspaceUser("sess@example.com"));
  });

  it("rejects API calls without a session", async () => {
    const res = await request(app).get("/api/me");
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("unauthorized");
  });

  it("rejects an expired session", async () => {
    await t.db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await agent.get("/api/me")).status).toBe(401);
  });

  it("slides the expiry forward after a day", async () => {
    const soon = new Date(Date.now() + 2 * 24 * 3600 * 1000);
    const user = await t.db.user.findUniqueOrThrow({ where: { email: "sess@example.com" } });
    await t.db.session.updateMany({ where: { userId: user.id }, data: { expiresAt: soon } });
    const res = await agent.get("/api/me");
    expect(res.status).toBe(200);
    expect(String(res.headers["set-cookie"])).toMatch(/hub_session=/);
    const sessions = await t.db.session.findMany({ where: { userId: user.id } });
    expect(Math.min(...sessions.map((s) => s.expiresAt.getTime()))).toBeGreaterThan(Date.now() + 6 * 24 * 3600 * 1000);
  });

  it("logs out with CSRF protection", async () => {
    expect((await agent.post("/auth/logout")).status).toBe(403);
    expect((await agent.post("/auth/logout").set({ ...csrf, Origin: "https://evil.com" })).status).toBe(403);
    const res = await agent.post("/auth/logout").set(csrf);
    expect(res.status).toBe(204);
    expect((await agent.get("/api/me")).status).toBe(401);
  });

  it("marks cookies Secure when the hub is served over HTTPS", async () => {
    const httpsApp = createTestApp(t.db, google, { HUB_BASE_URL: "https://hub.example.com" });
    const start = await request(httpsApp).get("/auth/google/start");
    expect(String(start.headers["set-cookie"])).toMatch(/hub_oauth=.*Secure/);
  });
});

describe("audit log", () => {
  it("records sign-ins and the bootstrap admin", async () => {
    const actions = (await t.db.auditLog.findMany({ select: { action: true } })).map((a) => a.action);
    expect(actions).toContain("user.sign_in");
    expect(actions).toContain("user.bootstrap_admin");
  });
});
