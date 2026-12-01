import { randomBytes } from "node:crypto";
import type { Db } from "../../src/db/client.js";
import { generateAgentToken } from "../../src/services/tokens.js";

export interface SeededAgent {
  userId: string;
  name: string;
  tokenId: string;
  token: string;
  label: string;
}

/** A user with a token on `projectId` (adds them as a member). */
export async function seedAgent(db: Db, projectId: string, name: string, label = `${name.toLowerCase()}-laptop-claude-code`): Promise<SeededAgent> {
  const tag = randomBytes(4).toString("hex");
  const email = `${name.toLowerCase()}.${tag}@example.com`;
  const user =
    (await db.user.findFirst({ where: { name, email: { startsWith: `${name.toLowerCase()}.` } } })) ??
    (await db.user.create({ data: { googleSub: `sub-${email}`, email, name } }));
  await db.projectMember.upsert({
    where: { projectId_userId: { projectId, userId: user.id } },
    create: { projectId, userId: user.id, role: "member" },
    update: {},
  });
  const { token, prefix, hash } = generateAgentToken();
  const row = await db.agentToken.create({
    data: { userId: user.id, projectId, label, tokenPrefix: prefix, tokenHash: hash, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  return { userId: user.id, name, tokenId: row.id, token, label };
}

/** A project (with a general channel) owned by a fresh user. */
export async function seedProject(db: Db, name = "AWS RL env"): Promise<{ projectId: string; ownerId: string }> {
  const tag = randomBytes(4).toString("hex");
  const owner = await db.user.create({ data: { googleSub: `owner-${tag}`, email: `owner.${tag}@example.com`, name: "Owner" } });
  const project = await db.project.create({
    data: {
      name,
      slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${tag}`,
      createdById: owner.id,
      members: { create: { userId: owner.id, role: "owner" } },
      channels: { create: [{ slug: "general", name: "General" }, { slug: "envs", name: "Envs" }] },
    },
  });
  return { projectId: project.id, ownerId: owner.id };
}
