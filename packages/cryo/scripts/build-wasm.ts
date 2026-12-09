import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const qjsDir = path.join(pkgRoot, "vendor", "quickjs-ng")
const csrcDir = path.join(pkgRoot, "csrc")
const outDir = path.join(pkgRoot, "assets")
const wasmOut = path.join(outDir, "cryo.wasm")
const metaOut = path.join(outDir, "cryo-wasm.json")

mkdirSync(outDir, { recursive: true })

const sources = [
  path.join(csrcDir, "cryo_wasm.c"),
  path.join(qjsDir, "quickjs.c"),
  path.join(qjsDir, "dtoa.c"),
  path.join(qjsDir, "libregexp.c"),
  path.join(qjsDir, "libunicode.c"),
]

const args = [
  "cc",
  "-target",
  "wasm32-wasi",
  "-O2",
  "-std=gnu11",
  "-mexec-model=reactor",
  "-DQUICKJS_NG_BUILD",
  "-D_WASI_EMULATED_PROCESS_CLOCKS",
  "-D_WASI_EMULATED_SIGNAL",
  `-I${qjsDir}`,
  "-Wno-implicit-fallthrough",
  "-Wno-sign-compare",
  "-Wno-missing-field-initializers",
  "-Wno-unused-parameter",
  "-Wno-unused-but-set-variable",
  "-Wno-unused-result",
  "-Wno-array-bounds",
  "-funsigned-char",
  "-Wl,--import-memory",
  "-Wl,-z,stack-size=524288",
  "-Wl,--strip-all",
  "-lwasi-emulated-process-clocks",
  "-lwasi-emulated-signal",
  ...sources,
  "-o",
  wasmOut,
]

const proc = Bun.spawnSync(["zig", ...args], {
  cwd: pkgRoot,
  stdout: "inherit",
  stderr: "inherit",
})

if (proc.exitCode !== 0) {
  process.exit(proc.exitCode ?? 1)
}

const bytes = readFileSync(wasmOut)
const sha256 = createHash("sha256").update(bytes).digest("hex")

const module = new WebAssembly.Module(bytes)
const imports = WebAssembly.Module.imports(module).map(
  (entry) => `${entry.module}.${entry.name}:${entry.kind}`,
)
const exportsList = WebAssembly.Module.exports(module).map(
  (entry) => `${entry.name}:${entry.kind}`,
)

writeFileSync(
  metaOut,
  `${JSON.stringify(
    {
      quickjsNgVersion: "0.18.0",
      wasmSha256: sha256,
      wasmBytes: bytes.byteLength,
      imports,
      exports: exportsList,
    },
    null,
    2,
  )}\n`,
)

console.log(
  `Built ${path.relative(pkgRoot, wasmOut)} (${(bytes.byteLength / 1024).toFixed(1)} KiB, sha256:${sha256.slice(0, 12)})`,
)
console.log("Imports:", imports)
console.log("Exports:", exportsList)
