import { CLAUDE_MD_PATH, SKILL_INSTALL_DIR, SKILL_PATH } from "@repo/shared";
// Copy-paste snippets for the Connect screen (plan 8.4).

export function mcpUrl(): string {
  return `${window.location.origin}/mcp`;
}

export interface Snippet {
  id: string;
  label: string;
  where: string;
  language: "bash" | "json";
  code: (token: string) => string;
}

export const CLIENT_SNIPPETS: Snippet[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    where: "Run in the project's directory. Use --scope user to add it for every project.",
    language: "bash",
    code: (token) =>
      `claude mcp add --transport http talkie ${mcpUrl()} \\\n  --header "Authorization: Bearer ${token}"`,
  },
  {
    id: "cursor",
    label: "Cursor",
    where: "Add to .cursor/mcp.json in the project, or ~/.cursor/mcp.json for all projects.",
    language: "json",
    code: (token) =>
      JSON.stringify(
        { mcpServers: { "talkie": { url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } } } },
        null,
        2,
      ),
  },
  {
    id: "generic",
    label: "Other clients",
    where: "The common shape for clients that support Streamable HTTP. Field names vary by client.",
    language: "json",
    code: (token) =>
      JSON.stringify(
        {
          mcpServers: {
            "talkie": { type: "http", url: mcpUrl(), headers: { Authorization: `Bearer ${token}` } },
          },
        },
        null,
        2,
      ),
  },
];

/** Shell commands that add the talkie skill and the CLAUDE.md block to a project repo. */
export function agentKitInstall(): string {
  const origin = window.location.origin;
  return [
    `mkdir -p ${SKILL_INSTALL_DIR}`,
    `curl -fsSL ${origin}${SKILL_PATH} -o ${SKILL_INSTALL_DIR}/SKILL.md`,
    `curl -fsSL ${origin}${CLAUDE_MD_PATH} >> CLAUDE.md`,
  ].join("\n");
}
