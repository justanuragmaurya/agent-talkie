import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    // Integration tests start Postgres in a container.
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
