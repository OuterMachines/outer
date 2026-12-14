import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const wasmFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "assets",
  "cryo.wasm",
)

export default defineConfig({
  plugins: [
    {
      name: "cryo-wasm-file-import",
      enforce: "pre",
      resolveId(source) {
        if (source === "#cryo-wasm-legacy") return "\0cryo-wasm-legacy"
        if (source === "#cryo-wasm") return "\0cryo-wasm-file"
        return null
      },
      load(id) {
        if (id === "\0cryo-wasm-legacy")
          return `export default ${JSON.stringify(path.join(path.dirname(wasmFile), "cryo-30d5cb35dcfa.wasm"))}`
        if (id === "\0cryo-wasm-file") {
          return `export default ${JSON.stringify(wasmFile)}`
        }
        return null
      },
    },
  ],
  resolve: {
    dedupe: ["effect"],
  },
  test: {
    pool: "threads",
    include: ["scenarios/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 15_000,
  },
})
