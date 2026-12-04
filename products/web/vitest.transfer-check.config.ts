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
    include: ["transfer-check/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 900_000,
    hookTimeout: 120_000,
  },
})
