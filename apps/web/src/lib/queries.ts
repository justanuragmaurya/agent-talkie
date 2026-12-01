import {
  type AddMemberInput,
  AgentTokenInfo,
  type CreateProjectInput,
  type CreateTokenInput,
  CreatedAgentToken,
  Me,
  Member,
  ProjectSummary,
  type UpdateProjectInput,
} from "@repo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
