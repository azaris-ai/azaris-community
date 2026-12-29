import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Many tests start other programs, which takes longer on a busy computer.
    testTimeout: 30_000,
  },
});
