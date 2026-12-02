import { CLAUDE_MD_BLOCK, CLAUDE_MD_PATH, SKILL_PATH, TALKIE_SKILL } from "@repo/shared";
import { Router } from "express";

/**
 * The files a team adds to its repo so agents use Talkie (the `talkie` skill
 * and the CLAUDE.md block). Public: they hold no project data, and serving
 * them lets people install with one curl.
 */
export function agentKitRouter(): Router {
  const r = Router();
  const send = (body: string) => (_req: unknown, res: import("express").Response) => {
    res.type("text/markdown; charset=utf-8").set("Cache-Control", "no-cache").send(`${body}\n`);
  };
  r.get(SKILL_PATH, send(TALKIE_SKILL.trimEnd()));
  r.get(CLAUDE_MD_PATH, send(`\n${CLAUDE_MD_BLOCK}`));
  return r;
}
