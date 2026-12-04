import { Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

export const DEPENDENCY_SECTION_KEYS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const

const BUNDLED_DEPENDENCY_SECTION_KEYS = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
] as const
const BUNDLED_DEPENDENCY_SECTION_KEY_SET = new Set<string>(
  BUNDLED_DEPENDENCY_SECTION_KEYS,
)
export const WorkspacePackageJsonSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type WorkspacePackageJson = Schema.Schema.Type<
  typeof WorkspacePackageJsonSchema
>
const decodeWorkspacePackageJsonOption = Schema.decodeUnknownOption(
  WorkspacePackageJsonSchema,
)
const decodeWorkspacePackageJsonSource = Schema.decodeUnknownEffect(
  Schema.fromJsonString(WorkspacePackageJsonSchema),
)

export type WorkspacePackageRecord = {
  readonly packageName: string
  readonly packageRootPath: string
  readonly version: string | null
  readonly packageJson: WorkspacePackageJson
}

export type WorkspaceCatalogs = {
  readonly defaultCatalog: Map<string, string>
  readonly namedCatalogs: Map<string, Map<string, string>>
}

export type NormalizedDependencyMetadata = {
  readonly declaredDependencies: Record<string, string>
  readonly bundledPackageNames: string[]
  readonly installDependencies: Partial<
    Record<(typeof DEPENDENCY_SECTION_KEYS)[number], Record<string, string>>
  >
}

export type PrepareLocalDependencyResolver = {
  readonly workspaceRoot: string
  readonly catalogs: WorkspaceCatalogs
  readonly workspacePackages: Map<string, WorkspacePackageRecord>
  readonly resolveCatalogSpecifier: (
    packageName: string,
    specifier: string,
  ) => string
  readonly normalizeDependencyMetadata: (
    packageJson: WorkspacePackageJson,
  ) => NormalizedDependencyMetadata
}

function readStringRecord(
  value: WorkspacePackageJson[string],
): Record<string, string> {
  const decoded = decodeWorkspacePackageJsonOption(value)
  if (Option.isNone(decoded)) return {}
  return Object.fromEntries(
    Object.entries(decoded.value).flatMap(([key, entry]) =>
      Predicate.isString(entry) && entry.trim() ? [[key, entry.trim()]] : [],
    ),
  )
}

function decodeJsonRecord(input: {
  readonly label: string
  readonly source: string
}) {
  return decodeWorkspacePackageJsonSource(input.source).pipe(
    Effect.mapError(
      (cause) =>
        new Error(`${input.label} must contain a valid JSON object.`, {
          cause,
        }),
    ),
  )
}

function readJsonRecord(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* decodeJsonRecord({
      label: filePath,
      source: yield* fileSystem.readFileString(filePath),
    })
  })
}

function exists(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* Effect.match(fileSystem.exists(filePath), {
      onFailure: () => false,
      onSuccess: (value) => value,
    })
  })
}

function workspaceConfig(rootPackageJson: WorkspacePackageJson) {
  const workspaces = decodeWorkspacePackageJsonOption(
    rootPackageJson.workspaces,
  )
  return Option.isSome(workspaces) ? workspaces.value : rootPackageJson
}

export function findWorkspaceRoot(startDir: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    let current = path.resolve(startDir)
    while (true) {
      const packageJsonPath = path.join(current, "package.json")
      if (yield* exists(packageJsonPath)) {
        const packageJson = yield* readJsonRecord(packageJsonPath)
        const workspaces = workspaceConfig(packageJson)
        if (Array.isArray(workspaces.packages)) return current
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return yield* Effect.fail(
          new Error(`Unable to find workspace root from ${startDir}.`),
        )
      }
      current = parent
    }
  })
}

function readWorkspaceCatalogs(
  rootPackageJson: WorkspacePackageJson,
): WorkspaceCatalogs {
  const workspaces = workspaceConfig(rootPackageJson)
  const defaultCatalog = new Map<string, string>(
    Object.entries(readStringRecord(workspaces.catalog)),
  )
  const namedCatalogs = new Map<string, Map<string, string>>()
  const decodedCatalogs = decodeWorkspacePackageJsonOption(workspaces.catalogs)
  const catalogs = Option.isSome(decodedCatalogs) ? decodedCatalogs.value : null
  for (const [name, value] of Object.entries(catalogs ?? {})) {
    namedCatalogs.set(
      name,
      new Map<string, string>(Object.entries(readStringRecord(value))),
    )
  }
  return { defaultCatalog, namedCatalogs }
}

function readVersion(packageJson: WorkspacePackageJson): string | null {
  return Predicate.isString(packageJson.version) && packageJson.version.trim()
    ? packageJson.version.trim()
    : null
}

function readWorkspacePackage(packageRootPath: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const packageJsonPath = path.join(packageRootPath, "package.json")
    if (!(yield* exists(packageJsonPath))) return undefined
    const packageJson = yield* readJsonRecord(packageJsonPath)
    const packageName =
      Predicate.isString(packageJson.name) && packageJson.name.trim()
        ? packageJson.name.trim()
        : null
    return packageName
      ? ({
          packageName,
          packageRootPath,
          version: readVersion(packageJson),
          packageJson,
        } satisfies WorkspacePackageRecord)
      : undefined
  })
}

function expandWorkspacePattern(input: {
  readonly workspaceRoot: string
  readonly pattern: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const pattern = input.pattern.trim()
    if (!pattern || pattern.startsWith("!")) return Array<string>()
    if (!pattern.endsWith("/*")) {
      const candidate = path.resolve(input.workspaceRoot, pattern)
      return (yield* exists(path.join(candidate, "package.json")))
        ? [candidate]
        : []
    }
    const baseDir = path.resolve(input.workspaceRoot, pattern.slice(0, -2))
    if (!(yield* exists(baseDir))) return Array<string>()
    const roots: string[] = []
    for (const entry of yield* fileSystem.readDirectory(baseDir)) {
      const candidate = path.join(baseDir, entry)
      const stat = yield* Effect.match(fileSystem.stat(candidate), {
        onFailure: () => undefined,
        onSuccess: (value) => value,
      })
      if (
        stat?.type === "Directory" &&
        (yield* exists(path.join(candidate, "package.json")))
      ) {
        roots.push(candidate)
      }
    }
    return roots
  })
}

function discoverWorkspacePackages(input: {
  readonly workspaceRoot: string
  readonly rootPackageJson: WorkspacePackageJson
}) {
  return Effect.gen(function* () {
    const workspaces = workspaceConfig(input.rootPackageJson)
    const patterns = Array.isArray(workspaces.packages)
      ? workspaces.packages.flatMap((entry) =>
          Predicate.isString(entry) && entry.trim() ? [entry.trim()] : [],
        )
      : []
    const packages = new Map<string, WorkspacePackageRecord>()
    for (const pattern of patterns) {
      for (const packageRootPath of yield* expandWorkspacePattern({
        workspaceRoot: input.workspaceRoot,
        pattern,
      })) {
        const record = yield* readWorkspacePackage(packageRootPath)
        if (record) packages.set(record.packageName, record)
      }
    }
    return packages
  })
}

export function createPrepareLocalDependencyResolver(input: {
  readonly packageRoot: string
  readonly workspaceRoot?: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const workspaceRoot =
      input.workspaceRoot ?? (yield* findWorkspaceRoot(input.packageRoot))
    const rootPackageJson = yield* readJsonRecord(
      path.join(workspaceRoot, "package.json"),
    )
    const catalogs = readWorkspaceCatalogs(rootPackageJson)
    const workspacePackages = yield* discoverWorkspacePackages({
      workspaceRoot,
      rootPackageJson,
    })
    const resolveCatalogSpecifier = (
      packageName: string,
      specifier: string,
    ) => {
      const value = specifier.trim()
      if (!value.startsWith("catalog:")) return value
      const catalogName = value.slice("catalog:".length)
      const catalog = catalogName
        ? catalogs.namedCatalogs.get(catalogName)
        : catalogs.defaultCatalog
      if (!catalog) {
        throw new Error(`No workspace catalog "${catalogName}" found.`)
      }
      const resolved = catalog.get(packageName)
      if (!resolved) {
        throw new Error(
          `No catalog entry "${packageName}" was found for catalog "${catalogName || "default"}".`,
        )
      }
      return resolved
    }
    const normalizeDependencyMetadata = (
      packageJson: WorkspacePackageJson,
    ): NormalizedDependencyMetadata => {
      const declaredDependencies: Record<string, string> = {}
      const bundledPackageNames = new Set<string>()
      const installDependencies: NormalizedDependencyMetadata["installDependencies"] =
        {}
      for (const sectionKey of DEPENDENCY_SECTION_KEYS) {
        const nextSection: Record<string, string> = {}
        for (const [packageName, specifier] of Object.entries(
          readStringRecord(packageJson[sectionKey]),
        )) {
          const normalized = resolveCatalogSpecifier(packageName, specifier)
          if (BUNDLED_DEPENDENCY_SECTION_KEY_SET.has(sectionKey)) {
            declaredDependencies[packageName] = normalized
            bundledPackageNames.add(packageName)
          } else {
            nextSection[packageName] = normalized
          }
        }
        if (Object.keys(nextSection).length > 0) {
          installDependencies[sectionKey] = nextSection
        }
      }
      return {
        declaredDependencies,
        bundledPackageNames: [...bundledPackageNames].sort((left, right) =>
          left.localeCompare(right),
        ),
        installDependencies,
      }
    }
    return {
      workspaceRoot,
      catalogs,
      workspacePackages,
      resolveCatalogSpecifier,
      normalizeDependencyMetadata,
    } satisfies PrepareLocalDependencyResolver
  })
}
