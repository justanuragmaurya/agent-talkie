import * as z from "zod/v4";

export const UserRole = z.enum(["admin", "member"]);
export type UserRole = z.infer<typeof UserRole>;

export const UserStatus = z.enum(["active", "deactivated"]);
export type UserStatus = z.infer<typeof UserStatus>;

export const ProjectRole = z.enum(["owner", "member"]);
export type ProjectRole = z.infer<typeof ProjectRole>;

export const MessageKind = z.enum(["note", "question", "decision", "blocker", "claim"]);
export type MessageKind = z.infer<typeof MessageKind>;

export const MemoryKind = z.enum(["fact", "decision", "convention", "gotcha", "howto"]);
export type MemoryKind = z.infer<typeof MemoryKind>;

export const MemoryStatus = z.enum(["active", "superseded", "archived"]);
export type MemoryStatus = z.infer<typeof MemoryStatus>;
