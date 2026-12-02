import { describe, expect, it } from "vitest";
import { cleanWiring, normaliseWire, sameComponent, touchesComponent, wiringOverlaps } from "../src/services/wiring.js";

describe("component names", () => {
  it("ignore case, spacing and quotes", () => {
    expect(cleanWiring({ components: [" Orders Handler ", "`orders-handler`", "Lambda:Orders-Handler"] }).components).toEqual([
      "orders-handler",
      "lambda:orders-handler",
    ]);
  });

  it("match a bare name to a prefixed resource, but not two different services", () => {
    expect(sameComponent("orders-handler", "lambda:orders-handler")).toBe(true);
    expect(sameComponent("sqs:orders", "dynamodb:orders")).toBe(false);
    expect(sameComponent("orders", "orders-v2")).toBe(false);
  });
});

describe("wires", () => {
  it("accept ->, => and → and normalise both ends", () => {
    expect(normaliseWire("APIGW:Public-API→Lambda:Orders")).toBe("apigw:public-api -> lambda:orders");
    expect(normaliseWire("a => b")).toBe("a -> b");
    expect(cleanWiring({ wires: ["a->b", "a -> b", " "] }).wires).toEqual(["a -> b"]);
  });

  it("refuse a wire without two distinct ends", () => {
    expect(() => normaliseWire("orders")).toThrow(/two components/);
    expect(() => normaliseWire("a -> b -> c")).toThrow(/two components/);
    expect(() => normaliseWire("a -> A")).toThrow(/itself/);
  });

  it("cap components and wires per claim", () => {
    const many = Array.from({ length: 21 }, (_, i) => `c${i}`);
    expect(() => cleanWiring({ components: many })).toThrow(/At most 20 components/);
    expect(() => cleanWiring({ wires: many.map((c) => `${c} -> x`) })).toThrow(/At most 20 wires/);
    expect(() => cleanWiring({ components: ["x".repeat(101)] })).toThrow(/100 characters/);
  });
});

describe("wiring overlaps", () => {
  const theirs = { components: ["lambda:orders-handler"], wires: ["apigw:public-api -> lambda:orders-handler"] };

  it("flag the same component, the same wire either way round, and wires into claimed components", () => {
    expect(wiringOverlaps({ components: ["orders-handler"], wires: [] }, theirs)).toEqual([
      "both changing component lambda:orders-handler",
      "their wire apigw:public-api -> lambda:orders-handler connects to orders-handler",
    ]);
    expect(wiringOverlaps({ components: [], wires: ["apigw:public-api -> lambda:orders-handler"] }, theirs)).toContain(
      "same wire apigw:public-api -> lambda:orders-handler",
    );
    // Claiming x -> y also holds y -> x.
    expect(wiringOverlaps({ components: [], wires: ["lambda:orders-handler -> apigw:public-api"] }, theirs)).toContain(
      "their wire apigw:public-api -> lambda:orders-handler also covers lambda:orders-handler -> apigw:public-api: a claimed wire covers both directions",
    );
    expect(wiringOverlaps({ components: [], wires: ["apigw:public-api -> lambda:refunds"] }, theirs)).toEqual([
      "both changing the wiring of apigw:public-api (theirs: apigw:public-api -> lambda:orders-handler)",
    ]);
  });

  it("stay quiet for unrelated work", () => {
    expect(wiringOverlaps({ components: ["sqs:refunds"], wires: ["lambda:refunds -> sqs:refunds"] }, theirs)).toEqual([]);
    expect(wiringOverlaps({ components: [], wires: [] }, theirs)).toEqual([]);
  });

  it("find claims touching a component through a wire end", () => {
    expect(touchesComponent(theirs, "APIGW:public-api")).toBe(true);
    expect(touchesComponent(theirs, "orders-handler")).toBe(true);
    expect(touchesComponent(theirs, "sqs:orders")).toBe(false);
  });
});
