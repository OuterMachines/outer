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
    include: ["update-check/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 1_800_000,
    hookTimeout: 120_000,
  },
})
