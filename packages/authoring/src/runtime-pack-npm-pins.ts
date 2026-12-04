import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import {
  inventoryRuntimePackSourceArchive,
  RuntimePackProvisionRefreshError,
} from "#outer-authoring/runtime-pack-provision-refresh"
import {
  RUNTIME_PACK_SOURCE_ASSET_TIMEOUT_MILLISECONDS,
  RuntimePackProvisionSourceClient,
  readRuntimePackSourceBytes,
} from "#outer-authoring/runtime-pack-provision-verification"

const RUNTIME_PACK_NPM_PINS_SCHEMA_VERSION =
  "outer.runtime-pack-npm-pins.v1" as const

const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const PackageNameSchema = Schema.String.check(
  Schema.isPattern(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u),
)
const ExactVersionSchema = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
)
const PlatformSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
)

const RuntimePackNpmPinnedPackageSchema = Schema.Struct({
  packageName: PackageNameSchema,
  version: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  integrity: Schema.String.check(
    Schema.isPattern(/^sha512-[A-Za-z0-9+/]+={0,2}$/u),
  ),
  tarballSha256: Sha256Schema,
  bytes: PositiveIntegerSchema,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String.check(Schema.isMinLength(1)),
      sha256: Sha256Schema,
      bytes: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      executable: Schema.Boolean,
    }),
  ).check(Schema.isMinLength(1)),
  totalBytes: PositiveIntegerSchema,
})
type RuntimePackNpmPinnedPackage = Schema.Schema.Type<
  typeof RuntimePackNpmPinnedPackageSchema
>

export const RuntimePackNpmPinsSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_NPM_PINS_SCHEMA_VERSION),
  packageName: PackageNameSchema,
  version: ExactVersionSchema,
  package: Schema.optional(RuntimePackNpmPinnedPackageSchema),
  platforms: Schema.Record(PlatformSchema, RuntimePackNpmPinnedPackageSchema),
})
type RuntimePackNpmPins = Schema.Schema.Type<typeof RuntimePackNpmPinsSchema>

const NpmVersionDocumentSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  dist: Schema.Struct({ integrity: Schema.String }),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})

function pinError(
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

export const RUNTIME_PACK_NPM_PLATFORM_STYLES = [
  "package-suffix",
  "version-suffix",
] as const
export type RuntimePackNpmPlatformStyle =
  (typeof RUNTIME_PACK_NPM_PLATFORM_STYLES)[number]

function runtimePackNpmPlatformPackage(input: {
  readonly packageName: string
  readonly version: string
  readonly platform: string
  readonly style: RuntimePackNpmPlatformStyle
}) {
  return input.style === "version-suffix"
    ? {
        packageName: input.packageName,
        version: `${input.version}-${input.platform}`,
        recordVersion: true,
      }
    : {
        packageName: `${input.packageName}-${input.platform}`,
        version: input.version,
        recordVersion: false,
      }
}

function npmVersionDocumentUrl(packageName: string, version: string) {
  return `https://registry.npmjs.org/${packageName.replace("/", "%2F")}/${version}`
}

function readPublishedVersionDocument(packageName: string, version: string) {
  return Effect.gen(function* () {
    const client = yield* RuntimePackProvisionSourceClient
    const response = yield* client.get({
      url: npmVersionDocumentUrl(packageName, version),
      maximumBytes: 1_048_576,
    })
    if (response.status !== 200)
      return yield* Effect.fail(
        pinError(
          "io",
          `npm registry did not publish ${packageName}@${version} (HTTP ${response.status}).`,
        ),
      )
    const document = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(NpmVersionDocumentSchema),
    )(new TextDecoder().decode(response.bytes)).pipe(
      Effect.mapError((cause) =>
        pinError(
          "lock_mismatch",
          `npm registry metadata for ${packageName}@${version} is malformed.`,
          cause,
        ),
      ),
    )
    if (document.name !== packageName || document.version !== version)
      return yield* Effect.fail(
        pinError(
          "lock_mismatch",
          `npm registry metadata for ${packageName}@${version} names a different package.`,
        ),
      )
    return document
  })
}

function readPublishedIntegrity(packageName: string, version: string) {
  return readPublishedVersionDocument(packageName, version).pipe(
    Effect.map((document) => document.dist.integrity),
  )
}

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

function declaredModule(name: string, spec: string) {
  const aliased = /^npm:((?:@[^/@]+\/)?[^@]+)@(.+)$/u.exec(spec)
  const module =
    aliased?.[1] !== undefined && aliased[2] !== undefined
      ? { packageName: aliased[1], version: aliased[2] }
      : { packageName: name, version: spec }
  return EXACT_SEMVER.test(module.version) ? module : undefined
}

export function unsatisfiedSupportModules(input: {
  readonly declared: Readonly<Record<string, string>>
  readonly required: Readonly<Record<string, string>>
}): ReadonlyArray<string> {
  return Object.entries(input.declared).flatMap(([name, spec]) => {
    const module = declaredModule(name, spec)
    if (module === undefined) return []
    const range = input.required[module.packageName]
    if (range === undefined) return []
    return Bun.semver.satisfies(module.version, range)
      ? []
      : [`${name} ${spec} does not satisfy ${module.packageName}@${range}`]
  })
}

export function readPublishedDependencies(
  packageName: string,
  version: string,
) {
  return readPublishedVersionDocument(packageName, version).pipe(
    Effect.map((document) => document.dependencies ?? {}),
  )
}

export function resolveRuntimePackNpmPins(input: {
  readonly packageName: string
  readonly version: string
  readonly platforms: ReadonlyArray<string>
  readonly maximumDownloadBytes: number
  readonly maximumExpandedBytes: number
  readonly includePackage?: boolean
  readonly platformStyle?: RuntimePackNpmPlatformStyle
}) {
  return Effect.gen(function* () {
    if (
      (input.platforms.length === 0 && input.includePackage !== true) ||
      new Set(input.platforms).size !== input.platforms.length
    )
      return yield* Effect.fail(
        pinError(
          "invalid_provision",
          "Runtime-pack npm pins need the package or at least one unique platform package.",
        ),
      )
    const platforms: Record<string, RuntimePackNpmPinnedPackage> = {}
    for (const platform of [...input.platforms].sort())
      platforms[platform] = yield* pinNpmPackage({
        ...runtimePackNpmPlatformPackage({
          packageName: input.packageName,
          version: input.version,
          platform,
          style: input.platformStyle ?? "package-suffix",
        }),
        maximumDownloadBytes: input.maximumDownloadBytes,
        maximumExpandedBytes: input.maximumExpandedBytes,
      })
    const rootPackage =
      input.includePackage === true
        ? yield* pinNpmPackage({
            packageName: input.packageName,
            version: input.version,
            maximumDownloadBytes: input.maximumDownloadBytes,
            maximumExpandedBytes: input.maximumExpandedBytes,
          })
        : undefined
    return yield* Schema.decodeUnknownEffect(RuntimePackNpmPinsSchema)({
      schemaVersion: RUNTIME_PACK_NPM_PINS_SCHEMA_VERSION,
      packageName: input.packageName,
      version: input.version,
      ...(rootPackage === undefined ? {} : { package: rootPackage }),
      platforms,
    }).pipe(
      Effect.mapError((cause) =>
        pinError(
          "invalid_provision",
          "Resolved runtime-pack npm pins are malformed.",
          cause,
        ),
      ),
    )
  })
}

function pinNpmPackage(input: {
  readonly packageName: string
  readonly version: string
  readonly recordVersion?: boolean
  readonly maximumDownloadBytes: number
  readonly maximumExpandedBytes: number
}) {
  return Effect.gen(function* () {
    const packageName = input.packageName
    const source = {
      kind: "npm-package" as const,
      packageName,
      version: input.version,
      lifecycleScripts: [],
    }
    const publishedIntegrity = yield* readPublishedIntegrity(
      packageName,
      input.version,
    )
    const sourceBytes = yield* readRuntimePackSourceBytes({
      source,
      maximumBytes: input.maximumDownloadBytes,
      timeoutMilliseconds: RUNTIME_PACK_SOURCE_ASSET_TIMEOUT_MILLISECONDS,
    })
    const inventory = yield* inventoryRuntimePackSourceArchive({
      source,
      sourceBytes,
      maximumBytes: input.maximumExpandedBytes,
    })
    if (inventory.source.kind !== "npm-package")
      return yield* Effect.fail(
        pinError(
          "invalid_provision",
          `${packageName}@${input.version} did not inventory as an npm package.`,
        ),
      )
    if (inventory.source.integrity !== publishedIntegrity)
      return yield* Effect.fail(
        pinError(
          "lock_mismatch",
          `${packageName}@${input.version} bytes do not match the integrity npm publishes.`,
        ),
      )
    return {
      packageName,
      ...(input.recordVersion === true ? { version: input.version } : {}),
      integrity: inventory.source.integrity,
      tarballSha256: inventory.source.tarballSha256,
      bytes: inventory.source.bytes,
      files: inventory.files,
      totalBytes: inventory.totalBytes,
    } satisfies RuntimePackNpmPinnedPackage
  })
}

export function runtimePackNpmPinsEqual(
  left: RuntimePackNpmPins,
  right: RuntimePackNpmPins,
) {
  return canonicalJson(left) === canonicalJson(right)
}

export const RUNTIME_PACK_NPM_PINS_EXPORT = "runtimePackNpmPins"

export function renderRuntimePackNpmPinsModule(pins: RuntimePackNpmPins) {
  return `export const ${RUNTIME_PACK_NPM_PINS_EXPORT} = ${JSON.stringify(pins, null, 2)} as const\n`
}
