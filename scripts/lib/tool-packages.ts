import { Effect, FileSystem, Path, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import { createHash } from "node:crypto"
import { capture, run } from "#outer-local-release-build"
import {
  readWorkspaceCatalog,
  resolveCatalogDependencies,
} from "#outer-workspace-catalog"

export const TOOL_TARGETS = {
  "darwin-arm64": {
    os: "darwin",
    cpu: "arm64",
    named: "macOS on Apple silicon",
  },
  "darwin-x64": { os: "darwin", cpu: "x64", named: "macOS on Intel" },
  "linux-arm64": { os: "linux", cpu: "arm64", named: "Linux on arm64" },
  "linux-x64": { os: "linux", cpu: "x64", named: "Linux on x64" },
} as const

export type ToolTarget = keyof typeof TOOL_TARGETS

const isToolTarget = (name: string): name is ToolTarget => name in TOOL_TARGETS

export const ALL_TOOL_TARGETS = Object.keys(TOOL_TARGETS).filter(isToolTarget)

export const chooseToolTargets = (
  offered: ReadonlyArray<ToolTarget>,
  named: string | undefined,
) =>
  Effect.gen(function* () {
    if (named === undefined) return [...offered]
    const names = named.split(",")
    const chosen = offered.filter((target) => names.includes(target))
    return chosen.length === names.length && chosen.length > 0
      ? chosen
      : yield* Effect.fail(
          new Error(
            `--targets takes ${offered.join(", ")}; it was given ${names.join(", ")}`,
          ),
        )
  })

type BunRuntimeBuild = "modern" | "baseline"

const bunCompileTarget = (target: ToolTarget, build: BunRuntimeBuild) =>
  build === "baseline" && TOOL_TARGETS[target].cpu === "x64"
    ? `bun-${target}-baseline`
    : `bun-${target}`

export type MacExecutable = {
  readonly file: string
  readonly named: string
  readonly target: ToolTarget
  readonly entitlements: string | undefined
  readonly runs: ReadonlyArray<string> | undefined
}

export type ToolRelease = {
  readonly repository: string
  readonly tag: string
  readonly folder: string
}

export type ToolEffect<A> = Effect.Effect<
  A,
  Error | PlatformError | Schema.SchemaError,
  FileSystem.FileSystem | Path.Path
>

export type PlatformExtras = {
  readonly files: ReadonlyArray<string>
  readonly macExecutables: ReadonlyArray<MacExecutable>
  readonly licenses: ReadonlyArray<string>
  readonly noticeIntro: string | undefined
  readonly noticeSections: ReadonlyArray<string>
}

export type ToolExtras = {
  readonly platform: (input: {
    readonly target: ToolTarget
    readonly folder: string
  }) => ToolEffect<PlatformExtras>
  readonly mainNotice: string | undefined
}

export type ToolPackaging = {
  readonly command: string
  readonly source: string
  readonly targets: ReadonlyArray<ToolTarget>
  readonly bunBuild: BunRuntimeBuild
  readonly entry: string
  readonly launcher: string
  readonly glibc: boolean
  readonly runtimeDependencies: ReadonlyArray<string>
  readonly extraEntrypoints?: ReadonlyArray<string>
  readonly releaseDefine: string | undefined
  readonly shipped: ReadonlyArray<string>
  readonly leftOut: ReadonlyArray<string>
  readonly imports: Readonly<Record<string, string>> | undefined
  readonly nodeLibrary:
    | {
        readonly entries: ReadonlyArray<string>
        readonly importAlias: string
      }
    | undefined
  readonly exports: Schema.Json
  readonly entitlements: string
  readonly extras:
    | ((input: {
        readonly stage: string
        readonly version: string
        readonly release: ToolRelease | undefined
      }) => ToolEffect<ToolExtras>)
    | undefined
}

const NOTICE = "NOTICE"
const RUNTIME_LICENSES = "RUNTIME-LICENSES"
const BUN_LICENSE = "scripts/lib/third-party/bun-LICENSE.md"
const BUN_RUNTIME_LICENSES = ["MIT", "LGPL-2.0-or-later"]
const NODE_LAUNCHER_FLOOR = "20.6.0"
const BUNDLED_LEGAL_FILE =
  /^(?:licen[sc]e|copying|copyright|notice|third[-_]?party[-_]?notices?)(?:[-_.].*)?$/iu
const MODULES_FOLDER = "node_modules/"
const STANDARD_LICENSE_TEXTS = new Map([
  ["Apache-2.0", "scripts/lib/third-party/Apache-2.0.txt"],
])

const ToolManifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  license: Schema.String,
  repository: Schema.optionalKey(
    Schema.Struct({ type: Schema.String, url: Schema.String }),
  ),
  homepage: Schema.optionalKey(Schema.String),
  bugs: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
  keywords: Schema.optionalKey(Schema.Array(Schema.String)),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

type ToolManifest = typeof ToolManifestSchema.Type

export type CompiledBinary = {
  readonly target: ToolTarget
  readonly file: string
  readonly metafile: string
}

export const PackedTarballSchema = Schema.Struct({
  package: Schema.String,
  file: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/u),
  ),
  bytes: Schema.Number,
  sha256: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      bytes: Schema.Number,
      mode: Schema.String,
      sha256: Schema.String,
    }),
  ),
})

type PackedTarball = typeof PackedTarballSchema.Type

export const writeJson = (file: string, value: Schema.Json) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(file, `${JSON.stringify(value, null, 2)}\n`)
  })

export const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

export const describeTarball = (entry: PackedTarball) =>
  `${entry.file}: ${(entry.bytes / 1_048_576).toFixed(1)} MiB, ${String(entry.files.length)} files, sha256 ${entry.sha256}`

export const toolSource = (tool: ToolPackaging) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const repoRoot = path.resolve(import.meta.dirname, "..", "..")
    return { repoRoot, source: path.join(repoRoot, tool.source) }
  })

export const readToolManifest = (tool: ToolPackaging) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { source } = yield* toolSource(tool)
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ToolManifestSchema),
    )(yield* fs.readFileString(path.join(source, "package.json")))
  })

const packageLinks = (manifest: ToolManifest) => {
  const links: Record<string, Schema.Json> = {}
  if (manifest.repository !== undefined)
    links["repository"] = manifest.repository
  if (manifest.homepage !== undefined) links["homepage"] = manifest.homepage
  if (manifest.bugs !== undefined) links["bugs"] = manifest.bugs
  return links
}

export const compileTool = (
  tool: ToolPackaging,
  targets: ReadonlyArray<ToolTarget>,
  into: string,
  releaseVersion?: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { source } = yield* toolSource(tool)
    yield* fs.makeDirectory(into, { recursive: true })
    const compiled: Array<CompiledBinary> = []
    for (const target of targets) {
      const file = path.join(into, `${tool.command}-${target}`)
      const metafile = `${file}.metafile.json`
      yield* run(
        `Compile ${tool.command} for ${TOOL_TARGETS[target].named}`,
        "bun",
        [
          "build",
          "--compile",
          "--no-compile-autoload-dotenv",
          "--no-compile-autoload-bunfig",
          "--no-compile-autoload-tsconfig",
          "--no-compile-autoload-package-json",
          `--target=${bunCompileTarget(target, tool.bunBuild)}`,
          ...(releaseVersion === undefined || tool.releaseDefine === undefined
            ? []
            : [
                "--define",
                `${tool.releaseDefine}=${JSON.stringify(releaseVersion)}`,
              ]),
          `--metafile=${metafile}`,
          tool.entry,
          ...(tool.extraEntrypoints ?? []),
          "--outfile",
          file,
        ],
        { cwd: source, purpose: "artifact_builder" },
      )
      compiled.push({ target, file, metafile })
    }
    return compiled
  })

const BunMetafileSchema = Schema.fromJsonString(
  Schema.Struct({ inputs: Schema.Record(Schema.String, Schema.Unknown) }),
)

const BundledManifestSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    license: Schema.optionalKey(Schema.String),
    homepage: Schema.optionalKey(Schema.String),
    repository: Schema.optionalKey(
      Schema.Union([Schema.String, Schema.Struct({ url: Schema.String })]),
    ),
  }),
)

type BundledPackage = {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly address: string
  readonly texts: ReadonlyArray<string>
}

const bundledPackageFolder = (input: string) => {
  const at = input.lastIndexOf(MODULES_FOLDER)
  if (at < 0) return undefined
  const [scope = "", name = ""] = input
    .slice(at + MODULES_FOLDER.length)
    .split("/")
  return `${input.slice(0, at + MODULES_FOLDER.length)}${scope.startsWith("@") ? `${scope}/${name}` : scope}`
}

const bundledPackages = (input: {
  readonly repoRoot: string
  readonly source: string
  readonly metafile: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const metafile = yield* Schema.decodeUnknownEffect(BunMetafileSchema)(
      yield* fs.readFileString(input.metafile),
    )
    const folders = new Set<string>()
    for (const entry of Object.keys(metafile.inputs)) {
      const folder = bundledPackageFolder(entry)
      if (folder !== undefined) {
        const resolved = path.resolve(input.source, folder)
        const canonical = yield* fs
          .realPath(resolved)
          .pipe(Effect.orElseSucceed(() => resolved))
        folders.add(canonical)
      }
    }
    const bundled: Array<BundledPackage> = []
    for (const folder of folders) {
      const manifest = yield* Schema.decodeUnknownEffect(BundledManifestSchema)(
        yield* fs.readFileString(path.join(folder, "package.json")),
      )
      const named = `${manifest.name} ${manifest.version}`
      const texts: Array<string> = []
      for (const file of (yield* fs.readDirectory(folder)).toSorted()) {
        if (!BUNDLED_LEGAL_FILE.test(file)) continue
        const full = path.join(folder, file)
        if ((yield* fs.stat(full)).type !== "File") continue
        texts.push(
          `---- ${file}\n\n${(yield* fs.readFileString(full)).replaceAll("\r\n", "\n").trimEnd()}`,
        )
      }
      const standard =
        manifest.license === undefined
          ? undefined
          : STANDARD_LICENSE_TEXTS.get(manifest.license)
      if (texts.length === 0 && standard !== undefined)
        texts.push(
          `---- ${manifest.license ?? ""}: ${named} declares this license and ships no license file, so this is the license's standard text\n\n${(yield* fs.readFileString(path.join(input.repoRoot, standard))).trimEnd()}`,
        )
      if (texts.length === 0 || manifest.license === undefined)
        return yield* Effect.fail(
          new Error(
            `${named}, bundled into the compiled command from ${folder}, ${texts.length === 0 ? "ships no license file" : "declares no license"}.`,
          ),
        )
      const repository =
        typeof manifest.repository === "string"
          ? manifest.repository
          : manifest.repository?.url
      bundled.push({
        name: manifest.name,
        version: manifest.version,
        license: manifest.license,
        address: (repository ?? manifest.homepage ?? "")
          .replace(/^git\+/u, "")
          .replace(/\.git$/u, ""),
        texts,
      })
    }
    return bundled.toSorted((left, right) =>
      left.name.localeCompare(right.name),
    )
  })

const runtimeLicenses = (input: {
  readonly repoRoot: string
  readonly command: string
  readonly bundled: ReadonlyArray<BundledPackage>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const rule = "=".repeat(78)
    const bun = yield* fs.readFileString(path.join(input.repoRoot, BUN_LICENSE))
    return `${[
      `Third-party software in ${input.command}`,
      "",
      `${input.command} is a Bun executable: its JavaScript is compiled together`,
      "with Bun, which is MIT-licensed and statically links JavaScriptCore and",
      "WebKit (LGPL-2) and the libraries its license below lists, with the npm",
      "packages listed here bundled in. Their license texts follow.",
      "",
      "  Bun (MIT; JavaScriptCore and WebKit LGPL-2) https://github.com/oven-sh/bun",
      ...input.bundled.map(
        (entry) =>
          `  ${entry.name} ${entry.version} (${entry.license}) ${entry.address}`,
      ),
      "",
      rule,
      "Bun, https://github.com/oven-sh/bun",
      "",
      bun.trimEnd(),
      ...input.bundled.flatMap((entry) => [
        "",
        rule,
        `${entry.name} ${entry.version} (${entry.license}) ${entry.address}`,
        "",
        ...entry.texts,
      ]),
    ].join("\n")}\n`
  })

const commandNotice = (input: {
  readonly command: string
  readonly bundled: ReadonlyArray<BundledPackage>
}) =>
  [
    `The ${input.command} command`,
    "",
    `  bin/${input.command} is a Bun executable: ${input.command}${input.command.endsWith("s") ? "'" : "'s"} JavaScript compiled`,
    "  together with Bun (MIT License), which statically links JavaScriptCore and",
    "  WebKit (GNU Library General Public License, version 2) and other",
    "  libraries, and with these npm packages bundled in:",
    ...input.bundled.map(
      (entry) => `    ${entry.name} ${entry.version} (${entry.license})`,
    ),
    `  ${RUNTIME_LICENSES} holds Bun's license, which lists the libraries it`,
    "  links and says where the source of its WebKit is and how to relink it,",
    "  and the license texts of each bundled package.",
  ].join("\n")

const wrappedInOuterParens = (value: string) => {
  if (!value.startsWith("(") || !value.endsWith(")")) return false
  let depth = 0
  for (let index = 0; index < value.length - 1; index++) {
    const ch = value[index]
    if (ch === "(") depth++
    else if (ch === ")") depth--
    if (depth === 0) return false
  }
  return depth === 1
}

const licenseExpression = (licenses: ReadonlyArray<string>) =>
  [
    ...new Set(
      licenses.map((license) =>
        / (?:AND|OR) /u.test(license) && !wrappedInOuterParens(license)
          ? `(${license})`
          : license,
      ),
    ),
  ]
    .toSorted((left, right) => left.localeCompare(right))
    .join(" AND ")

const nodeFloor = (tool: ToolPackaging, source: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const parts = (version: string) =>
      version.split(".").map((part) => Number(part))
    const above = (left: string, right: string) => {
      const [a = 0, b = 0, c = 0] = parts(left)
      const [x = 0, y = 0, z = 0] = parts(right)
      return a !== x ? a > x : b !== y ? b > y : c > z
    }
    let floor = NODE_LAUNCHER_FLOOR
    const visited = new Set<string>()
    const visit = (
      name: string,
      from: string,
    ): Effect.Effect<
      void,
      Error | PlatformError,
      FileSystem.FileSystem | Path.Path
    > =>
      Effect.gen(function* () {
        const file = yield* Effect.try({
          try: () => Bun.resolveSync(`${name}/package.json`, from),
          catch: () =>
            new Error(
              `${name} cannot be found from ${from} to read its engines.`,
            ),
        })
        if (visited.has(file)) return
        visited.add(file)
        const manifest = yield* fs.readFileString(file).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(
                Schema.Struct({
                  engines: Schema.optionalKey(
                    Schema.Struct({ node: Schema.optionalKey(Schema.String) }),
                  ),
                  dependencies: Schema.optionalKey(
                    Schema.Record(Schema.String, Schema.String),
                  ),
                }),
              ),
            ),
          ),
          Effect.mapError(
            (cause) => new Error(`${file} cannot be read: ${cause.message}`),
          ),
        )
        const wanted = manifest.engines?.node
        if (wanted !== undefined) {
          const least = /^>=\s*v?(\d+(?:\.\d+){0,2})$/u.exec(wanted.trim())?.[1]
          if (least === undefined)
            yield* Effect.fail(
              new Error(
                `${name} asks for node ${wanted}, not a >= range ${tool.command}'s engines can carry.`,
              ),
            )
          else if (above(least, floor)) floor = least
        }
        for (const dependency of Object.keys(manifest.dependencies ?? {}))
          yield* visit(dependency, path.dirname(file))
      })
    for (const name of tool.runtimeDependencies) yield* visit(name, source)
    const [major = 0, minor = 0, patch = 0] = parts(floor)
    return `>=${String(major)}.${String(minor)}.${String(patch)}`
  })

const buildForNode = (input: {
  readonly title: string
  readonly source: string
  readonly entry: string
  readonly outfile: string
  readonly external: ReadonlyArray<string>
  readonly command: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* run(
      input.title,
      "bun",
      [
        "build",
        input.entry,
        "--target=node",
        "--format=esm",
        ...input.external.flatMap((name) => [
          "--external",
          name,
          "--external",
          `${name}/*`,
        ]),
        ...(input.command ? ["--banner", "#!/usr/bin/env node"] : []),
        "--outfile",
        input.outfile,
      ],
      { cwd: input.source, purpose: "artifact_builder" },
    )
    if (input.command) yield* fs.chmod(input.outfile, 0o755)
  })

const writeDeclarations = (input: {
  readonly title: string
  readonly repoRoot: string
  readonly source: string
  readonly stage: string
  readonly entries: ReadonlyArray<string>
  readonly outDir: string
  readonly importAlias: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const project = path.join(input.stage, "tsconfig.declarations.json")
    yield* writeJson(project, {
      extends: path.join(input.source, "tsconfig.json"),
      compilerOptions: {
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        rootDir: path.join(input.source, "src"),
        outDir: input.outDir,
        typeRoots: [path.join(input.repoRoot, "node_modules", "@types")],
        types: ["bun"],
      },
      include: [],
      files: input.entries.map((entry) => path.join(input.source, entry)),
    })
    yield* run(input.title, "bunx", ["effect-tsgo", "tsrs", "-p", project], {
      cwd: input.repoRoot,
      purpose: "artifact_builder",
    })
    const aliased = new RegExp(
      `(["'])${input.importAlias.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/([\\w/-]+)\\1`,
      "gu",
    )
    for (const file of yield* fs.readDirectory(input.outDir, {
      recursive: true,
    })) {
      if (!file.endsWith(".d.ts")) continue
      const typed = path.join(input.outDir, file)
      const folder = path.dirname(typed)
      yield* fs.writeFileString(
        typed,
        (yield* fs.readFileString(typed)).replace(
          aliased,
          (_match, _quote: string, named: string) => {
            const relative = path.relative(
              folder,
              path.join(input.outDir, named),
            )
            return `"${relative.startsWith(".") ? relative : `./${relative}`}.js"`
          },
        ),
      )
    }
  })

const copyShipped = (
  tool: ToolPackaging,
  from: string,
  to: string,
  relative: string,
): Effect.Effect<void, PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (tool.leftOut.includes(relative) || relative === tool.launcher) return
    const info = yield* fs.stat(path.join(from, relative))
    if (info.type !== "Directory") {
      yield* fs.makeDirectory(path.dirname(path.join(to, relative)), {
        recursive: true,
      })
      yield* fs.copyFile(path.join(from, relative), path.join(to, relative))
      return
    }
    for (const entry of (yield* fs.readDirectory(
      path.join(from, relative),
    )).toSorted())
      yield* copyShipped(tool, from, to, path.join(relative, entry))
  })

const PackedFileSchema = Schema.Struct({
  path: Schema.String,
  size: Schema.Number,
  mode: Schema.Number,
})

const NpmPackOutputSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      filename: Schema.String,
      files: Schema.Array(PackedFileSchema),
    }),
  ),
)

const npmPack = (folder: string, destination: string) =>
  Effect.gen(function* () {
    const result = yield* capture(
      "npm",
      ["pack", "--pack-destination", destination, "--json"],
      { cwd: folder, purpose: "artifact_builder" },
    )
    const failed = () =>
      new Error(`Packing ${folder} failed: ${result.stderr.trim()}`)
    const [first] = yield* Schema.decodeUnknownEffect(NpmPackOutputSchema)(
      result.stdout,
    ).pipe(Effect.mapError(failed))
    return result.status === 0 && first !== undefined
      ? first
      : yield* Effect.fail(failed())
  })

const packFolders = (
  entries: ReadonlyArray<{ readonly name: string; readonly folder: string }>,
  destination: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(destination, { recursive: true })
    const tarballs: Array<PackedTarball> = []
    for (const entry of entries) {
      const packed = yield* npmPack(entry.folder, destination)
      const bytes = yield* fs.readFile(path.join(destination, packed.filename))
      const files: Array<PackedTarball["files"][number]> = []
      for (const file of packed.files.toSorted((left, right) =>
        left.path.localeCompare(right.path),
      ))
        files.push({
          path: file.path,
          bytes: file.size,
          mode: (file.mode & 0o777).toString(8),
          sha256: sha256(
            yield* fs.readFile(path.join(entry.folder, file.path)),
          ),
        })
      tarballs.push({
        package: entry.name,
        file: packed.filename,
        bytes: bytes.byteLength,
        sha256: sha256(bytes),
        files,
      })
    }
    return tarballs
  })

const NO_EXTRAS: ToolExtras = {
  platform: () =>
    Effect.succeed({
      files: [],
      macExecutables: [],
      licenses: [],
      noticeIntro: undefined,
      noticeSections: [],
    }),
  mainNotice: undefined,
}

export const packTool = <E = never, R = never>(
  tool: ToolPackaging,
  input: {
    readonly binaries: ReadonlyArray<CompiledBinary>
    readonly stage: string
    readonly packed: string
    readonly releaseVersion?: string
    readonly release?: ToolRelease
    readonly sign?: (
      executables: ReadonlyArray<MacExecutable>,
    ) => Effect.Effect<void, E, R>
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { repoRoot, source } = yield* toolSource(tool)
    const read = yield* readToolManifest(tool)
    const manifest = { ...read, version: input.releaseVersion ?? read.version }
    const sourceNotice = path.join(source, NOTICE)
    const notice = (yield* fs.exists(sourceNotice))
      ? (yield* fs.readFileString(sourceNotice)).trimEnd()
      : undefined
    const extras =
      tool.extras === undefined
        ? NO_EXTRAS
        : yield* tool.extras({
            stage: input.stage,
            version: manifest.version,
            release: input.release,
          })

    const folders: Array<{ readonly folder: string; readonly name: string }> =
      []
    const mac: Array<MacExecutable> = []
    for (const binary of input.binaries) {
      const { os, cpu, named } = TOOL_TARGETS[binary.target]
      const name = `${manifest.name}-${binary.target}`
      const folder = path.join(input.stage, `${tool.command}-${binary.target}`)
      const bin = path.join(folder, "bin", tool.command)
      yield* fs.makeDirectory(path.join(folder, "bin"), { recursive: true })
      yield* fs.copyFile(binary.file, bin)
      yield* fs.chmod(bin, 0o755)
      mac.push({
        file: bin,
        named: `${tool.command} for ${named}`,
        target: binary.target,
        entitlements: tool.entitlements,
        runs: ["version"],
      })
      const bundled = yield* bundledPackages({
        repoRoot,
        source,
        metafile: binary.metafile,
      })
      yield* fs.writeFileString(
        path.join(folder, RUNTIME_LICENSES),
        yield* runtimeLicenses({
          repoRoot,
          command: `bin/${tool.command}`,
          bundled,
        }),
      )
      const added = yield* extras.platform({ target: binary.target, folder })
      mac.push(...added.macExecutables)
      yield* fs.writeFileString(
        path.join(folder, NOTICE),
        `${[
          added.noticeIntro ??
            notice ??
            `${name}\n\nThis package holds the ${tool.command} command for ${named}, licensed under ${manifest.license} (see LICENSE).`,
          commandNotice({ command: tool.command, bundled }),
          ...added.noticeSections,
        ].join("\n\n")}\n`,
      )
      yield* fs.copyFile(
        path.join(source, "LICENSE"),
        path.join(folder, "LICENSE"),
      )
      yield* writeJson(path.join(folder, "package.json"), {
        name,
        version: manifest.version,
        description: `The ${tool.command} command for ${named}.`,
        license: licenseExpression([
          manifest.license,
          ...BUN_RUNTIME_LICENSES,
          ...bundled.map((entry) => entry.license),
          ...added.licenses,
        ]),
        ...packageLinks(manifest),
        os: [os],
        cpu: [cpu],
        ...(tool.glibc && os === "linux" ? { libc: ["glibc"] } : {}),
        files: ["bin", ...added.files, NOTICE, RUNTIME_LICENSES],
        preferUnplugged: true,
      })
      folders.push({ folder, name })
    }
    if (input.sign !== undefined) yield* input.sign(mac)

    const main = path.join(input.stage, tool.command)
    yield* fs.makeDirectory(path.join(main, "bin"), { recursive: true })
    yield* buildForNode({
      title: `Build the ${tool.command} launcher`,
      source,
      entry: tool.launcher,
      outfile: path.join(main, "bin", `${tool.command}.js`),
      external: ["effect"],
      command: true,
    })
    const library = tool.nodeLibrary
    if (library !== undefined) {
      const dist = path.join(main, "dist")
      for (const entry of library.entries)
        yield* buildForNode({
          title: `Build ${tool.command}'s ${entry} for Node`,
          source,
          entry,
          outfile: path.join(
            dist,
            path.relative("src", entry).replace(/\.ts$/u, ".js"),
          ),
          external: tool.runtimeDependencies,
          command: false,
        })
      yield* writeDeclarations({
        title: `Write the types of ${tool.command}'s library`,
        repoRoot,
        source,
        stage: input.stage,
        entries: library.entries,
        outDir: dist,
        importAlias: library.importAlias,
      })
    }
    for (const folder of tool.shipped)
      yield* copyShipped(tool, source, main, folder)
    const mainNotice = extras.mainNotice ?? notice
    const fields: Array<readonly [string, Schema.Json]> = [
      ["name", manifest.name],
      ["version", manifest.version],
      ["description", manifest.description],
      ["license", manifest.license],
      ...Object.entries(packageLinks(manifest)),
    ]
    if (manifest.keywords !== undefined)
      fields.push(["keywords", manifest.keywords])
    fields.push(
      ["type", "module"],
      ["bin", { [tool.command]: `bin/${tool.command}.js` }],
    )
    if (tool.imports !== undefined) fields.push(["imports", tool.imports])
    yield* writeJson(path.join(main, "package.json"), {
      ...Object.fromEntries(fields),
      exports: tool.exports,
      files: [
        "bin",
        ...(library === undefined ? [] : ["dist"]),
        ...tool.shipped,
        ...(mainNotice === undefined ? [] : [NOTICE]),
      ],
      engines: { node: yield* nodeFloor(tool, source) },
      dependencies: resolveCatalogDependencies(
        Object.fromEntries(
          tool.runtimeDependencies.map((name) => [
            name,
            manifest.dependencies?.[name] ?? "",
          ]),
        ),
        readWorkspaceCatalog(repoRoot),
        manifest.name,
      ),
      optionalDependencies: Object.fromEntries(
        input.binaries.map((binary) => [
          `${manifest.name}-${binary.target}`,
          manifest.version,
        ]),
      ),
    })
    for (const file of ["LICENSE", "README.md"])
      yield* fs.copyFile(path.join(source, file), path.join(main, file))
    if (extras.mainNotice !== undefined)
      yield* fs.writeFileString(
        path.join(main, NOTICE),
        `${extras.mainNotice}\n`,
      )
    else if (notice !== undefined)
      yield* fs.copyFile(sourceNotice, path.join(main, NOTICE))

    const tarballs = yield* packFolders(
      [{ folder: main, name: manifest.name }, ...folders],
      input.packed,
    )
    return { name: manifest.name, version: manifest.version, tarballs }
  })
