import {
  assertRuntimePackChannelCompatibility,
  isLinuxMuslExecutable,
  isLinuxTargetExecutable,
  isRuntimePackChannelManagedTarget,
  runtimePackChannelDigest,
  runtimePackChannelUrl,
  runtimePackChannelVersionCandidates,
  runtimePackProvisionFingerprint,
  runtimePackSourceRedirectAllowed,
  selectRuntimePackChannelVersion,
  validateRuntimePackProvision,
  type RuntimePackChannelManagedTarget,
  type RuntimePackStaticManagedSource,
  type RuntimePackProvision,
} from "@outer/services/runtime-executable"
import {
  decodeBoundedArchive,
  extractBoundedTarMembers,
} from "@outer/utils/bounded-archive"
import { Context, Effect, Layer } from "effect"
import {
  type RuntimePackProvisionRefreshSource,
  RuntimePackProvisionRefreshError,
  runtimePackSourceBytesSha256,
  verifyRuntimePackProvisionRefresh,
  verifyWitnessOnlyRuntimePackProvision,
} from "#outer-authoring/runtime-pack-provision-refresh"

type RuntimePackSourceResponse = {
  readonly status: number
  readonly location: string | null
  readonly contentType?: string | null
  readonly bytes: Uint8Array
}

export class RuntimePackProvisionSourceClient extends Context.Service<
  RuntimePackProvisionSourceClient,
  {
    readonly get: (input: {
      readonly url: string
      readonly maximumBytes: number
      readonly timeoutMilliseconds?: number | undefined
    }) => Effect.Effect<
      RuntimePackSourceResponse,
      RuntimePackProvisionRefreshError
    >
  }
>()("@outer/authoring/RuntimePackProvisionSourceClient") {}

export const RUNTIME_PACK_SOURCE_ASSET_TIMEOUT_MILLISECONDS = 300_000

function sourceError(message: string, cause?: unknown) {
  return new RuntimePackProvisionRefreshError({ code: "io", message, cause })
}

const sourceFetch = (input: {
  readonly url: string
  readonly maximumBytes: number
  readonly timeoutMilliseconds?: number | undefined
}) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(input.url, { signal, redirect: "manual", credentials: "omit" }),
      catch: (cause) =>
        sourceError("Runtime-pack source request failed.", cause),
    })
    const body = response.body
    const bytes =
      body === null
        ? new Uint8Array()
        : yield* Effect.acquireUseRelease(
            Effect.sync(() => body.getReader()),
            (reader) =>
              Effect.gen(function* () {
                const chunks: Uint8Array[] = []
                let size = 0
                while (true) {
                  const chunk = yield* Effect.tryPromise({
                    try: () => reader.read(),
                    catch: (cause) =>
                      sourceError(
                        "Runtime-pack source body could not be read.",
                        cause,
                      ),
                  })
                  if (chunk.done) break
                  size += chunk.value.byteLength
                  if (size > input.maximumBytes)
                    return yield* Effect.fail(
                      sourceError(
                        "Runtime-pack source exceeds its declared byte bound.",
                      ),
                    )
                  chunks.push(chunk.value)
                }
                const result = new Uint8Array(size)
                let offset = 0
                for (const chunk of chunks) {
                  result.set(chunk, offset)
                  offset += chunk.byteLength
                }
                return result
              }),
            (reader) =>
              Effect.tryPromise({
                try: () => reader.cancel(),
                catch: (cause) =>
                  sourceError(
                    "Runtime-pack source reader could not be closed.",
                    cause,
                  ),
              }).pipe(Effect.ignore),
          )
    return {
      status: response.status,
      location: response.headers.get("location"),
      contentType: response.headers.get("content-type"),
      bytes,
    }
  }).pipe(
    Effect.timeout(input.timeoutMilliseconds ?? 30_000),
    Effect.mapError((cause) =>
      cause instanceof RuntimePackProvisionRefreshError
        ? cause
        : sourceError(
            "Runtime-pack source request exceeded its deadline.",
            cause,
          ),
    ),
  )

export const runtimePackProvisionSourceClientLayer = Layer.succeed(
  RuntimePackProvisionSourceClient,
  RuntimePackProvisionSourceClient.of({ get: sourceFetch }),
)

function runtimePackManagedSourceUrl(
  source: RuntimePackStaticManagedSource | RuntimePackProvisionRefreshSource,
) {
  if (source.kind === "bundled-runtime-executable")
    throw new RuntimePackProvisionRefreshError({
      code: "invalid_provision",
      message:
        "Bundled executable sources are verified by the product release owner.",
    })
  if (source.kind === "local-directory")
    throw new RuntimePackProvisionRefreshError({
      code: "invalid_provision",
      message:
        "Local directory sources are verified by the machine that holds them.",
    })
  if (source.kind === "https-objects")
    throw new RuntimePackProvisionRefreshError({
      code: "invalid_provision",
      message:
        "File-object sources are published by Outer's own release feed and are not plugin provisions.",
    })
  if (source.kind === "https-archive") return source.url
  const encodedName = source.packageName.replace("/", "%2F")
  const leaf = source.packageName.slice(source.packageName.lastIndexOf("/") + 1)
  return `https://registry.npmjs.org/${encodedName}/-/${leaf}-${source.version}.tgz`
}

function readBoundedHttpsResponse(input: {
  readonly url: string
  readonly redirectOrigins: ReadonlyArray<string> | undefined
  readonly maximumBytes: number
  readonly expectedBytes?: number | undefined
  readonly timeoutMilliseconds?: number | undefined
}) {
  return Effect.gen(function* () {
    const client = yield* RuntimePackProvisionSourceClient
    const original = yield* Effect.try({
      try: () => new URL(input.url),
      catch: (cause) =>
        sourceError("Runtime-pack source URL is invalid.", cause),
    })
    let current = original
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      if (
        !runtimePackSourceRedirectAllowed({
          originalUrl: original,
          url: current,
          redirectOrigins: input.redirectOrigins,
        })
      )
        return yield* Effect.fail(
          sourceError(
            "Runtime-pack source redirect escaped its declared HTTPS authority.",
          ),
        )
      const response = yield* client.get({
        url: current.href,
        maximumBytes: input.maximumBytes,
        timeoutMilliseconds: input.timeoutMilliseconds,
      })
      if (response.bytes.byteLength > input.maximumBytes)
        return yield* Effect.fail(
          sourceError("Runtime-pack source exceeds its declared byte bound."),
        )
      if (response.status >= 300 && response.status < 400) {
        if (!response.location || redirects === 3)
          return yield* Effect.fail(
            sourceError(
              "Runtime-pack source redirect chain is incomplete or excessive.",
            ),
          )
        const location = response.location
        current = yield* Effect.try({
          try: () => new URL(location, current),
          catch: (cause) =>
            sourceError("Runtime-pack source redirect URL is invalid.", cause),
        })
        continue
      }
      if (
        response.status !== 200 ||
        (input.expectedBytes !== undefined &&
          response.bytes.byteLength !== input.expectedBytes)
      )
        return yield* Effect.fail(
          sourceError(
            "Runtime-pack source status or exact byte count changed.",
          ),
        )
      return response
    }
    return yield* Effect.fail(
      sourceError("Runtime-pack source did not produce a bounded response."),
    )
  })
}

export function readRuntimePackSourceBytes(input: {
  readonly source:
    | RuntimePackStaticManagedSource
    | RuntimePackProvisionRefreshSource
  readonly maximumBytes: number
  readonly expectedBytes?: number | undefined
  readonly timeoutMilliseconds?: number | undefined
}) {
  return Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => runtimePackManagedSourceUrl(input.source),
      catch: (cause) =>
        sourceError("Runtime-pack source URL is invalid.", cause),
    })
    const response = yield* readBoundedHttpsResponse({
      url,
      redirectOrigins:
        input.source.kind === "https-archive"
          ? input.source.redirectOrigins
          : undefined,
      maximumBytes: input.maximumBytes,
      expectedBytes: input.expectedBytes,
      timeoutMilliseconds: input.timeoutMilliseconds,
    })
    return response.bytes
  })
}

function readRuntimePackProvisionSource(
  source: Exclude<
    RuntimePackStaticManagedSource,
    { readonly kind: "local-directory" | "https-objects" }
  >,
) {
  return readRuntimePackSourceBytes({
    source,
    maximumBytes: source.bytes,
    expectedBytes: source.bytes,
  })
}

function channelFailure(message: string, cause?: unknown) {
  return new RuntimePackProvisionRefreshError({
    code: "closure_mismatch",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function extractInMemoryTarMembers(input: {
  readonly bytes: Uint8Array
  readonly compression: "gzip" | "none"
  readonly include: ReadonlySet<string>
  readonly maximumExpandedBytes: number
  readonly maximumStoredBytes: number
}) {
  return Effect.gen(function* () {
    const chunkBytes = 1_048_576
    let offset = 0
    const files: Array<{ readonly path: string; readonly bytes: Uint8Array }> =
      []
    yield* extractBoundedTarMembers({
      read: Effect.sync(() => {
        if (offset >= input.bytes.byteLength) return null
        const chunk = input.bytes.subarray(offset, offset + chunkBytes)
        offset += chunk.byteLength
        return chunk
      }),
      compression: input.compression,
      include: input.include,
      maximumExpandedBytes: input.maximumExpandedBytes,
      maximumStoredBytes: input.maximumStoredBytes,
      sink: {
        open: (member) =>
          Effect.sync(() => {
            const chunks: Uint8Array[] = []
            return {
              write: (bytes: Uint8Array) =>
                Effect.sync(() => {
                  chunks.push(bytes.slice())
                }),
              close: Effect.sync(() => {
                const bytes = new Uint8Array(member.bytes)
                let position = 0
                for (const chunk of chunks) {
                  bytes.set(chunk, position)
                  position += chunk.byteLength
                }
                files.push({ path: member.archivePath, bytes })
              }),
            }
          }),
      },
    })
    return files
  })
}

type RuntimePackChannelVerification = {
  readonly channelId: string
  readonly version: string
  readonly assetUrl: string
  readonly assetSha256: `sha256:${string}`
  readonly assetBytes: number
  readonly storedBytes: number
  readonly members: ReadonlyArray<{
    readonly path: string
    readonly bytes: number
    readonly executable: boolean
  }>
}

function verifyRuntimePackChannelTarget(input: {
  readonly provision: RuntimePackProvision
  readonly target: RuntimePackChannelManagedTarget
}) {
  return Effect.gen(function* () {
    const { source } = input.target
    const redirectOrigins = source.asset.redirectOrigins
    const documentFailure = (cause: { readonly message: string }) =>
      channelFailure(cause.message, cause)
    const versionResponse = yield* readBoundedHttpsResponse({
      url: source.version.url,
      redirectOrigins,
      maximumBytes: source.version.maximumBytes,
    })
    const { candidates, versionDocument } =
      yield* runtimePackChannelVersionCandidates(
        source,
        versionResponse.bytes,
      ).pipe(Effect.mapError(documentFailure))
    const version = yield* selectRuntimePackChannelVersion({
      source,
      floor: input.provision.version,
      candidates,
    }).pipe(Effect.mapError(documentFailure))
    const digestResponse = yield* readBoundedHttpsResponse({
      url: runtimePackChannelUrl(source.digest.urlTemplate, version),
      redirectOrigins,
      maximumBytes: source.digest.maximumBytes,
    })
    const digest = yield* runtimePackChannelDigest(
      source,
      digestResponse.bytes,
    ).pipe(Effect.mapError(documentFailure))
    yield* assertRuntimePackChannelCompatibility(
      source,
      digest.digestDocument ?? versionDocument,
    ).pipe(Effect.mapError(documentFailure))
    if (
      digest.assetBytes !== null &&
      digest.assetBytes > source.asset.maximumBytes
    )
      return yield* Effect.fail(
        channelFailure(
          `Runtime-pack channel ${source.channelId} asset exceeds its declared download bound.`,
        ),
      )
    const assetUrl = runtimePackChannelUrl(source.asset.urlTemplate, version)
    const assetResponse = yield* readBoundedHttpsResponse({
      url: assetUrl,
      redirectOrigins,
      maximumBytes: source.asset.maximumBytes,
      timeoutMilliseconds: RUNTIME_PACK_SOURCE_ASSET_TIMEOUT_MILLISECONDS,
      expectedBytes: digest.assetBytes ?? undefined,
    })
    const contentType =
      assetResponse.contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? null
    if (
      contentType === null ||
      !source.asset.acceptedContentTypes.includes(contentType)
    )
      return yield* Effect.fail(
        channelFailure(
          `Runtime-pack channel ${source.channelId} asset media type ${contentType ?? "missing"} is not declared.`,
        ),
      )
    const assetSha256 = runtimePackSourceBytesSha256(assetResponse.bytes)
    if (assetSha256 !== digest.assetSha256)
      return yield* Effect.fail(
        channelFailure(
          `Runtime-pack channel ${source.channelId} asset does not match its published digest.`,
        ),
      )
    const declared =
      source.layout.kind === "archive"
        ? source.layout.members
        : [
            {
              archivePath: source.layout.path,
              path: source.layout.path,
              executable: true,
            },
          ]
    const layout = source.layout
    const extracted =
      layout.kind === "single-file"
        ? [{ path: layout.path, bytes: assetResponse.bytes }]
        : yield* (
            layout.mediaType === "application/zip"
              ? decodeBoundedArchive({
                  bytes: assetResponse.bytes,
                  mediaType: "application/zip",
                  stripRoot: null,
                  maximumExpandedBytes: source.maximumExpandedBytes,
                  maximumFiles: declared.length,
                  include: new Set(
                    declared.map(({ archivePath }) => archivePath),
                  ),
                })
              : extractInMemoryTarMembers({
                  bytes: assetResponse.bytes,
                  compression:
                    layout.mediaType === "application/gzip" ? "gzip" : "none",
                  include: new Set(
                    declared.map(({ archivePath }) => archivePath),
                  ),
                  maximumExpandedBytes: source.maximumExpandedBytes,
                  maximumStoredBytes: source.maximumStoredBytes,
                })
          ).pipe(
            Effect.mapError((cause) =>
              channelFailure(
                `Runtime-pack channel ${source.channelId} archive does not expand within its declared layout: ${cause.message}`,
                cause,
              ),
            ),
          )
    const byArchivePath = new Map(extracted.map((file) => [file.path, file]))
    const members = []
    let storedBytes = 0
    for (const member of declared) {
      const file = byArchivePath.get(member.archivePath)
      if (!file)
        return yield* Effect.fail(
          channelFailure(
            `Runtime-pack channel ${source.channelId} release ${version} lacks declared member ${member.archivePath}.`,
          ),
        )
      if (
        member.executable &&
        input.target.target.platform === "linux" &&
        !isLinuxTargetExecutable({
          bytes: file.bytes,
          architecture: input.target.target.architecture,
          compatibilityTier: input.target.target.compatibilityTier,
        })
      )
        return yield* Effect.fail(
          channelFailure(
            `Runtime-pack channel ${source.channelId} member ${member.archivePath} is neither static nor linked against ${input.target.target.compatibilityTier === "musl" ? "musl" : "glibc"} for linux-${input.target.target.architecture}.`,
          ),
        )
      storedBytes += file.bytes.byteLength
      members.push({
        path: member.path,
        bytes: file.bytes.byteLength,
        executable: member.executable,
      })
    }
    if (
      storedBytes > source.maximumStoredBytes ||
      (source.layout.kind === "single-file" &&
        storedBytes > source.maximumExpandedBytes)
    )
      return yield* Effect.fail(
        channelFailure(
          `Runtime-pack channel ${source.channelId} members exceed their declared storage bound.`,
        ),
      )
    return {
      channelId: source.channelId,
      version,
      assetUrl,
      assetSha256,
      assetBytes: assetResponse.bytes.byteLength,
      storedBytes,
      members,
    } satisfies RuntimePackChannelVerification
  })
}

function verifyStaticMuslExecutables(input: {
  readonly packId: string
  readonly source: Exclude<
    RuntimePackStaticManagedSource,
    {
      readonly kind:
        | "bundled-runtime-executable"
        | "local-directory"
        | "https-objects"
    }
  >
  readonly sourceBytes: Uint8Array
  readonly architecture: "arm64" | "x64"
  readonly executablePaths: ReadonlyArray<string>
  readonly maximumBytes: number
}) {
  return Effect.gen(function* () {
    const files = yield* decodeBoundedArchive({
      bytes: input.sourceBytes,
      mediaType:
        input.source.kind === "npm-package"
          ? "application/gzip"
          : input.source.mediaType,
      stripRoot: input.source.kind === "npm-package" ? "package" : null,
      maximumFiles: input.executablePaths.length,
      maximumExpandedBytes: input.maximumBytes,
      include: new Set(input.executablePaths),
    }).pipe(
      Effect.mapError((cause) =>
        channelFailure(
          `Runtime-pack ${input.packId} source could not be expanded for ELF inspection: ${cause.message}`,
          cause,
        ),
      ),
    )
    for (const path of input.executablePaths) {
      const file = files.find((candidate) => candidate.path === path)
      if (!file || !isLinuxMuslExecutable(file.bytes, input.architecture))
        return yield* Effect.fail(
          channelFailure(
            `Runtime-pack ${input.packId} executable ${path} is neither static nor linked against musl for linux-${input.architecture}.`,
          ),
        )
    }
    return yield* Effect.void
  })
}

export function verifyRuntimePackProvisionSources(
  provision: RuntimePackProvision,
) {
  return Effect.gen(function* () {
    const decoded = yield* validateRuntimePackProvision(provision).pipe(
      Effect.mapError(
        (cause) =>
          new RuntimePackProvisionRefreshError({
            code: "invalid_provision",
            message: "Runtime-pack provision source inventory is invalid.",
            cause,
          }),
      ),
    )
    if (decoded.managedTargets.length === 0) {
      const result = yield* verifyWitnessOnlyRuntimePackProvision(decoded)
      return { ...result, verifiedTargets: 0 }
    }
    for (const target of decoded.managedTargets) {
      if (isRuntimePackChannelManagedTarget(target)) {
        yield* verifyRuntimePackChannelTarget({ provision: decoded, target })
        continue
      }
      if (target.source.kind === "bundled-runtime-executable")
        return yield* Effect.fail(
          new RuntimePackProvisionRefreshError({
            code: "invalid_provision",
            message:
              "Bundled executable provisions must be verified against their product release.",
          }),
        )
      if (target.source.kind === "local-directory")
        return yield* Effect.fail(
          new RuntimePackProvisionRefreshError({
            code: "invalid_provision",
            message:
              "Local directory provisions are machine-local and are not plugin provisions.",
          }),
        )
      if (target.source.kind === "https-objects")
        return yield* Effect.fail(
          new RuntimePackProvisionRefreshError({
            code: "invalid_provision",
            message:
              "File-object provisions are published by Outer's own release feed and are not plugin provisions.",
          }),
        )
      const bytes = yield* readRuntimePackProvisionSource(target.source)
      yield* verifyRuntimePackProvisionRefresh({
        provision: decoded,
        target: target.target,
        source:
          target.source.kind === "npm-package"
            ? {
                kind: "npm-package",
                packageName: target.source.packageName,
                version: target.source.version,
                lifecycleScripts: [],
              }
            : target.source,
        sourceBytes: bytes,
        entrypoints: target.entrypoints,
        maximumFiles: target.files.length,
        maximumBytes:
          target.totalBytes + target.files.length * 1024 + 1_048_576,
      })
      if (
        target.target.platform === "linux" &&
        target.target.compatibilityTier === "musl"
      )
        yield* verifyStaticMuslExecutables({
          packId: decoded.packId,
          source: target.source,
          sourceBytes: bytes,
          architecture: target.target.architecture,
          executablePaths: target.entrypoints
            .filter(({ kind }) => kind === "executable")
            .map(({ path }) => path),
          maximumBytes:
            target.totalBytes + target.files.length * 1024 + 1_048_576,
        })
    }
    return {
      provision: decoded,
      provisionFingerprint: runtimePackProvisionFingerprint(decoded),
      verifiedTargets: decoded.managedTargets.length,
    }
  })
}
