import { BunRuntime } from "@effect/platform-bun"
import { Data, Effect, Layer } from "effect"
import { verifyOuterOpenApiArtifacts } from "#outer/gateway/http/openapi-artifacts"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  allSupportedGatewayExecutableTargets,
  buildGatewayExecutableRelease,
} from "#outer/runtime-executable/compile-producer"
import { decodeGatewayExecutableTarget } from "#outer/runtime-executable/release"
import * as BunServices from "@outer/utils/bun-services"

class GatewayExecutableBuildCliError extends Data.TaggedError(
  "GatewayExecutableBuildCliError",
)<{ readonly message: string }> {}

const VALUE_OPTIONS = new Set([
  "--release-assets-url",
  "--place-signing-key-sha256",
  "--marketplace-catalog-url",
  "--release-version",
  "--source-revision",
  "--output-root",
  "--preparation-report",
  "--preparation-authority-root",
  "--distribution",
  "--distribution-root",
  "--targets",
  "--runtime-targets",
  "--trusted-boundary-module",
  "--hosted-release-roots",
  "--hosted-update-channel",
  "--hosted-update-key",
  "--hosted-update-server",
  "--target-concurrency",
  "--darwin-sign-identity",
])

const BASE64_VALUE_OPTIONS = new Set(["--hosted-update-key"])

export function parseGatewayExecutableBuildCliArguments(
  argv: ReadonlyArray<string>,
) {
  const values = new Map<string, string>()
  let skipWebBuild = false
  let bundleOptionalPlugins = false
  let hostedMarketplace = false
  let runtimePacksOnly = false
  let singleCompile = false
  let darwinSignTimestamp = false
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]!
    if (name === "--darwin-sign-timestamp") {
      if (darwinSignTimestamp) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --darwin-sign-timestamp.",
        })
      }
      darwinSignTimestamp = true
      continue
    }
    if (name === "--single-compile") {
      if (singleCompile) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --single-compile.",
        })
      }
      singleCompile = true
      continue
    }
    if (name === "--runtime-packs-only") {
      if (runtimePacksOnly) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --runtime-packs-only.",
        })
      }
      runtimePacksOnly = true
      continue
    }
    if (name === "--hosted-marketplace") {
      if (hostedMarketplace) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --hosted-marketplace.",
        })
      }
      hostedMarketplace = true
      continue
    }
    if (name === "--bundle-optional-plugins") {
      if (bundleOptionalPlugins) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --bundle-optional-plugins.",
        })
      }
      bundleOptionalPlugins = true
      continue
    }
    if (name === "--skip-web-build") {
      if (skipWebBuild) {
        throw new GatewayExecutableBuildCliError({
          message:
            "Duplicate Gateway executable build option --skip-web-build.",
        })
      }
      skipWebBuild = true
      continue
    }
    if (!VALUE_OPTIONS.has(name) || values.has(name)) {
      throw new GatewayExecutableBuildCliError({
        message: `Unknown or duplicate Gateway executable build option ${name}.`,
      })
    }
    const value = argv[index + 1]
    if (
      !value?.trim() ||
      value.startsWith("-") ||
      (value.includes("=") && !BASE64_VALUE_OPTIONS.has(name))
    ) {
      throw new GatewayExecutableBuildCliError({
        message: `Gateway executable build option ${name} requires one canonical value.`,
      })
    }
    values.set(name, value)
    index += 1
  }
  return {
    values,
    skipWebBuild,
    bundleOptionalPlugins,
    hostedMarketplace,
    runtimePacksOnly,
    singleCompile,
    darwinSignTimestamp,
  }
}

const hostedUpdateSettings = (values: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const channel = values.get("--hosted-update-channel")?.trim()
    const keys = values.get("--hosted-update-key")
    const server = values.get("--hosted-update-server")?.trim()
    if (channel === undefined) {
      if (keys !== undefined || server !== undefined)
        return yield* Effect.fail(
          new GatewayExecutableBuildCliError({
            message:
              "--hosted-update-key and --hosted-update-server belong to a build with --hosted-update-channel.",
          }),
        )
      return undefined
    }
    return {
      channel,
      releaseServer:
        server === undefined
          ? null
          : server.endsWith("/")
            ? server
            : `${server}/`,
      signingKeys: (keys ?? "")
        .split(",")
        .map((key) => key.trim())
        .filter(Boolean),
    }
  })

function repositoryRoot() {
  return Effect.gen(function* () {
    const path = yield* Path
    const sourcePath = yield* path.fromFileUrl(new URL(import.meta.url))
    return path.resolve(path.dirname(sourcePath), "../../../..")
  })
}

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const argv = process.argv.slice(2)
  const parsed = yield* Effect.try({
    try: () => parseGatewayExecutableBuildCliArguments(argv),
    catch: (cause) =>
      cause instanceof GatewayExecutableBuildCliError
        ? cause
        : new GatewayExecutableBuildCliError({ message: String(cause) }),
  })
  const hostedUpdates = yield* hostedUpdateSettings(parsed.values)
  const releaseVersion = parsed.values.get("--release-version")?.trim()
  const sourceRevision = parsed.values.get("--source-revision")?.trim()
  const outputValue = parsed.values.get("--output-root")?.trim()
  const preparationReportValue = parsed.values
    .get("--preparation-report")
    ?.trim()
  const preparationAuthorityRootValue = parsed.values
    .get("--preparation-authority-root")
    ?.trim()
  const distributionValue = parsed.values.get("--distribution")?.trim()
  const distributionRootValue = parsed.values.get("--distribution-root")?.trim()
  const targetsValue = parsed.values.get("--targets")?.trim()
  const darwinSignIdentity = parsed.values.get("--darwin-sign-identity")?.trim()
  if (parsed.darwinSignTimestamp && !darwinSignIdentity) {
    return yield* Effect.fail(
      new GatewayExecutableBuildCliError({
        message: "--darwin-sign-timestamp requires --darwin-sign-identity.",
      }),
    )
  }
  const targetConcurrencyValue = parsed.values
    .get("--target-concurrency")
    ?.trim()
  const targetConcurrency =
    targetConcurrencyValue === undefined
      ? undefined
      : Number(targetConcurrencyValue)
  if (
    targetConcurrency !== undefined &&
    (!Number.isSafeInteger(targetConcurrency) || targetConcurrency < 1)
  ) {
    return yield* Effect.fail(
      new GatewayExecutableBuildCliError({
        message: "--target-concurrency takes a whole number of at least 1.",
      }),
    )
  }
  if (
    !releaseVersion ||
    !sourceRevision ||
    !outputValue ||
    !distributionValue ||
    !distributionRootValue
  ) {
    return yield* Effect.fail(
      new GatewayExecutableBuildCliError({
        message:
          "Usage: build-cli.ts --release-version <version> --source-revision <revision> --output-root <empty-directory> --distribution <product-document> --distribution-root <product-root> [--bundle-optional-plugins | --hosted-marketplace [--marketplace-catalog-url <catalog-url>] [--release-assets-url <public-release-assets-folder>] [--hosted-update-channel <channel> [--hosted-update-key <base64-spki-comma-list>] [--hosted-update-server <release-server-url>]]] [--place-signing-key-sha256 <hex>] [--hosted-release-roots <comma-list>] [--preparation-report <absent-file>] [--preparation-authority-root <absent-directory>] [--targets <comma-list>] [--skip-web-build] [--runtime-packs-only] [--single-compile] [--target-concurrency <count>]",
      }),
    )
  }
  const root = yield* repositoryRoot()
  yield* verifyOuterOpenApiArtifacts({ repositoryRoot: root })
  const outputRoot = path.isAbsolute(outputValue)
    ? outputValue
    : path.join(root, outputValue)
  const preparationReportPath = preparationReportValue
    ? path.isAbsolute(preparationReportValue)
      ? preparationReportValue
      : path.resolve(process.cwd(), preparationReportValue)
    : `${outputRoot}.prepared-product-plugins.json`
  const preparationAuthorityRoot = preparationAuthorityRootValue
    ? path.isAbsolute(preparationAuthorityRootValue)
      ? preparationAuthorityRootValue
      : path.resolve(process.cwd(), preparationAuthorityRootValue)
    : `${outputRoot}.prepared-product-plugins`
  const distributionFile = path.isAbsolute(distributionValue)
    ? distributionValue
    : path.resolve(process.cwd(), distributionValue)
  const distributionRoot = path.isAbsolute(distributionRootValue)
    ? distributionRootValue
    : path.resolve(process.cwd(), distributionRootValue)
  if (!(yield* fileSystem.exists(root))) {
    return yield* Effect.fail(
      new GatewayExecutableBuildCliError({
        message: `Repository root ${root} does not exist.`,
      }),
    )
  }
  const targets = targetsValue
    ? targetsValue
        .split(",")
        .map((target) => target.trim())
        .filter(Boolean)
    : allSupportedGatewayExecutableTargets
  const result = yield* buildGatewayExecutableRelease({
    bundleOptionalPlugins: parsed.bundleOptionalPlugins,
    runtimePacksOnly: parsed.runtimePacksOnly,
    hostedMarketplace: parsed.hostedMarketplace,
    marketplaceCatalogUrl: parsed.values.get("--marketplace-catalog-url"),
    hostedUpdates,
    releaseAssetsUrl: parsed.values.get("--release-assets-url"),
    placeSigningKeySha256: parsed.values.get("--place-signing-key-sha256"),
    runtimeTargets: yield* Effect.forEach(
      (parsed.values.get("--runtime-targets") ?? "").split(",").filter(Boolean),
      (target) => decodeGatewayExecutableTarget(target.trim()),
    ),
    trustedBoundaryModule: parsed.values.get("--trusted-boundary-module"),
    hostedReleaseRoots: (parsed.values.get("--hosted-release-roots") ?? "")
      .split(",")
      .map((root) => root.trim())
      .filter(Boolean)
      .map((root) => path.resolve(process.cwd(), root)),
    repositoryRoot: root,
    distributionFile,
    distributionRoot,
    preparationReportPath,
    preparationAuthorityRoot,
    outputRoot,
    releaseVersion,
    sourceRevision,
    targets: yield* Effect.forEach(targets, (target) =>
      decodeGatewayExecutableTarget(target),
    ),
    buildWeb: !parsed.skipWebBuild,
    singleCompile: parsed.singleCompile,
    targetConcurrency,
    darwinSigning:
      darwinSignIdentity === undefined
        ? undefined
        : {
            identity: darwinSignIdentity,
            timestamp: parsed.darwinSignTimestamp,
          },
  })
  process.stdout.write(`${JSON.stringify(result.catalog)}\n`)
  return yield* Effect.void
}).pipe(Effect.provide(Layer.mergeAll(BunServices.layer)))

if (import.meta.main) {
  BunRuntime.runMain(program)
}
