import { currentRuntimeExecutablePath } from "#outer/runtime-executable/platform"
import {
  RuntimeExecutableTargetArtifactSchema,
  RuntimeExecutableTargetArtifacts,
  type RuntimeExecutableResolvedTargetArtifact,
  type RuntimeExecutableTargetArtifact,
  type RuntimeExecutableTarget,
} from "@outer/services/runtime-executable"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"
import { verifyRuntimeTargetExecutableBytes } from "#outer/runtime-executable/target-executable-bytes"
import { Effect, FileSystem, Layer, Option, Path, Ref, Schema } from "effect"
import {
  decodeGatewayExecutableReleaseManifest,
  GatewayExecutableReleaseManifestSchema,
  RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH,
  type GatewayExecutableReleaseCatalog,
  type GatewayExecutableTarget,
} from "#outer/runtime-executable/release"
import { RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION } from "@outer/services/runtime-executable/runtime-target"

import {
  GatewayExecutableTargetSchema,
  gatewayExecutableTargetConfiguration,
} from "#outer/runtime-executable/runtime-identity-input"

export { GatewayExecutableTargetSchema, gatewayExecutableTargetConfiguration }
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"

const digest = (bytes: Uint8Array) =>
  Effect.flatMap(Crypto.Crypto, (crypto) =>
    crypto
      .digest("SHA-256", bytes)
      .pipe(Effect.map((value) => `sha256:${Hex.encode(value)}` as const)),
  ).pipe(Effect.provide(NodeCrypto.layer))

export const stageRuntimeTargetResources = (input: {
  readonly outputRoot: string
  readonly targets: GatewayExecutableReleaseCatalog["targets"]
  readonly runtimeTargets: ReadonlyArray<GatewayExecutableTarget>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const sources = new Map<
      GatewayExecutableTarget,
      GatewayExecutableReleaseCatalog["targets"][number]
    >()
    for (const runtimeTarget of input.runtimeTargets) {
      const source = input.targets.find(
        (candidate) => candidate.target === runtimeTarget,
      )
      if (!source)
        return yield* Effect.fail(
          new Error(
            `Runtime target ${runtimeTarget} was not compiled in this release.`,
          ),
        )
      sources.set(runtimeTarget, source)
    }
    const staged = []
    for (const target of input.targets) {
      const hostConfig = gatewayExecutableTargetConfiguration(target.target)
      const manifestPath = path.join(
        input.outputRoot,
        target.manifestRelativePath,
      )
      const manifest = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
      )(yield* fs.readFileString(manifestPath))
      const resources = []
      for (const runtimeTarget of input.runtimeTargets) {
        const runtimeConfig =
          gatewayExecutableTargetConfiguration(runtimeTarget)
        if (
          runtimeTarget === target.target ||
          runtimeConfig.architecture !== hostConfig.architecture
        )
          continue
        const source = sources.get(runtimeTarget)!
        const sourceManifest = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
        )(
          yield* fs.readFileString(
            path.join(input.outputRoot, source.manifestRelativePath),
          ),
        )
        const artifact = yield* Schema.decodeUnknownEffect(
          RuntimeExecutableTargetArtifactSchema,
        )({
          schemaVersion: RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION,
          identity: sourceManifest.releaseIdentity,
          byteCount: sourceManifest.executableByteCount,
          executableRelativePath: "bin/outer",
        })
        const rootRelativePath = `resources/runtime-targets/${runtimeTarget}`
        const root = path.join(
          input.outputRoot,
          "targets",
          target.target,
          rootRelativePath,
        )
        yield* fs.makeDirectory(path.join(root, "bin"), { recursive: true })
        yield* fs.copyFile(
          path.join(input.outputRoot, source.executableRelativePath),
          path.join(root, artifact.executableRelativePath),
        )
        yield* fs.makeDirectory(
          path.dirname(
            path.join(root, RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH),
          ),
          { recursive: true },
        )
        yield* fs.copyFile(
          path.join(
            path.dirname(
              path.dirname(
                path.join(input.outputRoot, source.manifestRelativePath),
              ),
            ),
            sourceManifest.execServer.relativePath,
          ),
          path.join(root, RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH),
        )
        const bytes = new TextEncoder().encode(`${JSON.stringify(artifact)}\n`)
        yield* fs.writeFile(path.join(root, "artifact.json"), bytes)
        resources.push({
          rootRelativePath,
          manifestSha256: yield* digest(bytes),
          artifact,
          execServer: {
            relativePath: RUNTIME_TARGET_EXEC_SERVER_RELATIVE_PATH,
            byteCount: sourceManifest.execServer.byteCount,
            sha256: sourceManifest.execServer.sha256,
          },
        })
      }
      if (resources.length === 0) {
        staged.push(target)
        continue
      }
      const updated = yield* decodeGatewayExecutableReleaseManifest({
        ...manifest,
        runtimeTargets: resources,
        requiredExternalResourceRoots: [
          ...manifest.requiredExternalResourceRoots,
          ...resources.map((resource) => resource.rootRelativePath),
        ],
      })
      const bytes = new TextEncoder().encode(`${JSON.stringify(updated)}\n`)
      yield* fs.writeFile(manifestPath, bytes)
      staged.push({ ...target, manifestSha256: yield* digest(bytes) })
    }
    return staged
  })

const PLACE_RUNTIME_TARGETS: ReadonlyArray<GatewayExecutableTarget> = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-linux-arm64",
  "bun-linux-x64",
]

export const namePlaceRuntimes = (input: {
  readonly outputRoot: string
  readonly targets: GatewayExecutableReleaseCatalog["targets"]
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const readManifest = (relativePath: string) =>
      fs
        .readFileString(path.join(input.outputRoot, relativePath))
        .pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
            ),
          ),
        )
    const named = []
    for (const target of input.targets) {
      if (!PLACE_RUNTIME_TARGETS.includes(target.target)) continue
      const manifest = yield* readManifest(target.manifestRelativePath)
      named.push(
        yield* Schema.decodeUnknownEffect(
          RuntimeExecutableTargetArtifactSchema,
        )({
          schemaVersion: RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION,
          identity: manifest.releaseIdentity,
          byteCount: manifest.executableByteCount,
          executableRelativePath: "bin/outer",
        }),
      )
    }
    const staged = []
    for (const target of input.targets) {
      const manifestPath = path.join(
        input.outputRoot,
        target.manifestRelativePath,
      )
      const updated = yield* decodeGatewayExecutableReleaseManifest({
        ...(yield* readManifest(target.manifestRelativePath)),
        placeRuntimes: named,
      })
      const bytes = new TextEncoder().encode(`${JSON.stringify(updated)}\n`)
      yield* fs.writeFile(manifestPath, bytes)
      staged.push({ ...target, manifestSha256: yield* digest(bytes) })
    }
    return staged
  })

const sameTarget = (
  identity: RuntimeExecutableTargetArtifact["identity"],
  target: RuntimeExecutableTarget,
) =>
  identity.platform === target.platform &&
  identity.architecture === target.architecture &&
  identity.compatibilityTier === target.compatibilityTier

const nameRuntimeTargetResource = (input: {
  readonly hostReleaseRoot: string
  readonly target: RuntimeExecutableTarget
}): Effect.Effect<
  RuntimeExecutableTargetArtifact,
  Error,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const manifest = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
    )(
      yield* fs.readFileString(
        path.join(input.hostReleaseRoot, "manifest/release.json"),
      ),
    )
    const named = sameTarget(manifest.releaseIdentity, input.target)
      ? yield* Schema.decodeUnknownEffect(
          RuntimeExecutableTargetArtifactSchema,
        )({
          schemaVersion: RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION,
          identity: manifest.releaseIdentity,
          byteCount: manifest.executableByteCount,
          executableRelativePath: "bin/outer",
        })
      : (manifest.runtimeTargets?.find(({ artifact }) =>
          sameTarget(artifact.identity, input.target),
        )?.artifact ??
        manifest.placeRuntimes?.find((artifact) =>
          sameTarget(artifact.identity, input.target),
        ))
    if (named === undefined)
      return yield* Effect.fail(
        new Error(
          `This release names no runtime for ${input.target.platform} ${input.target.architecture}.`,
        ),
      )
    return named
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error("This release's runtimes could not be read.", { cause }),
    ),
  )

const readRuntimeTargetResource = (input: {
  readonly hostReleaseRoot: string
  readonly target: RuntimeExecutableTarget
}): Effect.Effect<
  RuntimeExecutableResolvedTargetArtifact,
  Error,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.realPath(input.hostReleaseRoot)
    const manifest = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
    )(yield* fs.readFileString(path.join(root, "manifest/release.json")))
    if (
      manifest.releaseIdentity.platform === input.target.platform &&
      manifest.releaseIdentity.architecture === input.target.architecture &&
      manifest.releaseIdentity.compatibilityTier ===
        input.target.compatibilityTier
    ) {
      const executablePath = yield* fs.realPath(path.join(root, "bin/outer"))
      const execServerPath = yield* fs.realPath(
        path.join(root, manifest.execServer.relativePath),
      )
      if (
        !executablePath.startsWith(`${root}${path.sep}`) ||
        !execServerPath.startsWith(`${root}${path.sep}`)
      )
        return yield* Effect.fail(
          new Error(
            "The host runtime executable does not match its released bytes.",
          ),
        )
      return {
        executablePath,
        execServer: {
          executablePath: execServerPath,
          sha256: manifest.execServer.sha256,
          byteCount: manifest.execServer.byteCount,
        },
        manifest: yield* Schema.decodeUnknownEffect(
          RuntimeExecutableTargetArtifactSchema,
        )({
          schemaVersion: RUNTIME_EXECUTABLE_TARGET_ARTIFACT_SCHEMA_VERSION,
          identity: manifest.releaseIdentity,
          byteCount: manifest.executableByteCount,
          executableRelativePath: "bin/outer",
        }),
      }
    }
    const resource = manifest.runtimeTargets?.find(
      ({ artifact }) =>
        artifact.identity.platform === input.target.platform &&
        artifact.identity.architecture === input.target.architecture &&
        artifact.identity.compatibilityTier === input.target.compatibilityTier,
    )
    if (!resource)
      return yield* Effect.fail(
        new Error(
          "The host release has no admitted runtime artifact for the execution target.",
        ),
      )
    const targetRoot = path.join(root, resource.rootRelativePath)
    const artifactBytes = yield* fs.readFile(
      path.join(targetRoot, "artifact.json"),
    )
    if ((yield* digest(artifactBytes)) !== resource.manifestSha256)
      return yield* Effect.fail(
        new Error("The runtime target artifact manifest digest changed."),
      )
    const artifact = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(RuntimeExecutableTargetArtifactSchema),
      { onExcessProperty: "error" },
    )(new TextDecoder().decode(artifactBytes))
    if (JSON.stringify(artifact) !== JSON.stringify(resource.artifact))
      return yield* Effect.fail(
        new Error(
          "The runtime target artifact substituted its release identity.",
        ),
      )
    const executablePath = yield* fs.realPath(
      path.join(targetRoot, artifact.executableRelativePath),
    )
    const execServerPath = yield* fs.realPath(
      path.join(targetRoot, resource.execServer.relativePath),
    )
    if (
      !executablePath.startsWith(`${targetRoot}${path.sep}`) ||
      !execServerPath.startsWith(`${targetRoot}${path.sep}`)
    )
      return yield* Effect.fail(
        new Error(
          "The runtime target executable escaped its released artifact root.",
        ),
      )
    return {
      manifest: artifact,
      executablePath,
      execServer: {
        executablePath: execServerPath,
        sha256: resource.execServer.sha256,
        byteCount: resource.execServer.byteCount,
      },
    }
  }).pipe(
    Effect.mapError(
      (cause) =>
        new Error("Runtime target artifact resolution failed.", { cause }),
    ),
  )
export const describeRuntimeTargetResource = (input: {
  readonly hostReleaseRoot: string
  readonly target: RuntimeExecutableTarget
}): Effect.Effect<
  RuntimeExecutableTargetArtifact,
  Error,
  FileSystem.FileSystem | Path.Path
> =>
  readRuntimeTargetResource(input).pipe(Effect.map(({ manifest }) => manifest))

const verifyRuntimeTargetResource = (
  target: RuntimeExecutableTarget,
  resource: RuntimeExecutableResolvedTargetArtifact,
) =>
  Effect.gen(function* () {
    yield* verifyRuntimeTargetExecutableBytes({
      executablePath: resource.executablePath,
      byteCount: resource.manifest.byteCount,
      sha256: resource.manifest.identity.sha256,
      linuxTarget:
        target.platform === "linux"
          ? {
              architecture: target.architecture,
              compatibilityTier: target.compatibilityTier,
            }
          : null,
    })
    yield* verifyRuntimeTargetExecutableBytes({
      executablePath: resource.execServer.executablePath,
      byteCount: resource.execServer.byteCount,
      sha256: resource.execServer.sha256,
      linuxTarget: null,
    })
  }).pipe(Effect.provide(nodeStreamingHashLayer))

const runtimeTargetVerificationFailed = (cause: unknown) =>
  new Error("Runtime target artifact verification failed.", { cause })

export const resolveRuntimeTargetResource = (input: {
  readonly hostReleaseRoot: string
  readonly target: RuntimeExecutableTarget
}): Effect.Effect<
  RuntimeExecutableResolvedTargetArtifact,
  Error,
  FileSystem.FileSystem | Path.Path
> =>
  readRuntimeTargetResource(input).pipe(
    Effect.tap((resource) =>
      verifyRuntimeTargetResource(input.target, resource),
    ),
    Effect.mapError(runtimeTargetVerificationFailed),
  )

const hostReleaseRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const configured = process.env.OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT?.trim()
  const root = configured
    ? path.resolve(configured)
    : path.dirname(path.dirname(currentRuntimeExecutablePath()))
  return configured &&
    !(yield* fs.exists(path.join(root, "manifest/release.json")))
    ? path.join(root, "targets", `bun-${process.platform}-${process.arch}`)
    : root
})

export const nameHostReleaseRuntime = (target: RuntimeExecutableTarget) =>
  Effect.gen(function* () {
    return yield* nameRuntimeTargetResource({
      hostReleaseRoot: yield* hostReleaseRoot,
      target,
    })
  })

export const hostExecServerPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.realPath(yield* hostReleaseRoot)
  const manifest = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(GatewayExecutableReleaseManifestSchema),
  )(yield* fs.readFileString(path.join(root, "manifest/release.json")))
  const executablePath = yield* fs.realPath(
    path.join(root, manifest.execServer.relativePath),
  )
  if (!executablePath.startsWith(`${root}${path.sep}`))
    return yield* Effect.fail(
      new Error("The exec server escaped its release root."),
    )
  yield* verifyRuntimeTargetExecutableBytes({
    executablePath,
    byteCount: manifest.execServer.byteCount,
    sha256: manifest.execServer.sha256,
    linuxTarget: null,
  }).pipe(Effect.provide(nodeStreamingHashLayer))
  return executablePath
})

export const bundledRuntimeTargetArtifactsLayer = Layer.effect(
  RuntimeExecutableTargetArtifacts,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const releaseRoot = yield* hostReleaseRoot
    const verified = yield* Ref.make(new Map<string, string>())
    return {
      describe: (target: RuntimeExecutableTarget) =>
        describeRuntimeTargetResource({
          hostReleaseRoot: releaseRoot,
          target,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
      resolve: (target: RuntimeExecutableTarget) =>
        Effect.gen(function* () {
          const resource = yield* readRuntimeTargetResource({
            hostReleaseRoot: releaseRoot,
            target,
          })
          const info = yield* fs.stat(resource.executablePath)
          const execServerInfo = yield* fs.stat(
            resource.execServer.executablePath,
          )
          const stamp = [
            resource.manifest.identity.sha256,
            String(info.size),
            String(Option.getOrUndefined(info.mtime)?.getTime()),
            String(Option.getOrUndefined(info.ino)),
            resource.execServer.sha256,
            String(execServerInfo.size),
            String(Option.getOrUndefined(execServerInfo.mtime)?.getTime()),
            String(Option.getOrUndefined(execServerInfo.ino)),
          ].join(":")
          if ((yield* Ref.get(verified)).get(resource.executablePath) === stamp)
            return resource
          yield* verifyRuntimeTargetResource(target, resource)
          yield* Ref.update(verified, (held) =>
            new Map(held).set(resource.executablePath, stamp),
          )
          return resource
        }).pipe(
          Effect.mapError(runtimeTargetVerificationFailed),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
        ),
    }
  }),
)
