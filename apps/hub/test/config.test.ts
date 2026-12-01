import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const minimal = {
  HUB_BASE_URL: "https://hub.example.com/",
  DATABASE_URL: "postgres://x",
  GOOGLE_CLIENT_ID: "id",
  GOOGLE_CLIENT_SECRET: "secret",
  ALLOWED_GOOGLE_DOMAINS: "example.com",
  SESSION_SECRET: "s".repeat(32),
};

describe("loadConfig", () => {
  it("applies defaults and derives host and MCP URL", () => {
    const c = loadConfig(minimal);
    expect(c.PORT).toBe(3000);
    expect(c.TOKEN_TTL_DAYS).toBe(90);
    expect(c.HUB_BASE_URL).toBe("https://hub.example.com");
    expect(c.hubHost).toBe("hub.example.com");
    expect(c.mcpUrl).toBe("https://hub.example.com/mcp");
    expect(c.googleRedirectUri).toBe("https://hub.example.com/auth/google/callback");
  });

  it("splits and normalises allowed domains", () => {
    const c = loadConfig({ ...minimal, ALLOWED_GOOGLE_DOMAINS: " Example.com, other.org ,," });
    expect(c.ALLOWED_GOOGLE_DOMAINS).toEqual(["example.com", "other.org"]);
  });

  it("treats empty strings as unset", () => {
    const c = loadConfig({ ...minimal, PORT: "", BOOTSTRAP_ADMIN_EMAIL: "" });
    expect(c.PORT).toBe(3000);
    expect(c.BOOTSTRAP_ADMIN_EMAIL).toBeUndefined();
  });

  it("rejects missing or invalid required values with a readable error", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/HUB_BASE_URL/);
    expect(() => loadConfig({ ...minimal, HUB_BASE_URL: "not a url" })).toThrow(ConfigError);
  });

  it("requires the sign-in settings", () => {
    expect(() => loadConfig({ ...minimal, GOOGLE_CLIENT_ID: "" })).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() => loadConfig({ ...minimal, ALLOWED_GOOGLE_DOMAINS: " , " })).toThrow(/ALLOWED_GOOGLE_DOMAINS/);
    expect(() => loadConfig({ ...minimal, SESSION_SECRET: "too-short" })).toThrow(/openssl rand -hex 32/);
  });
});
