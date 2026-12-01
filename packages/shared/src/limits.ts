/** Size limits from plan section 12. Enforced by the hub; shown by the UI. */
export const LIMITS = {
  messageBody: 8_000,
  memoryBody: 16_000,
  title: 200,
  tags: 10,
  scopeItems: 20,
  /** Hard cap on one MCP tool response (plan 8.3). */
  mcpResponseChars: 25_000,
} as const;
