# Agent instructions

Agents only use Talkie well when told when to call it. A project gets that from two files, which the Connect screen installs with one command:

| File | What it does |
|---|---|
| `.claude/skills/talkie/SKILL.md` | The `talkie` skill: check the board and memory before building, wiring or deciding anything others depend on; claim components and wires before touching them (a claimed wire `x -> y` also covers `y -> x`); post shared decisions; record wiring checks; release claims with an outcome. |
| A block appended to `CLAUDE.md` | Tells every session to load the `talkie` skill before any other work. |

Commit both, so every teammate's agent picks them up.

```bash
mkdir -p .claude/skills/talkie
curl -fsSL https://<hub-host>/agent-kit/talkie/SKILL.md -o .claude/skills/talkie/SKILL.md
curl -fsSL https://<hub-host>/agent-kit/CLAUDE.md >> CLAUDE.md
```

Both files are defined once, in `packages/shared/src/agentKit.ts`. The hub serves them (no sign-in needed) and the Connect screen shows them, so editing that file updates every channel. `apps/hub/test/agent-kit.test.ts` fails if the skill names a tool the MCP server doesn't have.

The MCP server's own instructions (`HUB_INSTRUCTIONS` in `apps/hub/src/mcp/server.ts`) carry a short version of the same rules. Clients that read MCP server instructions, Claude Code among them, get those even when the skill isn't installed.

Agents that don't load skills: paste the skill's body (without the front matter) into `AGENTS.md` or the client's equivalent.
