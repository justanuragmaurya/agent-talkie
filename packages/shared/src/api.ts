import * as z from "zod/v4";
import { ProjectRole, UserRole } from "./enums.js";

// Request and response shapes for the REST API (plan section 9).
// Dates travel as ISO 8601 strings.

const isoDate = z.iso.datetime({ offset: true });

export const Slug = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens");

// ---------------------------------------------------------------- me

export const Me = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  role: UserRole,
});
export type Me = z.infer<typeof Me>;

// ---------------------------------------------------------------- projects

export const ProjectSummary = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  /** Caller's role; null when an org admin views a project they are not in. */
  myRole: ProjectRole.nullable(),
  /** True when the caller may manage members, settings and others' tokens. */
  canManage: z.boolean(),
  memberCount: z.number().int(),
  createdAt: isoDate,
  archivedAt: isoDate.nullable(),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const CreateProjectInput = z.object({
  name: z.string().trim().min(1).max(100),
  slug: Slug.optional(),
  description: z.string().trim().max(1000).optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(1000),
  })
  .partial();
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

// ---------------------------------------------------------------- members

export const Member = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
  role: ProjectRole,
});
export type Member = z.infer<typeof Member>;

export const AddMemberInput = z.object({
  email: z.email(),
  role: ProjectRole.default("member"),
});
export type AddMemberInput = z.input<typeof AddMemberInput>;

// ---------------------------------------------------------------- agent tokens

export const TokenStatus = z.enum(["active", "expired", "revoked"]);
export type TokenStatus = z.infer<typeof TokenStatus>;

export const AgentTokenInfo = z.object({
  id: z.uuid(),
  label: z.string(),
  prefix: z.string(),
  userId: z.uuid(),
  userName: z.string(),
  createdAt: isoDate,
  expiresAt: isoDate,
  lastUsedAt: isoDate.nullable(),
  revokedAt: isoDate.nullable(),
  status: TokenStatus,
});
export type AgentTokenInfo = z.infer<typeof AgentTokenInfo>;

export const CreatedAgentToken = AgentTokenInfo.extend({
  /** The full token. Returned once, at creation. */
  token: z.string(),
});
export type CreatedAgentToken = z.infer<typeof CreatedAgentToken>;

export const TOKEN_MAX_TTL_DAYS = 365;

export const CreateTokenInput = z.object({
  label: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("Names the agent and machine, e.g. priya-laptop-claude-code"),
  ttlDays: z.number().int().min(1).max(TOKEN_MAX_TTL_DAYS).optional(),
});
export type CreateTokenInput = z.infer<typeof CreateTokenInput>;

// ---------------------------------------------------------------- errors

export const ApiErrorBody = z.object({
  error: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

/** Values of ?error= on /signin after a failed Google sign-in. */
export const SignInError = z.enum(["domain", "unverified", "deactivated", "state", "cancelled", "failed"]);
export type SignInError = z.infer<typeof SignInError>;

/** Header every mutating REST request must carry (plan 7.2). */
export const CSRF_HEADER = "X-Hub-CSRF";

// ---------------------------------------------------------------- channels

export const Channel = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  createdAt: isoDate,
});
export type Channel = z.infer<typeof Channel>;

export const CreateChannelInput = z.object({
  slug: z
    .string()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens"),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).optional(),
});
export type CreateChannelInput = z.infer<typeof CreateChannelInput>;
