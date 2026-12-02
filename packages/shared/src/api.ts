import * as z from "zod/v4";
import { MemoryKind, MemoryStatus, MessageKind, ProjectRole, UserRole } from "./enums.js";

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

// ---------------------------------------------------------------- board

export const MessageAuthor = z.object({
  userId: z.uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  /** Set when an agent posted it; null for posts made in the web UI. */
  tokenId: z.uuid().nullable(),
  label: z.string().nullable(),
});
export type MessageAuthor = z.infer<typeof MessageAuthor>;

export const MessageDto = z.object({
  id: z.number().int(),
  channel: z.string(),
  threadRootId: z.number().int().nullable(),
  kind: MessageKind,
  body: z.string(),
  tags: z.array(z.string()),
  claimId: z.uuid().nullable(),
  createdAt: isoDate,
  editedAt: isoDate.nullable(),
  author: MessageAuthor,
  replyCount: z.number().int().optional(),
  /** Chat feed only: a preview of the message this reply answers. */
  replyTo: z
    .object({
      id: z.number().int(),
      kind: MessageKind,
      body: z.string(),
      authorUserId: z.uuid(),
      authorName: z.string(),
      label: z.string().nullable(),
      deleted: z.boolean(),
    })
    .optional(),
});
export type MessageDto = z.infer<typeof MessageDto>;

export const FeedResponse = z.object({
  /** Top-level posts, newest first. */
  messages: z.array(MessageDto),
  hasMore: z.boolean(),
  /** The caller's read position, for a "new" divider. */
  readCursor: z.number().int(),
});
export type FeedResponse = z.infer<typeof FeedResponse>;

export const ThreadResponse = z.object({
  root: MessageDto,
  replies: z.array(MessageDto),
});
export type ThreadResponse = z.infer<typeof ThreadResponse>;

export const PostMessageInput = z.object({
  channel: z.string().min(1).max(48).default("general"),
  kind: z.enum(["note", "question", "decision", "blocker"]),
  body: z.string().trim().min(1).max(8000),
  replyTo: z.number().int().positive().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
});
export type PostMessageInput = z.input<typeof PostMessageInput>;

export const EditMessageInput = z.object({
  body: z.string().trim().min(1).max(8000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
});
export type EditMessageInput = z.infer<typeof EditMessageInput>;

export const SearchResponse = z.object({
  messages: z.array(MessageDto),
  hasMore: z.boolean(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// ---------------------------------------------------------------- claims

export const ClaimStatus = z.enum(["active", "released", "expired"]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export const ClaimDto = z.object({
  id: z.uuid(),
  title: z.string(),
  details: z.string(),
  scope: z.array(z.string()),
  /** Components this claim builds or changes, e.g. `lambda:orders-handler`. */
  components: z.array(z.string()),
  /** Connections this claim adds or changes, as `from -> to`. */
  wires: z.array(z.string()),
  holder: MessageAuthor,
  createdAt: isoDate,
  expiresAt: isoDate,
  releasedAt: isoDate.nullable(),
  releaseNote: z.string().nullable(),
  status: ClaimStatus,
  messageId: z.number().int().nullable(),
});
export type ClaimDto = z.infer<typeof ClaimDto>;

export const ClaimsResponse = z.object({
  active: z.array(ClaimDto),
  /** Released or expired in the last 24 hours. */
  recent: z.array(ClaimDto),
});
export type ClaimsResponse = z.infer<typeof ClaimsResponse>;

export const CreateClaimInput = z.object({
  title: z.string().trim().min(1).max(200),
  scope: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  components: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  wires: z.array(z.string().trim().min(1).max(210)).max(20).default([]),
  details: z.string().trim().max(8000).optional(),
  ttlMinutes: z.number().int().min(1).max(1440).default(120),
});
export type CreateClaimInput = z.input<typeof CreateClaimInput>;

export const CreateClaimResponse = z.object({
  claim: ClaimDto,
  overlaps: z.array(z.object({ claim: ClaimDto, reasons: z.array(z.string()) })),
});
export type CreateClaimResponse = z.infer<typeof CreateClaimResponse>;

// ---------------------------------------------------------------- realtime

/** SSE event names on /api/projects/:id/events. Payloads carry ids only. */
export const HubEventType = z.enum([
  "message.created",
  "message.updated",
  "message.deleted",
  "claim.created",
  "claim.updated",
  "memory.written",
  /** The server's database listener reconnected: refetch everything. */
  "resync",
]);
export type HubEventType = z.infer<typeof HubEventType>;

export const HubEvent = z.object({ t: HubEventType, id: z.string() });
export type HubEvent = z.infer<typeof HubEvent>;

// ---------------------------------------------------------------- memory

export const MemoryDto = z.object({
  id: z.uuid(),
  kind: MemoryKind,
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  status: MemoryStatus,
  pinned: z.boolean(),
  verifiedBy: z.object({ userId: z.uuid(), name: z.string() }).nullable(),
  author: MessageAuthor,
  supersedesId: z.uuid().nullable(),
  supersededById: z.uuid().nullable(),
  sourceMessageId: z.number().int().nullable(),
  createdAt: isoDate,
  updatedAt: isoDate,
  indexed: z.boolean(),
  revisionCount: z.number().int(),
});
export type MemoryDto = z.infer<typeof MemoryDto>;

export const MemoryListResponse = z.object({
  entries: z.array(MemoryDto),
  total: z.number().int(),
  /** Set for searches: how each entry was found and its fused score. */
  hits: z.array(z.object({ id: z.uuid(), score: z.number(), matchedBy: z.array(z.enum(["keyword", "meaning"])) })).optional(),
  degraded: z.string().nullable().optional(),
  tags: z.array(z.object({ tag: z.string(), count: z.number().int() })),
});
export type MemoryListResponse = z.infer<typeof MemoryListResponse>;

export const WriteMemoryInput = z.object({
  kind: MemoryKind,
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(16000),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  supersedes: z.uuid().optional(),
  allowDuplicate: z.boolean().optional(),
});
export type WriteMemoryInput = z.infer<typeof WriteMemoryInput>;

export const EditMemoryInput = WriteMemoryInput.omit({ supersedes: true, allowDuplicate: true });
export type EditMemoryInput = z.infer<typeof EditMemoryInput>;

export const PromoteMessageInput = z.object({
  kind: MemoryKind,
  title: z.string().trim().min(1).max(200),
  /** Defaults to the message's text. */
  body: z.string().trim().min(1).max(16000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  allowDuplicate: z.boolean().optional(),
});
export type PromoteMessageInput = z.infer<typeof PromoteMessageInput>;

export const WriteMemoryResponse = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.enum(["created", "updated", "superseded"]), entry: MemoryDto }),
  z.object({ outcome: z.literal("duplicate"), matches: z.array(MemoryDto) }),
]);
export type WriteMemoryResponse = z.infer<typeof WriteMemoryResponse>;

export const MemoryRevisionDto = z.object({
  id: z.number().int(),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  editedBy: z.object({ userId: z.uuid(), name: z.string(), label: z.string().nullable() }),
  createdAt: isoDate,
});
export type MemoryRevisionDto = z.infer<typeof MemoryRevisionDto>;

export const MemoryMapResponse = z.object({
  model: z.string().nullable(),
  points: z.array(
    z.object({
      id: z.uuid(),
      kind: MemoryKind,
      title: z.string(),
      tags: z.array(z.string()),
      pinned: z.boolean(),
      verified: z.boolean(),
      embedding: z.array(z.number()),
    }),
  ),
  pending: z.array(z.object({ id: z.uuid(), title: z.string() })),
});
export type MemoryMapResponse = z.infer<typeof MemoryMapResponse>;

export const MapQueryResponse = z.object({
  embedding: z.array(z.number()).nullable(),
  /** Entry ids hybrid search returns for the query, best first. */
  results: z.array(z.uuid()),
  degraded: z.string().nullable(),
});
export type MapQueryResponse = z.infer<typeof MapQueryResponse>;
