import {
  type AddMemberInput,
  type EditMemoryInput,
  MapQueryResponse,
  MemoryDto,
  MemoryListResponse,
  MemoryMapResponse,
  MemoryRevisionDto,
  type PromoteMessageInput,
  type WriteMemoryInput,
  WriteMemoryResponse,
  Channel,
  ClaimDto,
  ClaimsResponse,
  type CreateChannelInput,
  type CreateClaimInput,
  CreateClaimResponse,
  type EditMessageInput,
  FeedResponse,
  MessageDto,
  type PostMessageInput,
  SearchResponse,
  ThreadResponse,
  AgentTokenInfo,
  type CreateProjectInput,
  type CreateTokenInput,
  CreatedAgentToken,
  Me,
  Member,
  ProjectSummary,
  type UpdateProjectInput,
} from "@repo/shared";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as z from "zod/v4";
import { api } from "./api";

export const keys = {
  me: ["me"] as const,
  projects: ["projects"] as const,
  project: (id: string) => ["projects", id] as const,
  members: (id: string) => ["projects", id, "members"] as const,
  tokens: (id: string) => ["projects", id, "tokens"] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api.get("/api/me", Me), retry: false });

export const useProjects = () =>
  useQuery({ queryKey: keys.projects, queryFn: () => api.get("/api/projects", z.array(ProjectSummary)) });

export const useProject = (id: string) =>
  useQuery({ queryKey: keys.project(id), queryFn: () => api.get(`/api/projects/${id}`, ProjectSummary) });

export const useMembers = (id: string) =>
  useQuery({ queryKey: keys.members(id), queryFn: () => api.get(`/api/projects/${id}/members`, z.array(Member)) });

export const useTokens = (id: string) =>
  useQuery({ queryKey: keys.tokens(id), queryFn: () => api.get(`/api/projects/${id}/tokens`, z.array(AgentTokenInfo)) });

export function useCreateProject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateProjectInput) => api.post("/api/projects", ProjectSummary, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
}

export function useUpdateProject(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateProjectInput) => api.patch(`/api/projects/${id}`, ProjectSummary, input),
    onSuccess: (p) => {
      qc.setQueryData(keys.project(id), p);
      void qc.invalidateQueries({ queryKey: keys.projects, exact: true });
    },
  });
}

export function useArchiveProject(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/api/projects/${id}/archive`, ProjectSummary),
    onSuccess: (p) => {
      qc.setQueryData(keys.project(id), p);
      void qc.invalidateQueries({ queryKey: keys.projects, exact: true });
    },
  });
}

export function useAddMember(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AddMemberInput) => api.post(`/api/projects/${id}/members`, Member, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.project(id) }),
  });
}

export function useRemoveMember(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.del(`/api/projects/${id}/members/${userId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.projects }),
  });
}

export function useCreateToken(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTokenInput) => api.post(`/api/projects/${id}/tokens`, CreatedAgentToken, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.tokens(id) }),
  });
}

export function useTokenAction(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tokenId, action }: { tokenId: string; action: "revoke" | "renew" }) =>
      api.post(`/api/tokens/${tokenId}/${action}`, AgentTokenInfo),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.tokens(projectId) }),
  });
}

export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post("/auth/logout", null),
    onSettled: () => {
      qc.clear();
      window.location.assign("/signin");
    },
  });
}

// ---------------------------------------------------------------- board

export interface FeedFilters {
  channel?: string;
  kinds?: string[];
  author?: string;
  source?: "agent" | "human";
}

export const boardKeys = {
  all: (projectId: string) => ["projects", projectId, "board"] as const,
  feed: (projectId: string, f: FeedFilters) => ["projects", projectId, "board", "feed", f] as const,
  thread: (projectId: string, messageId: number) => ["projects", projectId, "board", "thread", messageId] as const,
  search: (projectId: string, q: string) => ["projects", projectId, "board", "search", q] as const,
  channels: (projectId: string) => ["projects", projectId, "channels"] as const,
  claims: (projectId: string) => ["projects", projectId, "claims"] as const,
};

/** Fallback poll for when the live stream is down (plan section 9). */
const FALLBACK_POLL_MS = 30_000;

export const useChannels = (projectId: string) =>
  useQuery({ queryKey: boardKeys.channels(projectId), queryFn: () => api.get(`/api/projects/${projectId}/channels`, z.array(Channel)) });

export function useCreateChannel(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateChannelInput) => api.post(`/api/projects/${projectId}/channels`, Channel, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: boardKeys.channels(projectId) }),
  });
}

export function useFeed(projectId: string, filters: FeedFilters) {
  return useInfiniteQuery({
    queryKey: boardKeys.feed(projectId, filters),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => {
      // Chat view: replies inline with quotes (see ChatView).
      const qs = new URLSearchParams({ limit: "50", replies: "true" });
      if (filters.channel) qs.set("channel", filters.channel);
      if (filters.kinds?.length) qs.set("kinds", filters.kinds.join(","));
      if (filters.author) qs.set("author", filters.author);
      if (filters.source) qs.set("source", filters.source);
      if (pageParam) qs.set("before", String(pageParam));
      return api.get(`/api/projects/${projectId}/messages?${qs}`, FeedResponse);
    },
    getNextPageParam: (last) => (last.hasMore ? last.messages.at(-1)?.id : undefined),
    refetchInterval: FALLBACK_POLL_MS,
  });
}

export const useThread = (projectId: string, messageId: number | null) =>
  useQuery({
    queryKey: boardKeys.thread(projectId, messageId ?? 0),
    queryFn: () => api.get(`/api/messages/${messageId}/thread`, ThreadResponse),
    enabled: messageId !== null,
    refetchInterval: FALLBACK_POLL_MS,
  });

export const useBoardSearch = (projectId: string, q: string) =>
  useQuery({
    queryKey: boardKeys.search(projectId, q),
    queryFn: () => api.get(`/api/projects/${projectId}/search?${new URLSearchParams({ q, limit: "50" })}`, SearchResponse),
    enabled: q.trim().length > 0,
  });

export function usePostMessage(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PostMessageInput) => api.post(`/api/projects/${projectId}/messages`, MessageDto, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: boardKeys.all(projectId) }),
  });
}

export function useEditMessage(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: EditMessageInput & { id: number }) => api.patch(`/api/messages/${id}`, MessageDto, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: boardKeys.all(projectId) }),
  });
}

export function useDeleteMessage(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.del(`/api/messages/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: boardKeys.all(projectId) }),
  });
}

export function useMarkRead(projectId: string) {
  return useMutation({
    mutationFn: (upTo: number) => api.post(`/api/projects/${projectId}/read`, null, { upTo }),
  });
}

// ---------------------------------------------------------------- claims

export const useClaims = (projectId: string) =>
  useQuery({
    queryKey: boardKeys.claims(projectId),
    queryFn: () => api.get(`/api/projects/${projectId}/claims`, ClaimsResponse),
    refetchInterval: FALLBACK_POLL_MS,
  });

export function useCreateClaim(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateClaimInput) => api.post(`/api/projects/${projectId}/claims`, CreateClaimResponse, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: boardKeys.claims(projectId) });
      void qc.invalidateQueries({ queryKey: boardKeys.all(projectId) });
    },
  });
}

export function useClaimAction(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ claimId, action, note }: { claimId: string; action: "release" | "renew"; note?: string }) =>
      api.post(`/api/claims/${claimId}/${action}`, ClaimDto, note ? { note } : {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: boardKeys.claims(projectId) });
      void qc.invalidateQueries({ queryKey: boardKeys.all(projectId) });
    },
  });
}

// ---------------------------------------------------------------- memory

export interface MemoryFilters {
  q?: string;
  kinds?: string[];
  tags?: string[];
  status?: "active" | "superseded" | "archived" | "all";
}

export const memoryKeys = {
  all: (projectId: string) => ["projects", projectId, "memory"] as const,
  list: (projectId: string, f: MemoryFilters) => ["projects", projectId, "memory", "list", f] as const,
  entry: (projectId: string, id: string) => ["projects", projectId, "memory", "entry", id] as const,
  revisions: (projectId: string, id: string) => ["projects", projectId, "memory", "revisions", id] as const,
  map: (projectId: string) => ["projects", projectId, "memory", "map"] as const,
};

export function useMemoryList(projectId: string, f: MemoryFilters) {
  return useQuery({
    queryKey: memoryKeys.list(projectId, f),
    queryFn: () => {
      const qs = new URLSearchParams({ limit: "100" });
      if (f.q) qs.set("q", f.q);
      if (f.kinds?.length) qs.set("kinds", f.kinds.join(","));
      if (f.tags?.length) qs.set("tags", f.tags.join(","));
      if (f.status && !f.q) qs.set("status", f.status);
      return api.get(`/api/projects/${projectId}/memory?${qs}`, MemoryListResponse);
    },
    placeholderData: (prev) => prev,
    refetchInterval: FALLBACK_POLL_MS,
  });
}

export const useMemoryEntry = (projectId: string, id: string | null) =>
  useQuery({
    queryKey: memoryKeys.entry(projectId, id ?? ""),
    queryFn: () => api.get(`/api/memory/${id}`, MemoryDto),
    enabled: id !== null,
  });

export const useMemoryRevisions = (projectId: string, id: string | null, enabled: boolean) =>
  useQuery({
    queryKey: memoryKeys.revisions(projectId, id ?? ""),
    queryFn: () => api.get(`/api/memory/${id}/revisions`, z.array(MemoryRevisionDto)),
    enabled: id !== null && enabled,
  });

export const useMemoryMap = (projectId: string) =>
  useQuery({
    queryKey: memoryKeys.map(projectId),
    queryFn: () => api.get(`/api/projects/${projectId}/memory/map`, MemoryMapResponse),
    staleTime: 60_000,
  });

export function useMapQuery(projectId: string) {
  return useMutation({
    mutationFn: (q: string) => api.post(`/api/projects/${projectId}/memory/map/query`, MapQueryResponse, { q }),
  });
}

export function useWriteMemory(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: WriteMemoryInput | (EditMemoryInput & { entryId: string })) =>
      "entryId" in input
        ? api.patch(`/api/memory/${input.entryId}`, WriteMemoryResponse, { kind: input.kind, title: input.title, body: input.body, tags: input.tags })
        : api.post(`/api/projects/${projectId}/memory`, WriteMemoryResponse, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: memoryKeys.all(projectId) }),
  });
}

export function usePromoteMessage(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, ...input }: PromoteMessageInput & { messageId: number }) =>
      api.post(`/api/messages/${messageId}/promote`, WriteMemoryResponse, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: memoryKeys.all(projectId) }),
  });
}

export function useMemoryAction(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, on }: { id: string; action: "pin" | "verify" | "archive"; on: boolean }) =>
      api.post(`/api/memory/${id}/${action}`, MemoryDto, { on }),
    onSuccess: () => qc.invalidateQueries({ queryKey: memoryKeys.all(projectId) }),
  });
}
