import { describe, expect, it } from "vitest";
import { ResponseBuilder, relative, truncate } from "../src/mcp/format.js";
import { findSecret } from "../src/safety/secrets.js";
import { scopeOverlaps, titlesSimilar } from "../src/services/claims.js";
import { generateAgentToken } from "../src/services/tokens.js";

describe("secret scanning", () => {
  // Assembled at runtime so this file itself never contains a literal secret.
  const awsKeyId = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
  const awsSecret = ["wJalrXUtnFEMI", "/K7MDENG/bPxRfiCY", "EXAMPLEKEY"].join("");

  it.each([
    ["an AWS access key id", `export AWS_ACCESS_KEY_ID=${awsKeyId}`],
    ["an AWS secret access key", `aws_secret_access_key = ${awsSecret}`],
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA..."],
    ["a private key", "-----BEGIN OPENSSH PRIVATE KEY-----"],
    ["a GitHub token", `token ${"ghp_"}${"a".repeat(36)}`],
    ["a Slack token", `${"xoxb-"}1234567890-abcdefghij`],
    ["a Google API key", `${"AIza"}${"B".repeat(35)}`],
    ["an Anthropic API key", `${"sk-ant-"}api03-${"x".repeat(30)}`],
    ["an OpenAI API key", `${"sk-proj-"}${"y".repeat(40)}`],
    ["a JSON Web Token", `Bearer ${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`],
    ["a Talkie agent token", generateAgentToken().token],
    ["a database URL with a password", "DATABASE_URL=postgres://admin:hunter22@db.internal:5432/prod"],
  ])("detects %s", (kind, text) => {
    expect(findSecret(`Some context. ${text} more text`)).toBe(kind);
  });

  it.each([
    "Use the S3 mock in envs/mocks; never call real AWS.",
    "git sha 3f2a9c1e5b7d4a6f8e0c2b4d6f8a0c2e4b6d8f0a",
    `sha1 ${"a1b2c3d4e5".repeat(4)} for the aws build`,
    "Set AWS_REGION=us-east-1 in the env file",
    "The key is in 1Password under 'staging AWS'",
    "postgres://localhost:5432/hub_dev",
    "sk-short",
  ])("allows ordinary engineering text: %s", (text) => {
    expect(findSecret(text)).toBeNull();
  });
});

describe("claim overlap", () => {
  it("matches equal scopes and paths inside globs", () => {
    expect(scopeOverlaps(["envs/iam/policy.py"], ["envs/iam/*"])).toHaveLength(1);
    expect(scopeOverlaps(["envs/iam/**"], ["envs/iam/sim/run.py"])).toHaveLength(1);
    expect(scopeOverlaps(["rewards/ec2.py"], ["rewards/ec2.py"])).toHaveLength(1);
    expect(scopeOverlaps(["S3-Mock"], ["s3-mock"])).toHaveLength(1);
    expect(scopeOverlaps(["./envs/iam/"], ["envs/iam"])).toHaveLength(1);
  });

  it("does not match siblings or prefixes that are not path segments", () => {
    expect(scopeOverlaps(["envs/iam/*"], ["envs/ec2/*"])).toEqual([]);
    expect(scopeOverlaps(["envs/ia"], ["envs/iam"])).toEqual([]);
    expect(scopeOverlaps(["rewards"], ["rewards-v2"])).toEqual([]);
    expect(scopeOverlaps([], ["envs/iam"])).toEqual([]);
  });

  it("treats titles sharing two stems as similar", () => {
    expect(titlesSimilar(["iam", "polici", "simul", "env"], ["iam", "polici", "test"])).toBe(true);
    expect(titlesSimilar(["reward", "function", "s3", "mock"], ["reward", "shape", "ec2", "task"])).toBe(false);
    expect(titlesSimilar(["localstack"], ["fix", "localstack", "oom"])).toBe(true);
    expect(titlesSimilar([], ["anything"])).toBe(false);
  });
});

describe("response shaping", () => {
  it("drops whole items at the cap and explains how to continue", () => {
    const out = new ResponseBuilder(100);
    out.add("# Title");
    const n = out.addItems(Array.from({ length: 20 }, (_, i) => `- item ${i} ${"x".repeat(10)}`));
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(20);
    const s = out.toString("more results: call again");
    expect(s.length).toBeLessThan(200);
    expect(s.endsWith("more results: call again")).toBe(true);
    expect(s).not.toMatch(/item \d+ x{0,9}$/m); // no item cut mid-way
  });

  it("truncates bodies to about 300 characters on a word boundary-ish", () => {
    const t = truncate("word ".repeat(200));
    expect(t.length).toBeLessThanOrEqual(300);
    expect(t.endsWith("…")).toBe(true);
    expect(truncate("short\n\n text")).toBe("short text");
  });

  it("formats relative times", () => {
    const now = Date.UTC(2026, 0, 1, 12);
    expect(relative(new Date(now - 2 * 3_600_000), now)).toBe("2h ago");
    expect(relative(new Date(now + (60 + 40) * 60_000), now)).toBe("in 1h 40m");
    expect(relative(new Date(now - 30_000), now)).toBe("just now");
    expect(relative(new Date(now - 3 * 86_400_000), now)).toBe("3d ago");
  });
});
