import type { Request } from "express";
import * as z from "zod/v4";
import { notFound } from "../errors.js";

const Uuid = z.uuid();

/** A uuid route parameter; anything else is a 404 for `what`. */
export function uuidParam(req: Request, name: string, what: string): string {
  const parsed = Uuid.safeParse(req.params[name]);
  if (!parsed.success) throw notFound(what);
  return parsed.data;
}
