import { decodeBoundedArchive } from "@outer/utils/bounded-archive"
import { Cause, Effect, Predicate, Semaphore } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type ProductDistribution,
  type ProductDistributionPlugin,
  ProductDistributionError,
} from "#outer/distribution/product-distribution"
import { PeerDial, type PeerProxy } from "#outer/fleet/peer-dial"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

function failure(cause: unknown) {
  if (cause instanceof ProductDistributionError) return cause
  return new ProductDistributionError({
    code: "invalid_artifact",
    message: `Could not download the marketplace plugin: ${String(cause)}`,
    cause,
  })
}

export class AnsweredStatus extends Error {
  readonly status: number
  constructor(url: string, status: number) {
    super(`${url} answered HTTP ${status}.`)
    this.status = status
  }
}

const PROXY_REFUSALS: ReadonlySet<number> = new Set([403, 405, 407, 502, 503])

export function fetchBoundedBytes(
  url: string,
  maximumBytes: number,
  options: { readonly followRedirects?: boolean } = {},
): Effect.Effect<Uint8Array, Error> {
  return Effect.gen(function* () {
    const proxy = (yield* PeerDial).proxyTo(url)
    return yield* proxy === undefined
      ? fetchBoundedBytesBy(url, maximumBytes, options, undefined)
      : fetchBoundedBytesBy(url, maximumBytes, options, proxy).pipe(
          Effect.catch((failure) =>
            failure instanceof AnsweredStatus &&
            !PROXY_REFUSALS.has(failure.status)
              ? Effect.fail(failure)
              : fetchBoundedBytesBy(url, maximumBytes, options, undefined),
          ),
        )
  })
}

function fetchBoundedBytesBy(
  url: string,
  maximumBytes: number,
  options: { readonly followRedirects?: boolean },
  proxy: PeerProxy | undefined,
): Effect.Effect<Uint8Array, Error> {
  return Effect.tryPromise({
    try: async (signal) => {
      const init: RequestInit & { proxy?: PeerProxy } = {
        signal,
        credentials: "omit",
        redirect: options.followRedirects === false ? "error" : "follow",
      }
      if (proxy !== undefined) init.proxy = proxy
      const response = await fetch(url, init)
      if (!response.ok || !response.body)
        throw new AnsweredStatus(url, response.status)
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > maximumBytes)
            throw new Error(`${url} is larger than its size limit.`)
          chunks.push(chunk.value)
        }
      } finally {
        await reader.cancel()
      }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return bytes
    },
    catch: (cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
  })
}

function unreached(url: string, cause: unknown) {
  const where = `${URL.parse(url)?.host ?? url}, where the marketplace keeps it,`
  const reason =
    cause instanceof AnsweredStatus
      ? `${where} answered HTTP ${cause.status}.`
      : Cause.isTimeoutError(cause)
        ? `${where} did not answer within 2 minutes.`
        : Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)
          ? `${where} could not be reached.`
          : undefined
  return reason === undefined
    ? failure(cause)
    : new ProductDistributionError({
        code: "invalid_artifact",
        message: reason,
        cause,
      })
}

function fetchPluginArchive(
  url: string,
  maximumBytes: number,
): Effect.Effect<Uint8Array, ProductDistributionError> {
  return fetchBoundedBytes(url, maximumBytes).pipe(
    Effect.timeout("2 minutes"),
    Effect.mapError((cause) => unreached(url, cause)),
  )
}

export function makePluginDownloader(
  fetchArchive = fetchPluginArchive,
  cacheDirectory?: string,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const serial = yield* Semaphore.make(1)
    const cacheRoot =
      cacheDirectory ??
      path.join(outerRuntimeRoots(path).storeRoot, "marketplace")
    const resolve = (plugin: ProductDistributionPlugin) =>
      Effect.gen(function* () {
        if (!plugin.downloadUrl) return plugin
        const fingerprint = plugin.integrity.artifactFingerprint
        if (!/^[a-f0-9]{64}$/u.test(fingerprint))
          return yield* Effect.fail(failure("Invalid artifact fingerprint."))
        const root = path.join(cacheRoot, fingerprint)
        const expected = Object.entries(plugin.integrity.files)
        const verify = (relative: string, bytes: Uint8Array) => {
          const declared = plugin.integrity.files[relative]
          if (declared === undefined || bytes.byteLength !== declared.bytes)
            return Effect.succeed(false)
          return crypto
            .digest("SHA-256", bytes)
            .pipe(
              Effect.map((digest) => Hex.encode(digest) === declared.sha256),
            )
        }
        const validCache = yield* Effect.gen(function* () {
          if (!(yield* fs.exists(path.join(root, "integrity.json"))))
            return false
          if (
            (yield* fs.readFileString(path.join(root, "integrity.json"))) !==
            JSON.stringify(plugin.integrity)
          )
            return false
          for (const [relative] of expected) {
            if (
              !(yield* verify(
                relative,
                yield* fs.readFile(path.join(root, relative)),
              ))
            )
              return false
          }
          return true
        }).pipe(Effect.catch(() => Effect.succeed(false)))
        if (validCache) return { ...plugin, sourceRoot: root }
        const bound =
          plugin.integrity.totalBytes + 4096 * (expected.length + 32)
        const bytes = yield* fetchArchive(plugin.downloadUrl, bound)
        const files = yield* decodeBoundedArchive({
          bytes,
          mediaType: "application/gzip",
          stripRoot: null,
          maximumExpandedBytes: bound,
          maximumFiles: expected.length + 1,
        })
        const payloads = files.filter((file) => file.path !== "integrity.json")
        const verified = yield* Effect.forEach(payloads, (file) =>
          verify(file.path, file.bytes),
        )
        if (
          payloads.length !== expected.length ||
          verified.some((valid) => !valid)
        )
          return yield* Effect.fail(
            failure("Downloaded files do not match the catalog integrity."),
          )
        yield* fs.makeDirectory(cacheRoot, { recursive: true, mode: 0o700 })
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const staging = yield* Effect.acquireRelease(
              fs.makeTempDirectory({
                directory: cacheRoot,
                prefix: ".download-",
              }),
              (directory) =>
                fs
                  .remove(directory, { recursive: true, force: true })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        "A downloaded plugin's temporary folder was not removed.",
                        { cause },
                      ),
                    ),
                  ),
            )
            for (const file of payloads) {
              const target = path.join(staging, file.path)
              yield* fs.makeDirectory(path.dirname(target), { recursive: true })
              yield* fs.writeFile(target, file.bytes, {
                mode: file.executable ? 0o700 : 0o600,
              })
            }
            yield* fs.writeFileString(
              path.join(staging, "integrity.json"),
              JSON.stringify(plugin.integrity),
            )
            yield* fs.remove(root, { recursive: true, force: true })
            yield* fs.rename(staging, root)
            return { ...plugin, sourceRoot: root }
          }),
        )
      }).pipe(Semaphore.withPermit(serial), Effect.mapError(failure))
    return {
      resolve,
      sourceRootOf: (artifactFingerprint: string) =>
        path.join(cacheRoot, artifactFingerprint),
    }
  })
}

export function withDownloadablePlugins(
  distribution: ProductDistribution,
  fetchArchive = fetchPluginArchive,
  cacheDirectory?: string,
) {
  return Effect.gen(function* () {
    const downloader = yield* makePluginDownloader(fetchArchive, cacheDirectory)
    return {
      ...distribution,
      plugins: distribution.plugins.map((plugin) =>
        plugin.downloadUrl
          ? {
              ...plugin,
              sourceRoot: downloader.sourceRootOf(
                plugin.integrity.artifactFingerprint,
              ),
            }
          : plugin,
      ),
      resolvePluginArtifact: downloader.resolve,
    }
  })
}
