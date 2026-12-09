import type { RuntimeExecutableTargetArtifact } from "@outer/services/runtime-executable"
import { Config, Effect, FileSystem, Option, Path } from "effect"
import { nameHostReleaseRuntime } from "#outer/runtime-executable/runtime-target-resources"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import {
  MARKETPLACE_CATALOG_URL_ENV,
  releaseFeedOf,
} from "#outer/distribution/hosted-marketplace"
import { isLoopbackHostname } from "#outer/computers/network-address"

const PLACE_INSTALL_SCRIPT_URL = "https://outer.computer/install.sh"
const PLACE_RELEASE_URL_ENV = "OUTER_PLACE_RELEASE_URL"
const PLACE_SIGNING_KEY_SHA256_ENV = "OUTER_PLACE_SIGNING_KEY_SHA256"
const SIGNING_KEY_SHA256 = /^[0-9a-f]{64}$/u
const RELEASE_TAG_FOLDER = /\/download\/outer-v[^/]+\/$/u

export type PlaceMachine = {
  readonly platform: "linux" | "macos"
  readonly architecture: "arm64" | "x64"
}

type PlaceRelease = {
  readonly version: string
  readonly folder: string | undefined
  readonly baseUrl: string | undefined
  readonly signingKeySha256: string | undefined
}

const signingKeySha256Of = (value: string | undefined) => {
  const named = value?.trim().toLowerCase()
  return named !== undefined && SIGNING_KEY_SHA256.test(named)
    ? named
    : undefined
}

export const machineWords = (machine: PlaceMachine) =>
  `${machine.platform === "macos" ? "macOS" : "Linux"} ${machine.architecture}`

const placeArchiveName = (machine: PlaceMachine) =>
  `outer-place-${machine.platform === "macos" ? "darwin" : "linux"}-${machine.architecture}.tar.gz`

const hostOf = (address: string) => {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/u.exec(address)
  if (bracketed !== null) return `[${bracketed[1]}]`
  const colon = address.lastIndexOf(":")
  return colon > 0 && address.indexOf(":") === colon
    ? address.slice(0, colon)
    : address
}

const reachedAt = (address: string, joinAddress: string | undefined) => {
  const url = new URL(address)
  if (joinAddress === undefined || !isLoopbackHostname(url.hostname))
    return url.href
  url.hostname = hostOf(joinAddress)
  return url.href
}

export const runtimeForMachine = (machine: PlaceMachine) =>
  Effect.gen(function* () {
    const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem)
    const path = yield* Effect.serviceOption(Path.Path)
    if (Option.isNone(fileSystem) || Option.isNone(path)) return Option.none()
    return yield* nameHostReleaseRuntime({
      platform: machine.platform === "macos" ? "darwin" : "linux",
      architecture: machine.architecture,
      compatibilityTier: "native",
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem.value),
      Effect.provideService(Path.Path, path.value),
      Effect.option,
    )
  })

export const gatewayRuntime = Effect.suspend(() =>
  runtimeForMachine({
    platform: process.platform === "darwin" ? "macos" : "linux",
    architecture: process.arch === "arm64" ? "arm64" : "x64",
  }),
)

export const placeRelease = (input: {
  readonly version: string
  readonly joinAddress: string | undefined
}) =>
  Effect.gen(function* () {
    const configured = Option.getOrUndefined(
      yield* Config.option(Config.String(PLACE_RELEASE_URL_ENV)),
    )?.trim()
    const distribution = Option.getOrUndefined(
      yield* Effect.serviceOption(ProductDistributionService),
    )
    const signingKeySha256 = signingKeySha256Of(
      Option.getOrUndefined(
        yield* Config.option(Config.String(PLACE_SIGNING_KEY_SHA256_ENV)),
      ) ?? distribution?.placeSigningKeySha256,
    )
    if (configured !== undefined && URL.canParse(configured)) {
      const folder = reachedAt(
        `${configured.replace(/\/$/u, "")}/`,
        input.joinAddress,
      )
      return {
        version: input.version,
        folder,
        baseUrl: RELEASE_TAG_FOLDER.test(folder)
          ? folder.replace(RELEASE_TAG_FOLDER, "")
          : undefined,
        signingKeySha256,
      } satisfies PlaceRelease
    }
    if (distribution?.releaseAssetsUrl !== undefined)
      return {
        version: input.version,
        folder: distribution.releaseAssetsUrl,
        baseUrl: undefined,
        signingKeySha256,
      } satisfies PlaceRelease
    const catalog =
      Option.getOrUndefined(
        yield* Config.option(Config.String(MARKETPLACE_CATALOG_URL_ENV)),
      )?.trim() ||
      distribution?.marketplaceCatalogUrl ||
      ""
    const feed = URL.canParse(catalog)
      ? releaseFeedOf(catalog).releaseFolder
      : undefined
    if (feed === undefined)
      return {
        version: input.version,
        folder: undefined,
        baseUrl: undefined,
        signingKeySha256,
      } satisfies PlaceRelease
    const root = reachedAt(feed, input.joinAddress)
    return {
      version: input.version,
      folder: `${root}download/outer-v${input.version}/`,
      baseUrl: root.replace(/\/$/u, ""),
      signingKeySha256,
    } satisfies PlaceRelease
  }).pipe(
    Effect.orElseSucceed(
      (): PlaceRelease => ({
        version: input.version,
        folder: undefined,
        baseUrl: undefined,
        signingKeySha256: undefined,
      }),
    ),
  )

export const placeInstallCommand = (release: PlaceRelease) =>
  [
    `curl -fsSL ${PLACE_INSTALL_SCRIPT_URL} | sh -s -- --place --version ${release.version}`,
    ...(release.baseUrl === undefined ? [] : [`--base-url ${release.baseUrl}`]),
    ...(release.signingKeySha256 === undefined
      ? []
      : [`--signing-key-sha256 ${release.signingKeySha256}`]),
  ].join(" ")

export const placeArchiveAddress = (
  release: PlaceRelease,
  machine: PlaceMachine,
) =>
  release.folder === undefined
    ? ""
    : `${release.folder}${placeArchiveName(machine)}`

export const runtimeMissingSentence = (input: {
  readonly name: string
  readonly machine: PlaceMachine
  readonly runtime: RuntimeExecutableTargetArtifact
  readonly release: PlaceRelease
  readonly why: string
}) =>
  `${input.name} holds no Outer ${input.runtime.identity.releaseVersion} runtime for ${machineWords(input.machine)} (${input.runtime.identity.sha256.slice(0, 19)}), which this Gateway runs, ${input.why}. Install Outer ${input.runtime.identity.releaseVersion}'s place package on it before it joins: ${placeInstallCommand(input.release)}`
