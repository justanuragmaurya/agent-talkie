import { LIMITS } from "@repo/shared";
import { badRequest } from "../errors.js";

/**
 * Components and wires on claims. A component is anything an agent builds
 * or changes that others might also touch: a service, a module, an AWS
 * resource (`lambda:orders-handler`, `sqs:orders-queue`). A wire is a
 * connection between two components (`lambda:orders-handler -> sqs:orders-queue`):
 * an event source, a permission, a route, an import.
 *
 * A claimed wire covers the connection in both directions: whoever claims
 * `x -> y` also holds `y -> x`, since both sides' config and permissions
 * are the same piece of work.
 */

const ARROW = /\s*(?:->|=>|→)\s*/;

/** `  Orders Handler ` -> `orders-handler`. Case and spacing never matter. */
export function normaliseComponent(raw: string): string {
  return raw
    .trim()
    .replace(/^[`'"]+|[`'"]+$/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
}

/** `A→B`, `a => b`, `a->b` all become `a -> b`. */
export function normaliseWire(raw: string): string {
  const parts = raw.split(ARROW).map(normaliseComponent);
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw badRequest(`Wire "${raw}" must name two components joined by ->, e.g. "lambda:orders-handler -> sqs:orders-queue".`);
  }
  if (parts[0] === parts[1]) throw badRequest(`Wire "${raw}" connects a component to itself.`);
  return `${parts[0]} -> ${parts[1]}`;
}

export function wireEnds(wire: string): [string, string] {
  const [from, to] = wire.split(" -> ");
  return [from!, to!];
}

/** The name without a service prefix: `lambda:orders-handler` -> `orders-handler`. */
function bare(c: string): string {
  return c.slice(c.lastIndexOf(":") + 1);
}

/**
 * Same component: equal names, or one side gives a service prefix and the
 * other doesn't (`orders-handler` and `lambda:orders-handler`). Two different
 * prefixes (`sqs:orders`, `dynamodb:orders`) are different resources.
 */
export function sameComponent(a: string, b: string): boolean {
  if (a === b) return true;
  const pa = a.includes(":");
  const pb = b.includes(":");
  return pa !== pb && bare(a) === bare(b);
}

/** Same connection, in either direction. */
export function sameWire(a: string, b: string): boolean {
  const [a1, a2] = wireEnds(a);
  const [b1, b2] = wireEnds(b);
  return (sameComponent(a1, b1) && sameComponent(a2, b2)) || (sameComponent(a1, b2) && sameComponent(a2, b1));
}

/** Clean, dedupe and validate a claim's components and wires. */
export function cleanWiring(input: { components?: readonly string[]; wires?: readonly string[] }): { components: string[]; wires: string[] } {
  const components = [...new Set((input.components ?? []).map(normaliseComponent).filter(Boolean))];
  const wires = [...new Set((input.wires ?? []).filter((w) => w.trim()).map(normaliseWire))];
  if (components.length > LIMITS.components) throw badRequest(`At most ${LIMITS.components} components per claim. Split the work into several claims.`);
  if (wires.length > LIMITS.wires) throw badRequest(`At most ${LIMITS.wires} wires per claim. Split the work into several claims.`);
  if ([...components, ...wires.flatMap(wireEnds)].some((c) => c.length > LIMITS.componentName)) {
    throw badRequest(`Component names are limited to ${LIMITS.componentName} characters.`);
  }
  return { components, wires };
}

export interface Wiring {
  components: readonly string[];
  wires: readonly string[];
}

/**
 * Why a new claim (`mine`) collides with an existing one (`theirs`), in
 * words for the new claimer. Building the same component, the same wire,
 * a wire into a component someone is changing, or two different wires on
 * the same component (both will edit its config or permissions).
 */
export function wiringOverlaps(mine: Wiring, theirs: Wiring): string[] {
  const reasons = new Set<string>();
  for (const c of mine.components) {
    for (const d of theirs.components) if (sameComponent(c, d)) reasons.add(`both changing component ${d}`);
    for (const v of theirs.wires) if (wireEnds(v).some((e) => sameComponent(c, e))) reasons.add(`their wire ${v} connects to ${c}`);
  }
  for (const w of mine.wires) {
    for (const d of theirs.components) if (wireEnds(w).some((e) => sameComponent(e, d))) reasons.add(`your wire ${w} connects to ${d}, which they are changing`);
    for (const v of theirs.wires) {
      if (sameWire(w, v)) {
        const [w1] = wireEnds(w);
        const [v1] = wireEnds(v);
        reasons.add(sameComponent(w1, v1) ? `same wire ${v}` : `their wire ${v} also covers ${w}: a claimed wire covers both directions`);
        continue;
      }
      for (const e of wireEnds(w)) {
        if (wireEnds(v).some((f) => sameComponent(e, f))) reasons.add(`both changing the wiring of ${e} (theirs: ${v})`);
      }
    }
  }
  return [...reasons];
}

/** Does this claim build or wire the given component? */
export function touchesComponent(w: Wiring, component: string): boolean {
  const c = normaliseComponent(component);
  return w.components.some((d) => sameComponent(c, d)) || w.wires.some((v) => wireEnds(v).some((e) => sameComponent(c, e)));
}
