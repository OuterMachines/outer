import { BunRuntime } from "@effect/platform-bun"
import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { PLUGIN_MARKETPLACE_FILE } from "#outer-hosted-marketplace"
import { Config, Effect, FileSystem, Option, Path } from "effect"
import { publishedPluginsThatDoNotFit } from "#outer-plugin-publication"
import {
  findTailnetAddress,
  LOCAL_RELEASE_KEEP_COUNT,
  resolveLocalReleaseRoot,
} from "#outer-local-releases"
import {
  hostedReleaseNoteArchives,
  hostedReleaseNoteText,
  LOCAL_HOSTED_UPDATE_CHANNEL,
  localReleaseSigningKey,
  publishHostedReleaseNote,
} from "#outer-hosted-release-feed"
import {
  LOCAL_RELEASE_FEED_URL,
  tailnetReleaseServerAddress,
} from "#outer-desktop-local-update-feed"
import {
  buildGatewayRelease,
  buildHostedGateways,
  buildWorkspacePackages,
  FIRECRACKER_FEED_MANIFEST,
  localVersion,
  preparePlugins,
  run,
  runAlongside,
  RUNTIME_PACK_PROVISIONS_FILE,
  RUNTIME_PACKS_FOLDER,
  verifyPackagedDesktopGateway,
} from "#outer-local-release-build"
import * as BunServices from "@outer/utils/bun-services"
import {
  makePlaceSigningKey,
  placeReleaseFolder,
  publishPlaceRelease,
} from "#outer-place-release"

const LOCAL_VERSION_PATTERN = /-local\.(\d+)/u
const UPDATE_FILE_PATTERN = /\.(?:yml|zip|dmg|blockmap|AppImage|deb)$/u
const MANIFEST_FILE_PATTERN = /^\s*(?:-\s*)?(?:url|path):\s*(\S+)\s*$/gmu
const LINUX_ARCHES = ["arm64", "x64"] as const
const PLACE_GATEWAY_TARGETS = ["bun-linux-arm64", "bun-linux-x64"] as const
const MODEL_PRICES_PLUGIN = "capabilities/plugins/model-prices"
const MODEL_PRICES_FILE = `${MODEL_PRICES_PLUGIN}/assets/prices.json`

type DesktopTarget = {
  readonly platform: "mac" | "linux"
  readonly arch: "arm64" | "x64"
  readonly gateway: string
}

const desktopTargets = (includeLinux: boolean) =>
  Effect.gen(function* () {
    const arch =
      process.arch === "arm64" || process.arch === "x64"
        ? process.arch
        : undefined
    if (
      arch === undefined ||
      (process.platform !== "darwin" && process.platform !== "linux")
    )
      return yield* Effect.fail(
        new Error(
          `Local releases are built for macOS and Linux on arm64 or x64, not ${process.platform} ${process.arch}.`,
        ),
      )
    if (process.platform === "linux")
      return [
        { platform: "linux", arch, gateway: `bun-linux-${arch}` },
      ] satisfies ReadonlyArray<DesktopTarget>
    return [
      { platform: "mac", arch, gateway: `bun-darwin-${arch}` },
      ...(includeLinux
        ? LINUX_ARCHES.map(
            (linuxArch): DesktopTarget => ({
              platform: "linux",
              arch: linuxArch,
              gateway: `bun-linux-${linuxArch}`,
            }),
          )
        : []),
    ] satisfies ReadonlyArray<DesktopTarget>
  })

const macSigningIdentity = Effect.gen(function* () {
  const configured = yield* Config.String("APPLE_SIGN_IDENTITY").pipe(
    Config.option,
  )
  if (configured._tag === "Some" && configured.value.trim())
    return configured.value.trim()
  const identities = yield* Effect.try(() =>
    execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "artifact_builder",
          managedPlatform: process.env,
        }),
      ),
      encoding: "utf8",
    }),
  )
  const identity = /"Developer ID Application: ([^"]+)"/u.exec(identities)?.[1]
  if (identity === undefined)
    return yield* Effect.fail(
      new Error(
        "No Developer ID Application certificate is in the keychain. macOS installs an update only into a signed app, so a local release needs one. Set APPLE_SIGN_IDENTITY to choose a certificate.",
      ),
    )
  return identity
})

const publishToFeed = (
  outputDirs: ReadonlyArray<string>,
  releaseRoot: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const built = yield* Effect.forEach(outputDirs, (outputDir) =>
      Effect.gen(function* () {
        const files = (yield* fs.readDirectory(outputDir)).filter(
          (name) =>
            UPDATE_FILE_PATTERN.test(name) && !name.startsWith("builder-"),
        )
        if (!files.some((name) => name.endsWith(".yml")))
          return yield* Effect.fail(
            new Error(`The build in ${outputDir} wrote no update manifest.`),
          )
        return files.map((name) => path.join(outputDir, name))
      }),
    )
    const files = built.flat()
    const manifests = files.filter((file) => file.endsWith(".yml"))
    for (const file of files.filter((name) => !name.endsWith(".yml")))
      yield* fs.copyFile(file, path.join(releaseRoot, path.basename(file)))
    for (const file of manifests) {
      const name = path.basename(file)
      const staged = path.join(releaseRoot, `.${name}.staged`)
      yield* fs.copyFile(file, staged)
      yield* fs.rename(staged, path.join(releaseRoot, name))
    }
    return files.map((file) => path.basename(file))
  })

const filesNamedByManifests = (releaseRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const named = new Set<string>()
    for (const name of yield* fs.readDirectory(releaseRoot)) {
      if (!name.endsWith(".yml") || name.startsWith(".")) continue
      const manifest = yield* fs.readFileString(path.join(releaseRoot, name))
      for (const match of manifest.matchAll(MANIFEST_FILE_PATTERN)) {
        const file = decodeURIComponent(match[1]!.replace(/^['"]|['"]$/gu, ""))
        named.add(file)
        named.add(`${file}.blockmap`)
      }
    }
    for (const archive of yield* hostedReleaseNoteArchives(releaseRoot))
      named.add(archive)
    return named
  })

const pruneOldReleases = (releaseRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const current = yield* filesNamedByManifests(releaseRoot)
    const builds = new Map<string, Array<string>>()
    for (const name of yield* fs.readDirectory(releaseRoot)) {
      const stamp = LOCAL_VERSION_PATTERN.exec(name)?.[1]
      if (stamp === undefined || name.endsWith(".yml")) continue
      builds.set(stamp, [...(builds.get(stamp) ?? []), name])
    }
    const retired = [...builds.keys()]
      .sort((left, right) => right.localeCompare(left))
      .slice(LOCAL_RELEASE_KEEP_COUNT)
    for (const stamp of retired)
      for (const name of builds.get(stamp) ?? [])
        if (!current.has(name)) yield* fs.remove(path.join(releaseRoot, name))
    const downloads = path.join(releaseRoot, "download")
    if (yield* fs.exists(downloads))
      for (const name of yield* fs.readDirectory(downloads)) {
        const stamp = LOCAL_VERSION_PATTERN.exec(name)?.[1]
        if (stamp !== undefined && retired.includes(stamp))
          yield* fs.remove(path.join(downloads, name), {
            recursive: true,
            force: true,
          })
      }
    return retired.length
  })

const pluginsThatDoNotFit = (input: {
  readonly repoRoot: string
  readonly releaseRoot: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const read = (file: string) =>
      fs
        .exists(file)
        .pipe(
          Effect.flatMap((present) =>
            present ? fs.readFileString(file) : Effect.succeed(undefined),
          ),
        )
    const packs = path.join(input.releaseRoot, RUNTIME_PACKS_FOLDER)
    return yield* publishedPluginsThatDoNotFit({
      repoRoot: input.repoRoot,
      where: input.releaseRoot,
      catalog: yield* read(
        path.join(input.releaseRoot, "plugins", PLUGIN_MARKETPLACE_FILE),
      ),
      firecracker: yield* read(path.join(packs, FIRECRACKER_FEED_MANIFEST)),
      runtimePacks: yield* read(path.join(packs, RUNTIME_PACK_PROVISIONS_FILE)),
    })
  })

const withCurrentModelPrices = <A, E, R>(
  repoRoot: string,
  build: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pricesFile = path.join(repoRoot, MODEL_PRICES_FILE)
    return yield* Effect.acquireUseRelease(
      fs.readFile(pricesFile),
      () =>
        run(
          "Refreshing model prices from models.dev",
          "bun",
          ["run", "--cwd", MODEL_PRICES_PLUGIN, "refresh:prices"],
          { cwd: repoRoot, purpose: "artifact_builder" },
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              `Could not refresh model prices, so this build keeps the prices in the checkout: ${error.message}`,
            ),
          ),
          Effect.andThen(build),
        ),
      (held) => fs.writeFile(pricesFile, held).pipe(Effect.orDie),
    )
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const startedAt = Date.now()
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const targets = yield* desktopTargets(
    !process.argv.slice(2).includes("--no-linux"),
  )
  const version = yield* localVersion(repoRoot)
  const signingIdentity = targets.some((target) => target.platform === "mac")
    ? yield* macSigningIdentity
    : undefined
  const releaseRoot = yield* resolveLocalReleaseRoot
  const tailnetAddress = yield* findTailnetAddress
  const unfit = yield* pluginsThatDoNotFit({ repoRoot, releaseRoot })
  if (unfit.length > 0)
    yield* Effect.fail(
      new Error(
        [
          ...unfit,
          "Run `bun run release:local:plugins` first, then this again.",
        ].join("\n"),
      ),
    )
  const workRoot = path.join(releaseRoot, ".work", "app")
  const gatewayRoot = path.join(workRoot, "gateway")
  const hostedArchiveDir = path.join(workRoot, "hosted-gateway-archives")
  const includesLinux = targets.some((target) => target.platform === "linux")
  const hostedSigningKey = includesLinux
    ? yield* localReleaseSigningKey(releaseRoot)
    : undefined
  const placeSigningKey = yield* makePlaceSigningKey
  yield* fs.makeDirectory(releaseRoot, { recursive: true })
  yield* fs.remove(workRoot, { recursive: true, force: true })
  yield* fs.makeDirectory(workRoot, { recursive: true })
  yield* Effect.log(
    `Building local release ${version} for ${targets.map((target) => `${target.platform}-${target.arch}`).join(", ")}`,
  )
  yield* Effect.log(
    Option.match(tailnetAddress, {
      onNone: () =>
        "This computer has no Tailscale address, so the build's Local channel updates from the computer it runs on.",
      onSome: (address) =>
        `On a computer without its own release feed, the build's Local channel updates from this computer's Tailscale address, ${address}.`,
    }),
  )

  yield* buildWorkspacePackages(repoRoot)
  yield* withCurrentModelPrices(
    repoRoot,
    preparePlugins(repoRoot).pipe(
      Effect.andThen(
        hostedSigningKey !== undefined
          ? buildHostedGateways({
              repoRoot,
              version,
              workRoot: path.join(workRoot, "hosted-gateway"),
              archiveDir: hostedArchiveDir,
              marketplaceCatalogUrl: `${LOCAL_RELEASE_FEED_URL}plugins/marketplace.json`,
              placeSigningKeySha256: placeSigningKey.sha256,
              updates: {
                channel: LOCAL_HOSTED_UPDATE_CHANNEL,
                signingKey: hostedSigningKey.publicKey,
                releaseServer: Option.getOrUndefined(
                  Option.map(tailnetAddress, tailnetReleaseServerAddress),
                ),
              },
              local: true,
            })
          : Effect.succeed<ReadonlyArray<string>>([]),
      ),
      Effect.flatMap((hostedReleaseRoots) =>
        buildGatewayRelease({
          repoRoot,
          targets: [
            ...new Set([
              ...targets.map((target) => target.gateway),
              ...PLACE_GATEWAY_TARGETS,
            ]),
          ],
          hostedReleaseRoots,
          placeSigningKeySha256: placeSigningKey.sha256,
          runtimeTargets: includesLinux
            ? ["bun-linux-arm64", "bun-linux-arm64-musl", "bun-linux-x64"]
            : undefined,
          version,
          outputRoot: gatewayRoot,
          darwinSignIdentity: signingIdentity,
          darwinSignTimestamp: false,
        }),
      ),
    ),
  )
  yield* runAlongside(
    "Building the desktop app's main process",
    "bun",
    ["run", "--cwd", "products/desktop", "build"],
    { cwd: repoRoot, purpose: "desktop_builder" },
  )
  const desktopOutputs = yield* Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        const name = `${target.platform}-${target.arch}`
        const desktopOutput = path.join(workRoot, `desktop-${name}`)
        const signed =
          target.platform === "mac" && signingIdentity !== undefined
        yield* runAlongside(
          `Packaging the desktop app for ${name}`,
          "bun",
          [
            "run",
            "--cwd",
            "products/desktop",
            "artifact",
            "--",
            "--platform",
            target.platform,
            "--arch",
            target.arch,
            "--version",
            version,
            ...(signed ? ["--signed"] : []),
            ...Option.match(tailnetAddress, {
              onNone: () => [],
              onSome: (address) => ["--built-on-tailnet-address", address],
            }),
            "--skip-build",
            "--output-dir",
            desktopOutput,
          ],
          {
            cwd: repoRoot,
            purpose: "desktop_builder",
            launchDeclaration: {
              OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: gatewayRoot,
              APPLE_SIGN_IDENTITY: signed ? signingIdentity : undefined,
              OUTER_DESKTOP_LINUX_TARGETS:
                target.platform === "linux" ? "AppImage,deb" : undefined,
            },
            ...(targets.length > 1 ? { label: name } : {}),
          },
        )
        yield* verifyPackagedDesktopGateway({
          repoRoot,
          outputDir: desktopOutput,
          platform: target.platform,
          arch: target.arch,
          version,
          signed,
          requiredRuntimeTargets:
            target.platform === "mac" &&
            target.arch === "arm64" &&
            includesLinux
              ? ["bun-linux-arm64"]
              : undefined,
          label: targets.length > 1 ? name : undefined,
        })
        return desktopOutput
      }),
    { concurrency: "unbounded" },
  )

  const hostedArchives = includesLinux
    ? yield* fs.readDirectory(hostedArchiveDir)
    : []
  for (const name of hostedArchives)
    yield* fs.copyFile(
      path.join(hostedArchiveDir, name),
      path.join(releaseRoot, name),
    )
  if (hostedSigningKey !== undefined)
    yield* publishHostedReleaseNote({
      releaseRoot,
      channel: LOCAL_HOSTED_UPDATE_CHANNEL,
      noteText: yield* hostedReleaseNoteText({
        channel: LOCAL_HOSTED_UPDATE_CHANNEL,
        version,
        archiveDir: releaseRoot,
      }),
      signingKey: hostedSigningKey,
    })
  const placeFolder = placeReleaseFolder(releaseRoot, version)
  const placeTargets = yield* publishPlaceRelease({
    repoRoot,
    gatewayRoot,
    folder: placeFolder,
    workRoot,
    signingKey: placeSigningKey,
  })
  const published = yield* publishToFeed(desktopOutputs, releaseRoot)
  const retired = yield* pruneOldReleases(releaseRoot)
  yield* fs.remove(workRoot, { recursive: true, force: true })
  const buildBytes = yield* Effect.forEach(
    published.filter((name) => !name.endsWith(".yml")),
    (name) =>
      fs
        .stat(path.join(releaseRoot, name))
        .pipe(Effect.map((info) => info.size)),
  ).pipe(Effect.map((sizes) => sizes.reduce((total, size) => total + size, 0n)))
  const installers = published.filter((name) =>
    /\.(?:dmg|AppImage|deb)$/u.test(name),
  )
  yield* Effect.log(
    [
      `Published ${version} to ${releaseRoot} in ${Math.round((Date.now() - startedAt) / 1000)} s, ${(Number(buildBytes) / 1024 ** 3).toFixed(2)} GB${retired > 0 ? `, removing ${retired} older build${retired === 1 ? "" : "s"}` : ""}.`,
      "Builds on the Local channel see it while `bun run release:server` runs.",
      `Place packages for ${placeTargets.join(", ")} are in ${placeFolder}; a machine joins this build after installing one with --place --version ${version} --base-url and this feed's address (serve it with \`bun run release:server -- --tailscale\` for machines on the tailnet).`,
      "To install it the first time, open or copy one of these:",
      ...installers.map(
        (installer) => `  ${path.join(releaseRoot, installer)}`,
      ),
    ].join("\n"),
  )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
