import { createRequire } from "node:module"
import path from "node:path"

const nodeRequire = createRequire(import.meta.url)

export function bashParserWasmFiles() {
  return {
    parser: path.join(
      path.dirname(nodeRequire.resolve("web-tree-sitter")),
      "web-tree-sitter.wasm",
    ),
    language: path.join(
      path.dirname(nodeRequire.resolve("tree-sitter-bash/package.json")),
      "tree-sitter-bash.wasm",
    ),
  }
}
