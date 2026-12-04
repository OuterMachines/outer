#!/usr/bin/env bun
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { pathToFileURL } from "node:url"
import {
  RUNTIME_PACK_NPM_PINS_EXPORT,
  RUNTIME_PACK_NPM_PLATFORM_STYLES,
  type RuntimePackNpmPlatformStyle,
  RuntimePackNpmPinsSchema,
  readPublishedDependencies,
  renderRuntimePackNpmPinsModule,
  resolveRuntimePackNpmPins,
  runtimePackNpmPinsEqual,
  unsatisfiedSupportModules,
} from "#outer-authoring/runtime-pack-npm-pins"
import { RuntimePackProvisionRefreshError } from "#outer-authoring/runtime-pack-provision-refresh"
import { runtimePackProvisionSourceClientLayer } from "#outer-authoring/runtime-pack-provision-verification"

type CliInput = {
  readonly manifestPath: string
  readonly packageName: string
  readonly platforms: ReadonlyArray<string>
  readonly outputPath: string
  readonly check: boolean
  readonly includePackage: boolean
  readonly platformStyle: RuntimePackNpmPlatformStyle
}

function isPlatformStyle(value: string): value is RuntimePackNpmPlatformStyle {
  return RUNTIME_PACK_NPM_PLATFORM_STYLES.some((style) => style === value)
}

function parseCli(arguments_: ReadonlyArray<string>): CliInput {
  let manifestPath = ""
  let packageName = ""
  let outputPath = ""
  let check = false
  let includePackage = false
  let platformStyle: RuntimePackNpmPlatformStyle = "package-suffix"
  const platforms: string[] = []
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index]
    if (argument === "--manifest") manifestPath = arguments_[++index] ?? ""
    else if (argument === "--package") packageName = arguments_[++index] ?? ""
    else if (argument === "--platform")
      platforms.push(arguments_[++index] ?? "")
    else if (argument === "--output") outputPath = arguments_[++index] ?? ""
    else if (argument === "--check") check = true
    else if (argument === "--with-package") includePackage = true
    else if (argument === "--platform-style") {
      const style = arguments_[++index] ?? ""
      if (!isPlatformStyle(style))
        throw new Error(`Unknown npm platform style: ${style}`)
      platformStyle = style
    } else throw new Error(`Unknown runtime-pack npm pin argument: ${argument}`)
  }
  if (
    !manifestPath ||
    !packageName ||
    !outputPath ||
    (platforms.length === 0 && !includePackage)
  )
    throw new Error(
      "--manifest, --package, --output, and --with-package or at least one --platform are required.",
    )
  return {
    manifestPath,
    packageName,
    platforms,
    outputPath,
    check,
    includePackage,
    platformStyle,
  }
}

const PackageManifestSchema = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
  peerDependencies: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
})

function cliError(message: string, cause?: unknown) {
  return new RuntimePackProvisionRefreshError({
    code: "invalid_provision",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function declaredExactPackageVersion(
  manifest: Schema.Schema.Type<typeof PackageManifestSchema>,
  packageName: string,
) {
  const declared = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ].flatMap((section) => {
    const value = section?.[packageName]
    return value === undefined ? [] : [value]
  })
  const [version] = declared
  return declared.length === 1 &&
    version !== undefined &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version)
    ? Effect.succeed(version)
    : Effect.fail(
        cliError(
          `${packageName} must be declared exactly once with an exact version.`,
        ),
      )
}

export function runRuntimePackNpmPinsCli(input: CliInput) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const manifest = yield* fileSystem
      .readFileString(path.resolve(input.manifestPath))
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(PackageManifestSchema),
          ),
        ),
        Effect.mapError((cause) =>
          cliError("Package manifest could not be read.", cause),
        ),
      )
    const version = yield* declaredExactPackageVersion(
      manifest,
      input.packageName,
    )
    const pins = yield* resolveRuntimePackNpmPins({
      packageName: input.packageName,
      version,
      platforms: input.platforms,
      maximumDownloadBytes: 536_870_912,
      maximumExpandedBytes: 1_073_741_824,
      includePackage: input.includePackage,
      platformStyle: input.platformStyle,
    })
    const outputPath = path.resolve(input.outputPath)
    if (input.check) {
      const existing = yield* Effect.tryPromise({
        try: () => import(pathToFileURL(outputPath).href),
        catch: (cause) =>
          cliError(`${outputPath} could not be imported.`, cause),
      }).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(
            Schema.Struct({
              [RUNTIME_PACK_NPM_PINS_EXPORT]: RuntimePackNpmPinsSchema,
            }),
          ),
        ),
        Effect.map((module) => module[RUNTIME_PACK_NPM_PINS_EXPORT]),
        Effect.mapError((cause) =>
          cause instanceof RuntimePackProvisionRefreshError
            ? cause
            : cliError(`${outputPath} does not hold runtime-pack npm pins.`),
        ),
      )
      if (!runtimePackNpmPinsEqual(existing, pins))
        return yield* Effect.fail(
          new RuntimePackProvisionRefreshError({
            code: "lock_mismatch",
            message: `${outputPath} is stale for ${input.packageName}@${version}; run the refresh without --check.`,
          }),
        )
      const unsatisfied = unsatisfiedSupportModules({
        declared: manifest.dependencies ?? {},
        required: yield* readPublishedDependencies(input.packageName, version),
      })
      if (unsatisfied.length > 0)
        return yield* Effect.fail(
          new RuntimePackProvisionRefreshError({
            code: "lock_mismatch",
            message: `The modules pinned beside ${input.packageName}@${version} do not satisfy its dependency ranges: ${unsatisfied.join("; ")}.`,
          }),
        )
      return { pins, changed: false }
    }
    yield* fileSystem.writeFileString(
      outputPath,
      renderRuntimePackNpmPinsModule(pins),
    )
    return { pins, changed: true }
  })
}

function isCliEntryPoint() {
  const scriptPath = process.argv[1]
  return scriptPath ? pathToFileURL(scriptPath).href === import.meta.url : false
}

if (isCliEntryPoint()) {
  Effect.runPromise(
    runRuntimePackNpmPinsCli(parseCli(process.argv.slice(2))).pipe(
      Effect.provide(
        Layer.mergeAll(
          runtimePackProvisionSourceClientLayer,
          NodeFileSystem.layer,
          NodePath.layer,
        ),
      ),
    ),
  )
    .then((result) => {
      console.log(
        `${result.changed ? "Wrote" : "Verified"} runtime-pack npm pins for ${result.pins.packageName}@${result.pins.version} (${Object.keys(result.pins.platforms).length} platform packages).`,
      )
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
