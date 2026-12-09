import { Effect, Path, Schema } from "effect"
import { resolveCatalogDependencies } from "#outer-workspace-catalog"

export type StandalonePackage = {
  readonly rootTools: ReadonlyArray<string>
}

export type StandaloneFile = {
  readonly path: string
  readonly content: string
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]

const BASE_RELATIVE_OPTIONS = [
  "baseUrl",
  "paths",
  "rootDir",
  "rootDirs",
  "typeRoots",
  "outDir",
  "declarationDir",
  "tsBuildInfoFile",
]

const BASE_RELATIVE_FIELDS = ["include", "exclude", "files", "references"]

const decodeObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

const decodeVersions = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.String),
)

const isObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const objectAt = (value: Schema.Json | undefined) =>
  isObject(value) ? value : {}

const merge = (
  ...objects: ReadonlyArray<Schema.JsonObject>
): Schema.JsonObject =>
  Object.fromEntries(objects.flatMap((object) => Object.entries(object)))

const jsonFile = (value: Schema.Json) => `${JSON.stringify(value, null, 2)}\n`

const resolveVersions = (
  dependencies: Schema.JsonObject,
  catalog: Schema.JsonObject,
  label: string,
) =>
  Effect.gen(function* () {
    const fromWorkspace = Object.entries(dependencies).flatMap(
      ([name, specifier]) =>
        typeof specifier === "string" && specifier.startsWith("workspace:")
          ? [name]
          : [],
    )
    if (fromWorkspace.length > 0)
      return yield* Effect.fail(
        new Error(
          `${label} depends on ${fromWorkspace.join(", ")} from the workspace, which a standalone snapshot cannot install.`,
        ),
      )
    return yield* decodeVersions(
      yield* Effect.try({
        try: () => resolveCatalogDependencies(dependencies, catalog, label),
        catch: (cause) =>
          new Error(cause instanceof Error ? cause.message : String(cause)),
      }),
    )
  })

const standaloneManifest = (input: {
  readonly root: Schema.JsonObject
  readonly manifest: Schema.JsonObject
  readonly label: string
  readonly rootTools: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const catalog = objectAt(objectAt(input.root.workspaces).catalog)
    if (Object.keys(catalog).length === 0)
      return yield* Effect.fail(
        new Error("The root package.json has no workspaces.catalog."),
      )
    const declared = DEPENDENCY_FIELDS.flatMap((field) =>
      Object.keys(objectAt(input.manifest[field])),
    )
    const rootDeclared = merge(
      objectAt(input.root.dependencies),
      objectAt(input.root.devDependencies),
    )
    const tools: Record<string, Schema.Json> = {}
    for (const tool of input.rootTools) {
      const specifier = rootDeclared[tool]
      if (specifier === undefined)
        return yield* Effect.fail(
          new Error(
            `${input.label} takes ${tool} from the root package.json, which does not declare it.`,
          ),
        )
      if (declared.includes(tool))
        return yield* Effect.fail(
          new Error(
            `${input.label} declares ${tool} itself, so it is not a root tool.`,
          ),
        )
      tools[tool] = specifier
    }
    const fields: Record<string, Schema.Json> = {}
    for (const [field, value] of Object.entries(input.manifest)) {
      if (field === "private") continue
      fields[field] = DEPENDENCY_FIELDS.includes(field)
        ? yield* resolveVersions(objectAt(value), catalog, input.label)
        : value
    }
    if (Object.keys(tools).length > 0)
      fields.devDependencies = yield* resolveVersions(
        merge(objectAt(fields.devDependencies), tools),
        catalog,
        input.label,
      )
    const packageManager = input.root.packageManager
    if (fields.packageManager === undefined && packageManager !== undefined)
      fields.packageManager = packageManager
    return fields
  })

type FlattenedTsconfig = {
  readonly config: Schema.JsonObject
  readonly merged: boolean
  readonly extendsInPackage: string | undefined
}

const TSCONFIG_NAME = /^tsconfig.*\.json$/u

const flattenTsconfig = (input: {
  readonly file: string
  readonly subtree: string
  readonly inPackage: boolean
  readonly read: (file: string) => Effect.Effect<string, Error>
}): Effect.Effect<FlattenedTsconfig, Error, Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const config = yield* decodeObject(yield* input.read(input.file))
    const extended = config.extends
    if (extended === undefined)
      return { config, merged: false, extendsInPackage: undefined }
    if (typeof extended !== "string" || !extended.startsWith("."))
      return yield* Effect.fail(
        new Error(
          `${input.file} extends ${JSON.stringify(extended)}; a standalone snapshot follows only a relative path.`,
        ),
      )
    const baseFile = path.normalize(
      path.join(path.dirname(input.file), extended),
    )
    if (baseFile.startsWith(".."))
      return yield* Effect.fail(
        new Error(`${input.file} extends ${extended}, outside the repository.`),
      )
    if (baseFile.startsWith(`${input.subtree}/`)) {
      if (input.inPackage)
        return { config, merged: false, extendsInPackage: baseFile }
      return yield* Effect.fail(
        new Error(
          `${input.file} extends ${extended}, back inside ${input.subtree}, so it cannot be merged into the package.`,
        ),
      )
    }
    const base = (yield* flattenTsconfig({
      file: baseFile,
      subtree: input.subtree,
      inPackage: false,
      read: input.read,
    })).config
    const baseOptions = objectAt(base.compilerOptions)
    const relative = [
      ...BASE_RELATIVE_OPTIONS.filter((option) => option in baseOptions),
      ...BASE_RELATIVE_FIELDS.filter((field) => field in base),
    ]
    if (relative.length > 0)
      return yield* Effect.fail(
        new Error(
          `${baseFile} sets ${relative.join(", ")}, which are relative to it, so ${input.file} cannot take them in.`,
        ),
      )
    const merged: Record<string, Schema.Json> = {}
    for (const [field, value] of Object.entries(config))
      if (field !== "extends") merged[field] = value
    for (const [field, value] of Object.entries(base))
      if (!(field in merged)) merged[field] = value
    merged.compilerOptions = merge(
      baseOptions,
      objectAt(config.compilerOptions),
    )
    return { config: merged, merged: true, extendsInPackage: undefined }
  })

const standaloneTsconfigs = (input: {
  readonly subtree: string
  readonly files: ReadonlyArray<string>
  readonly read: (file: string) => Effect.Effect<string, Error>
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const included = new Set(input.files)
    const pending = input.files.filter((file) =>
      TSCONFIG_NAME.test(path.basename(file)),
    )
    const seen = new Set<string>()
    const rewritten: Array<StandaloneFile> = []
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (seen.has(file)) continue
      seen.add(file)
      const flattened = yield* flattenTsconfig({
        file: path.join(input.subtree, file),
        subtree: input.subtree,
        inPackage: true,
        read: input.read,
      })
      if (flattened.merged)
        rewritten.push({ path: file, content: jsonFile(flattened.config) })
      if (flattened.extendsInPackage === undefined) continue
      const next = path.relative(input.subtree, flattened.extendsInPackage)
      if (!included.has(next))
        return yield* Effect.fail(
          new Error(
            `${path.join(input.subtree, file)} extends ${next}, which the snapshot leaves out.`,
          ),
        )
      pending.push(next)
    }
    return rewritten.toSorted((left, right) =>
      left.path.localeCompare(right.path),
    )
  })

export const standalonePackageFiles = (input: {
  readonly subtree: string
  readonly files: ReadonlyArray<string>
  readonly standalone: StandalonePackage
  readonly read: (file: string) => Effect.Effect<string, Error>
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const manifestFile = path.join(input.subtree, "package.json")
    const manifest = yield* decodeObject(yield* input.read(manifestFile))
    const manifestName = manifest.name
    const label = typeof manifestName === "string" ? manifestName : manifestFile
    const standalone = yield* standaloneManifest({
      root: yield* decodeObject(yield* input.read("package.json")),
      manifest,
      label,
      rootTools: input.standalone.rootTools,
    })
    const tsconfigs = yield* standaloneTsconfigs({
      subtree: input.subtree,
      files: input.files,
      read: input.read,
    })
    return [
      { path: "package.json", content: jsonFile(standalone) },
      ...tsconfigs,
    ] satisfies ReadonlyArray<StandaloneFile>
  })
