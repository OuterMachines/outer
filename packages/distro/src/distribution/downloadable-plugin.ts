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
import { MAXIMUM_PLUGIN_INTEGRITY_BYTES } from "#outer/plugins/artifact-schemas"
import { artifactFingerprintFor } from "#outer/plugins/artifact-validator"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const MAXIMUM_REDIRECT_HOPS = 5
const MAXIMUM_PLUGIN_ARCHIVE_FILES = 10_000

function isPrivateOrLoopbackRedirectHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "")
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("::ffff:")
  ) {
    return true
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (!ipv4) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

function validateRedirectTarget(current: URL, location: string): URL {
  if (!URL.canParse(location, current)) {
    throw new Error(`${current.href} redirected to an invalid URL.`)
  }
  const next = new URL(location, current)
  if (next.protocol !== "https:") {
    throw new Error(`${current.href} redirected to non-HTTPS URL ${next.href}.`)
  }
  if (next.username.length > 0 || next.password.length > 0) {
    throw new Error(`${current.href} redirected to a credential-bearing URL.`)
  }
  if (isPrivateOrLoopbackRedirectHost(next.hostname)) {
    throw new Error(
      `${current.href} redirected to a private or loopback address.`,
    )
  }
  return next
}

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
      let currentUrl = new URL(url)
      let response: Response | undefined
      for (let hop = 0; hop <= MAXIMUM_REDIRECT_HOPS; hop++) {
        const init: RequestInit & { proxy?: PeerProxy } = {
          signal,
          credentials: "omit",
          redirect: "manual",
        }
        if (proxy !== undefined) init.proxy = proxy
        response = await fetch(currentUrl.href, init)
        if (
          response.status >= 300 &&
          response.status < 400 &&
          response.headers.has("location")
        ) {
          if (
            options.followRedirects === false ||
            currentUrl.protocol !== "https:"
          ) {
            throw new Error(
              `${currentUrl.href} attempted a disallowed redirect.`,
            )
          }
          if (hop === MAXIMUM_REDIRECT_HOPS) {
            throw new Error(`${url} exceeded maximum redirect hops.`)
          }
          const location = response.headers.get("location") ?? ""
          await response.body?.cancel().catch(() => undefined)
          currentUrl = validateRedirectTarget(currentUrl, location)
          continue
        }
        break
      }
      if (!response || !response.ok || !response.body)
        throw new AnsweredStatus(currentUrl.href, response?.status ?? 0)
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
  const followRedirects = URL.parse(url)?.protocol === "https:"
  return fetchBoundedBytes(url, maximumBytes, { followRedirects }).pipe(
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
        const computedFingerprint = yield* artifactFingerprintFor(
          plugin.integrity,
        ).pipe(Effect.provideService(Crypto.Crypto, crypto))
        if (computedFingerprint !== fingerprint)
          return yield* Effect.fail(
            failure(
              "Plugin catalog artifactFingerprint does not match its integrity record.",
            ),
          )
        const root = path.join(cacheRoot, fingerprint)
        const expected = Object.entries(plugin.integrity.files)
        if (expected.length > MAXIMUM_PLUGIN_ARCHIVE_FILES)
          return yield* Effect.fail(
            failure("Plugin catalog declares too many files."),
          )
        const declaredTotalBytes = expected.reduce(
          (sum, [, meta]) => sum + meta.bytes,
          0,
        )
        if (
          declaredTotalBytes !== plugin.integrity.totalBytes ||
          declaredTotalBytes > MAXIMUM_PLUGIN_INTEGRITY_BYTES
        )
          return yield* Effect.fail(
            failure(
              "Plugin catalog totalBytes is invalid or exceeds the maximum archive size.",
            ),
          )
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
        const bound = Math.min(
          MAXIMUM_PLUGIN_INTEGRITY_BYTES +
            4096 * (MAXIMUM_PLUGIN_ARCHIVE_FILES + 32),
          declaredTotalBytes + 4096 * (expected.length + 32),
        )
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
                      Cause.hasInterruptsOnly(cause)
                        ? Effect.interrupt
                        : Effect.logWarning(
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
      sourceRootOf: (artifactFingerprint: string) => {
        if (!/^[a-f0-9]{64}$/u.test(artifactFingerprint)) {
          throw new RangeError("Invalid artifact fingerprint.")
        }
        return path.join(cacheRoot, artifactFingerprint)
      },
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
