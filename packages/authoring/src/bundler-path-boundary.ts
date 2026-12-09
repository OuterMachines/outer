import { Buffer } from "node:buffer"
import { pathToFileURL } from "node:url"
import { Schema } from "effect"

const BUNDLER_MODULE_PATH_DECLARATION =
  /\bvar\s+(__dirname[\w$]*)\s*=\s*("(?:[^"\\]|\\.)*")(?:,\s*(__filename[\w$]*)\s*=\s*("(?:[^"\\]|\\.)*"))?;/g
const decodeBundlerStringLiteral = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String),
)

function isAbsoluteBundlerModulePath(value: string) {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value)
}

export function normalizeBundlerModulePathLiterals(source: string) {
  return source.replace(
    BUNDLER_MODULE_PATH_DECLARATION,
    (declaration, dirnameName, dirnameLiteral, filenameName) => {
      const dirname = decodeBundlerStringLiteral(dirnameLiteral)
      if (!isAbsoluteBundlerModulePath(dirname)) return declaration
      return filenameName
        ? `var ${dirnameName} = import.meta.dir, ${filenameName} = import.meta.path;`
        : `var ${dirnameName} = import.meta.dir;`
    },
  )
}

export function normalizeBundlerDynamicModuleLookups(
  source: string,
  lookups: ReadonlyArray<{
    readonly specifier: string
    readonly target: string
  }> = [],
) {
  let normalized = source
  for (const lookup of lookups) {
    const literal = JSON.stringify(lookup.specifier).replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    )
    const pattern = new RegExp(
      `\\bcreateRequire[\\w$]*\\(import\\.meta\\.url\\)\\.resolve\\(${literal}\\)`,
      "g",
    )
    normalized = normalized.replace(
      pattern,
      `(import.meta.dir + ${JSON.stringify("/" + lookup.target)})`,
    )
  }
  return normalized
    .replace(
      /function dynamicRequire\(mod,\s*(request\d*)\)\s*\{\s*return\s+mod[.]require\(\1\);?\s*\}/g,
      (matched) =>
        `function dynamicRequire(_mod, request) { if (request === "module") return __require("module"); if (request === "worker_threads") return __require("worker_threads"); throw new Error("Dynamic module lookup is unavailable in a self-contained Outer artifact."); }${"\n".repeat(matched.split("\n").length - 1)}`,
    )
    .replace(
      /return\s*\{\s*module:\s*__require\(modulePath\),\s*modulePath,\s*error:\s*undefined\s*\};?/g,
      `return { module: undefined, modulePath: undefined, error: new Error("TypeScript runtime plugins are unavailable in a self-contained Outer artifact.") };`,
    )
}

const ROOT_INDEPENDENT_DEPENDENCY_MODULES = [
  {
    id: "msgpackr-extract:index",
    suffix: "/node_modules/msgpackr-extract/index.js",
  },
  {
    id: "ioredis:utils",
    suffix: "/node_modules/ioredis/built/utils/index.js",
  },
  {
    id: "ioredis:command",
    suffix: "/node_modules/ioredis/built/Command.js",
  },
] as const

export function normalizeRootIndependentDependencyModule(input: {
  readonly path: string
  readonly source: string
}) {
  const normalizedPath = input.path.replace(/\\/g, "/")
  const matched = ROOT_INDEPENDENT_DEPENDENCY_MODULES.find(({ suffix }) =>
    normalizedPath.endsWith(suffix),
  )
  if (!matched) return null
  return {
    ruleId: matched.id,
    source: input.source
      .replace(/\b__dirname\b/gu, "import.meta.dir")
      .replace(/\b__filename\b/gu, "import.meta.path"),
  } as const
}

function pathAtComponentBoundary(source: string, root: string) {
  const literal = Buffer.from(root)
    .toString("latin1")
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
  return new RegExp(
    `(?<![A-Za-z0-9._-])${literal}(?![A-Za-z0-9._-])`,
    "u",
  ).test(source)
}

const ABSOLUTE_DEPENDENCY_ROOT_PATTERNS = [
  /file:\/\/\/(?:[^/"'`\s\0]+\/)+node_modules\//u,
  /(?<![A-Za-z0-9._/-])\/(?!install\/global\/node_modules\/)(?:[^/"'`\s\0]+\/)+node_modules\//u,
  /[A-Za-z]:(?:\\\\|\\)(?:[^\\"'`\s\0]+(?:\\\\|\\))+node_modules(?:\\\\|\\)/u,
]

const ABSOLUTE_SOURCE_ROOT_PATTERNS = [
  /file:\/\/\/(?:[^/"'`\s\0]+\/){1,}(?:capabilities|packages|products)\/(?:[^/"'`\s\0]+\/)*[^/"'`\s\0]+\.(?:[cm]?[jt]sx?|json)/u,
  /(?<![A-Za-z0-9._/-])\/(?:[^/"'`\s\0]+\/){1,}(?:capabilities|packages|products)\/(?:[^/"'`\s\0]+\/)*[^/"'`\s\0]+\.(?:[cm]?[jt]sx?|json)/u,
  /[A-Za-z]:(?:\\\\|\\)(?:[^\\"'`\s\0]+(?:\\\\|\\))+(?:capabilities|packages|products)(?:\\\\|\\)(?:[^\\"'`\s\0]+(?:\\\\|\\))*[^\\"'`\s\0]+\.(?:[cm]?[jt]sx?|json)/u,
]

function absoluteDependencyRoot(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dependencyMarkers = [
    Buffer.from("/node_modules/"),
    Buffer.from("\\node_modules\\"),
    Buffer.from("\\\\node_modules\\\\"),
  ]
  if (!dependencyMarkers.some((marker) => buffer.includes(marker))) return null
  const source = buffer.toString("latin1")
  for (const pattern of ABSOLUTE_DEPENDENCY_ROOT_PATTERNS) {
    const match = pattern.exec(source)
    if (match) return match[0]
  }
  return null
}

function absoluteSourceRoot(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const sourceMarkers = [
    Buffer.from("/packages/"),
    Buffer.from("/products/"),
    Buffer.from("/capabilities/"),
    Buffer.from("\\packages\\"),
    Buffer.from("\\products\\"),
    Buffer.from("\\capabilities\\"),
    Buffer.from("\\\\packages\\\\"),
    Buffer.from("\\\\products\\\\"),
    Buffer.from("\\\\capabilities\\\\"),
  ]
  if (!sourceMarkers.some((marker) => buffer.includes(marker))) return null
  const source = buffer.toString("latin1")
  for (const pattern of ABSOLUTE_SOURCE_ROOT_PATTERNS) {
    const match = pattern.exec(source)
    if (match) return match[0]
  }
  return null
}

export function assertBundledArtifactHasNoAbsoluteRoots(input: {
  readonly relativePath: string
  readonly bytes: Uint8Array
  readonly workspaceRoot: string
  readonly artifactLabel?: string
}) {
  const artifactLabel = input.artifactLabel ?? "Prepared artifact"
  const normalizedRoot = input.workspaceRoot.replace(/\\/g, "/")
  const literalRootVariants = [
    input.workspaceRoot,
    normalizedRoot,
    normalizedRoot.replace(/\//g, "\\"),
    pathToFileURL(input.workspaceRoot).href,
  ]
  const rootVariants = new Set(
    literalRootVariants.flatMap((root) => [
      root,
      JSON.stringify(root).slice(1, -1),
    ]),
  )
  const source = Buffer.from(
    input.bytes.buffer,
    input.bytes.byteOffset,
    input.bytes.byteLength,
  ).toString("latin1")
  const leakedRoot = [...rootVariants].find((root) =>
    pathAtComponentBoundary(source, root),
  )
  if (leakedRoot) {
    throw new Error(
      `${artifactLabel} ${input.relativePath} retains its workspace root ${leakedRoot}.`,
    )
  }
  const dependencyRoot = absoluteDependencyRoot(input.bytes)
  if (dependencyRoot) {
    throw new Error(
      `${artifactLabel} ${input.relativePath} retains absolute dependency-install path ${dependencyRoot}.`,
    )
  }
  const sourceRoot = absoluteSourceRoot(input.bytes)
  if (sourceRoot) {
    throw new Error(
      `${artifactLabel} ${input.relativePath} retains absolute source path ${sourceRoot}.`,
    )
  }
}
