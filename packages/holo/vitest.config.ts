import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    pool: "threads",
    include: ["scenarios/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
})
