import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The Go repository brings its own browser tests (internal/gui/tests,
    // 2,455 Playwright files). Vitest runs this backend's, nothing else.
    include: ["tests/**/*.test.ts"],
    isolate: false,
    testTimeout: 20_000,
  },
});
