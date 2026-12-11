import { decodeBoundedArchive } from "@outer/utils/bounded-archive"
import { createHash } from "node:crypto"
import {
  RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
  RuntimePackProvisionSchema,
  RuntimePackStaticManagedSourceSchema,
  runtimePackProvisionFingerprint,
  sanitizeRuntimePackManualRemediation,
  validateRuntimePackProvision,
  type RuntimePackManagedTarget,
  type RuntimePackStaticManagedSource,
  type RuntimePackProvision,
  type RuntimePackProvisionTarget,
} from "@outer/services/runtime-executable"
import { Data, Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

export type RuntimePackProvisionRefreshSource =
  | {
      readonly kind: "https-archive"
      readonly url: string
      readonly redirectOrigins?: ReadonlyArray<string>
      readonly mediaType: string
      readonly immutability:
        | { readonly kind: "version"; readonly value: string }
        | { readonly kind: "content-address"; readonly value: string }
    }
  | {
      readonly kind: "npm-package"
      readonly packageName: string
      readonly version: string
      readonly lifecycleScripts: ReadonlyArray<string>
    }

export type RuntimePackProvisionRefreshInput = {
  readonly provision: RuntimePackProvisionRefreshBoundaryValue
  readonly target: RuntimePackProvisionTarget
  readonly source: RuntimePackProvisionRefreshSource
  readonly sourceBytes: Uint8Array
  readonly extractedTreeRoot?: string
  readonly entrypoints: RuntimePackManagedTarget["entrypoints"]
  readonly maximumFiles?: number
  readonly maximumBytes?: number
}

const RuntimePackProvisionRefreshBoundarySchema = Schema.Unknown
type RuntimePackProvisionRefreshBoundaryValue = Schema.Schema.Type<
  typeof RuntimePackProvisionRefreshBoundarySchema
>

export type RuntimePackProvisionRefreshResult = {
  readonly provision: RuntimePackProvision
  readonly provisionFingerprint: `sha256:${string}`
  readonly changed: boolean
}

export class RuntimePackProvisionRefreshError extends Data.TaggedError(
  "RuntimePackProvisionRefreshError",
)<{
  readonly code:
    | "invalid_archive"
    | "invalid_provision"
    | "lock_mismatch"
    | "mutable_source"
    | "package_scripts"
    | "unsafe_tree"
    | "closure_mismatch"
    | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

function refreshError(
  code: RuntimePackProvisionRefreshError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackProvisionRefreshError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function sha256(bytes: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`
}

export function runtimePackSourceBytesSha256(bytes: Uint8Array) {
  return sha256(bytes)
}

function sameTarget(
  left: RuntimePackProvisionTarget,
  right: RuntimePackProvisionTarget,
) {
  return (
    left.platform === right.platform &&
    left.architecture === right.architecture &&
    left.compatibilityTier === right.compatibilityTier
  )
}

function managedSource(
  source: RuntimePackProvisionRefreshSource,
  sourceBytes: Uint8Array,
): Effect.Effect<
  RuntimePackStaticManagedSource,
  RuntimePackProvisionRefreshError
> {
  if (source.kind === "npm-package") {
    if (source.lifecycleScripts.length > 0) {
      return Effect.fail(
        refreshError(
          "package_scripts",
          "Runtime-pack npm recipes cannot depend on package lifecycle scripts.",
        ),
      )
    }
    return Schema.decodeUnknownEffect(RuntimePackStaticManagedSourceSchema)({
      kind: "npm-package",
      packageName: source.packageName,
      version: source.version,
      integrity: `sha512-${createHash("sha512").update(sourceBytes).digest("base64")}`,
      tarballSha256: sha256(sourceBytes),
      bytes: sourceBytes.byteLength,
    }).pipe(
      Effect.mapError((cause) =>
        refreshError(
          "mutable_source",
          "Runtime-pack npm source metadata is invalid.",
          cause,
        ),
      ),
    )
  }
  const pinned =
    source.immutability.kind === "version"
      ? source.immutability.value
      : source.immutability.value.replace(/^sha256:/u, "")
  let pathname: string
  try {
    const url = new URL(source.url)
    if (url.protocol !== "https:") {
      return Effect.fail(
        refreshError(
          "mutable_source",
          "Runtime-pack archive source must use HTTPS.",
        ),
      )
    }
    pathname = decodeURIComponent(url.pathname)
  } catch (cause) {
    return Effect.fail(
      refreshError(
        "mutable_source",
        "Runtime-pack archive URL is invalid.",
        cause,
      ),
    )
  }
  if (!pathname.includes(pinned)) {
    return Effect.fail(
      refreshError(
        "mutable_source",
        "Runtime-pack archive URL does not carry its immutable lock.",
      ),
    )
  }
  return Schema.decodeUnknownEffect(RuntimePackStaticManagedSourceSchema)({
    ...source,
    bytes: sourceBytes.byteLength,
    sha256: sha256(sourceBytes),
  }).pipe(
    Effect.mapError((cause) =>
      refreshError(
        "mutable_source",
        "Runtime-pack archive source metadata is invalid.",
        cause,
      ),
    ),
  )
}

function inventoryTree(input: {
  readonly root: string
  readonly maximumFiles: number
  readonly maximumBytes: number
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = yield* fileSystem
      .realPath(input.root)
      .pipe(
        Effect.mapError((cause) =>
          refreshError(
            "io",
            "Runtime-pack extracted tree is unavailable.",
            cause,
          ),
        ),
      )
    const files: Array<{
      path: string
      sha256: `sha256:${string}`
      bytes: number
      executable: boolean
    }> = []
    let totalBytes = 0
    const visit = (
      current: string,
    ): Effect.Effect<void, RuntimePackProvisionRefreshError> =>
      Effect.gen(function* () {
        if (
          yield* Effect.match(fileSystem.readLink(current), {
            onFailure: () => false,
            onSuccess: () => true,
          })
        ) {
          return yield* Effect.fail(
            refreshError(
              "unsafe_tree",
              "Runtime-pack source tree contains a link.",
            ),
          )
        }
        const stat = yield* fileSystem
          .stat(current)
          .pipe(
            Effect.mapError((cause) =>
              refreshError(
                "io",
                "Runtime-pack source tree cannot be inspected.",
                cause,
              ),
            ),
          )
        if (stat.type === "Directory") {
          for (const entry of (yield* fileSystem.readDirectory(
            current,
          )).sort()) {
            yield* visit(path.join(current, entry))
          }
          return yield* Effect.void
        }
        if (stat.type !== "File") {
          return yield* Effect.fail(
            refreshError(
              "unsafe_tree",
              "Runtime-pack source tree contains a special file.",
            ),
          )
        }
        const relative = path.relative(root, current).replace(/\\/gu, "/")
        if (
          !relative ||
          relative === ".." ||
          relative.startsWith("../") ||
          path.isAbsolute(relative)
        ) {
          return yield* Effect.fail(
            refreshError(
              "unsafe_tree",
              "Runtime-pack source tree escaped its root.",
            ),
          )
        }
        if (
          files.length + 1 > input.maximumFiles ||
          totalBytes + Number(stat.size) > input.maximumBytes
        ) {
          return yield* Effect.fail(
            refreshError(
              "unsafe_tree",
              "Runtime-pack source tree exceeds its bounds.",
            ),
          )
        }
        const bytes = yield* fileSystem.readFile(current)
        totalBytes += bytes.byteLength
        files.push({
          path: relative,
          sha256: sha256(bytes),
          bytes: bytes.byteLength,
          executable: (stat.mode & 0o111) !== 0,
        })
        if (
          files.length > input.maximumFiles ||
          totalBytes > input.maximumBytes
        ) {
          return yield* Effect.fail(
            refreshError(
              "unsafe_tree",
              "Runtime-pack source tree exceeds its bounds.",
            ),
          )
        }
        return yield* Effect.void
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackProvisionRefreshError
            ? cause
            : refreshError(
                "io",
                "Runtime-pack source tree could not be inventoried.",
                cause,
              ),
        ),
      )
    yield* visit(root)
    if (files.length === 0 || totalBytes === 0) {
      return yield* Effect.fail(
        refreshError("closure_mismatch", "Runtime-pack source tree is empty."),
      )
    }
    const folded = new Set<string>()
    for (const file of files) {
      const key = file.path.normalize("NFC").toLocaleLowerCase("en-US")
      if (folded.has(key)) {
        return yield* Effect.fail(
          refreshError(
            "unsafe_tree",
            "Runtime-pack source tree has a case collision.",
          ),
        )
      }
      folded.add(key)
    }
    return { files, totalBytes }
  })
}

const NpmRefreshPackageManifestSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})
const npmLifecycleScriptNames = new Set([
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "prepublish",
])

export type RuntimePackSourceArchiveInventory = {
  readonly source: Exclude<
    RuntimePackStaticManagedSource,
    { readonly kind: "bundled-runtime-executable" }
  >
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly sha256: `sha256:${string}`
    readonly bytes: number
    readonly executable: boolean
  }>
  readonly totalBytes: number
}

export function inventoryRuntimePackSourceArchive(input: {
  readonly source: RuntimePackProvisionRefreshSource
  readonly sourceBytes: Uint8Array
  readonly maximumFiles?: number
  readonly maximumBytes?: number
}): Effect.Effect<
  RuntimePackSourceArchiveInventory,
  RuntimePackProvisionRefreshError
> {
  return Effect.gen(function* () {
    const source = yield* managedSource(input.source, input.sourceBytes)
    if (
      source.kind === "bundled-runtime-executable" ||
      source.kind === "local-directory" ||
      source.kind === "https-objects"
    )
      return yield* Effect.fail(
        refreshError(
          "invalid_provision",
          "Bundled executables and local directories are not downloadable plugin sources.",
        ),
      )
    const archive = yield* decodeBoundedArchive({
      bytes: input.sourceBytes,
      mediaType:
        source.kind === "npm-package" ? "application/gzip" : source.mediaType,
      stripRoot: source.kind === "npm-package" ? "package" : null,
      maximumFiles: input.maximumFiles ?? 10_000,
      maximumExpandedBytes: input.maximumBytes ?? 1_000_000_000,
    }).pipe(
      Effect.mapError((cause) =>
        refreshError("invalid_archive", cause.message, cause),
      ),
    )
    const files = archive
      .map((file) => ({
        path: file.path,
        sha256: sha256(file.bytes),
        bytes: file.bytes.byteLength,
        executable: file.executable,
      }))
      .sort((left, right) => left.path.localeCompare(right.path))
    if (source.kind === "npm-package") {
      const packageFile = archive.find((file) => file.path === "package.json")
      const packageManifest = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(NpmRefreshPackageManifestSchema),
      )(packageFile ? new TextDecoder().decode(packageFile.bytes) : "").pipe(
        Effect.mapError((cause) =>
          refreshError(
            "lock_mismatch",
            "Runtime-pack npm archive has no exact package identity.",
            cause,
          ),
        ),
      )
      if (
        packageManifest.name !== source.packageName ||
        packageManifest.version !== source.version
      )
        return yield* Effect.fail(
          refreshError(
            "lock_mismatch",
            "Runtime-pack npm archive disagrees with its package lock.",
          ),
        )
      if (
        Object.keys(packageManifest.scripts ?? {}).some((name) =>
          npmLifecycleScriptNames.has(name),
        )
      )
        return yield* Effect.fail(
          refreshError(
            "package_scripts",
            "Runtime-pack npm archive declares package lifecycle scripts.",
          ),
        )
    }
    return {
      source,
      files,
      totalBytes: files.reduce((total, file) => total + file.bytes, 0),
    }
  })
}

export function refreshRuntimePackProvision(
  input: RuntimePackProvisionRefreshInput,
) {
  return Effect.gen(function* () {
    const provision = yield* Schema.decodeUnknownEffect(
      RuntimePackProvisionSchema,
      { onExcessProperty: "error" },
    )(input.provision).pipe(
      Effect.mapError((cause) =>
        refreshError(
          "invalid_provision",
          "Runtime-pack provision is invalid.",
          cause,
        ),
      ),
    )
    const { source, files, totalBytes } =
      yield* inventoryRuntimePackSourceArchive(input)
    const tree = { files, totalBytes }
    if (input.extractedTreeRoot !== undefined) {
      const extracted = yield* inventoryTree({
        root: input.extractedTreeRoot,
        maximumFiles: input.maximumFiles ?? 10_000,
        maximumBytes: input.maximumBytes ?? 1_000_000_000,
      })
      const extractedByPath = new Map(
        extracted.files.map((file) => [file.path, file]),
      )
      if (
        extracted.files.length !== files.length ||
        files.some((file) => {
          const actual = extractedByPath.get(file.path)
          return (
            !actual ||
            actual.sha256 !== file.sha256 ||
            actual.bytes !== file.bytes ||
            actual.executable !== file.executable
          )
        })
      )
        return yield* Effect.fail(
          refreshError(
            "closure_mismatch",
            "Runtime-pack extracted tree does not match the exact source archive.",
          ),
        )
    }
    const paths = new Map(tree.files.map((file) => [file.path, file]))
    for (const entrypoint of input.entrypoints) {
      const file = paths.get(entrypoint.path)
      if (!file || (entrypoint.kind === "executable" && !file.executable)) {
        return yield* Effect.fail(
          refreshError(
            "closure_mismatch",
            `Runtime-pack entrypoint ${entrypoint.name} is missing or not executable.`,
          ),
        )
      }
    }
    const candidate = yield* validateRuntimePackProvision({
      ...provision,
      schemaVersion: RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
      managedTargets: [
        ...provision.managedTargets.filter(
          (managed) => !sameTarget(managed.target, input.target),
        ),
        {
          target: input.target,
          source,
          files: tree.files,
          entrypoints: input.entrypoints,
          totalBytes: tree.totalBytes,
        },
      ],
    }).pipe(
      Effect.mapError((cause) =>
        refreshError(
          "closure_mismatch",
          "Refreshed runtime-pack recipe is incoherent.",
          cause,
        ),
      ),
    )
    const before = runtimePackProvisionFingerprint(provision)
    const after = runtimePackProvisionFingerprint(candidate)
    return {
      provision: candidate,
      provisionFingerprint: after,
      changed: before !== after,
    } satisfies RuntimePackProvisionRefreshResult
  })
}

export function verifyWitnessOnlyRuntimePackProvision(
  provision: RuntimePackProvisionRefreshBoundaryValue,
) {
  return Effect.gen(function* () {
    const decoded = yield* validateRuntimePackProvision(provision).pipe(
      Effect.mapError((cause) =>
        refreshError(
          "invalid_provision",
          "Runtime-pack provision is invalid.",
          cause,
        ),
      ),
    )
    if (
      decoded.managedTargets.length !== 0 ||
      decoded.ambientWitnesses.length === 0
    ) {
      return yield* Effect.fail(
        refreshError(
          "invalid_provision",
          "Witness-only verification requires zero managed targets and at least one witness.",
        ),
      )
    }
    if (decoded.manualRemediation) {
      yield* Effect.suspend(() =>
        sanitizeRuntimePackManualRemediation(decoded.manualRemediation!),
      ).pipe(
        Effect.mapError((cause) =>
          refreshError(
            "invalid_provision",
            "Runtime-pack manual remediation is unsafe.",
            cause,
          ),
        ),
      )
    }
    return {
      provision: decoded,
      provisionFingerprint: runtimePackProvisionFingerprint(decoded),
    }
  })
}

export function verifyRuntimePackProvisionRefresh(
  input: RuntimePackProvisionRefreshInput,
) {
  return refreshRuntimePackProvision(input).pipe(
    Effect.flatMap((result) =>
      result.changed
        ? Effect.fail(
            refreshError(
              "lock_mismatch",
              "Runtime-pack provision pins do not match the resolved source and closure.",
            ),
          )
        : Effect.succeed(result),
    ),
  )
}
