import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    conditions: ["development"],
  },
  ssr: {
    resolve: {
      conditions: ["development"],
    },
  },
  test: {
    pool: "threads",
    include: ["acceptance/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 120_000,
  },
})
