import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { Clock, Context, Data, Effect, Layer, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"
import * as Hex from "effect/encoding/Hex"

export const VM_PACKAGE_CACHE_ORIGIN = "https://vm-packages.outer.internal"
export const VM_PACKAGE_MAXIMUM_BYTES = 256 * 1024 * 1024
const DEFAULT_CACHE_BYTES = 8 * 1024 * 1024 * 1024
const DigestSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
const EntrySchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}-[a-f0-9]{64}$/u),
)

export class VmPackageCacheError extends Data.TaggedError(
  "VmPackageCacheError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const decodeVmPackageRequest = (url: URL) =>
  Effect.gen(function* () {
    const sha256 = yield* Schema.decodeUnknownEffect(DigestSchema)(
      url.pathname.slice("/v1/".length),
    )
    if (
      !url.pathname.startsWith("/v1/") ||
      (url.searchParams.get("url")?.length ?? 0) > 12_000
    )
      return yield* Effect.fail(
        new VmPackageCacheError({
          message: "Invalid VM package cache request.",
        }),
      )
    const encoded = yield* Effect.fromResult(
      Base64Url.decode(url.searchParams.get("url") ?? ""),
    )
    const upstream = yield* Effect.try(
      () => new URL(new TextDecoder().decode(encoded)),
    )
    if (
      upstream.protocol !== "https:" ||
      upstream.username ||
      upstream.password ||
      upstream.hash ||
      (upstream.port && upstream.port !== "443")
    )
      return yield* Effect.fail(
        new VmPackageCacheError({
          message:
            "VM packages require a public HTTPS URL without credentials.",
        }),
      )
    return { sha256, url: upstream.href }
  }).pipe(
    Effect.mapError(
      (cause) =>
        new VmPackageCacheError({
          message: "Invalid VM package cache request.",
          cause,
        }),
    ),
  )

export class VmPackageCache extends Context.Service<
  VmPackageCache,
  {
    readonly get: (input: {
      readonly owner: string
      readonly sha256: string
      readonly download: Effect.Effect<Uint8Array, VmPackageCacheError>
    }) => Effect.Effect<
      { readonly bytes: Uint8Array; readonly hit: boolean },
      VmPackageCacheError
    >
  }
>()("@outer/distro/VmPackageCache") {}

const makeVmPackageCache = (input: {
  readonly root: string
  readonly maximumBytes?: number
  readonly maximumPackageBytes?: number
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const directory = yield* makePermitsInTurn(1)
    const fills = makeKeyedPermits()
    const maximumBytes = input.maximumBytes ?? DEFAULT_CACHE_BYTES
    const maximumPackageBytes =
      input.maximumPackageBytes ?? VM_PACKAGE_MAXIMUM_BYTES
    const digest = (bytes: Uint8Array) =>
      crypto.digest("SHA-256", bytes).pipe(Effect.map(Hex.encode))
    const fail = (message: string) =>
      Effect.fail(new VmPackageCacheError({ message }))
    const prune = (requiredBytes: number) =>
      Effect.gen(function* () {
        const entries = []
        for (const name of yield* fs.readDirectory(input.root)) {
          const file = path.join(input.root, name)
          const stat = yield* fs.stat(file)
          const modified = Option.getOrElse(
            stat.mtime,
            () => new Date(0),
          ).getTime()
          if (Schema.is(EntrySchema)(name) && stat.type === "File") {
            entries.push({ file, modified, bytes: Number(stat.size) })
          } else if (
            name.startsWith(".download-") &&
            modified < (yield* Clock.currentTimeMillis) - 86_400_000
          ) {
            yield* fs.remove(file, { recursive: true, force: true })
          }
        }
        let size = entries.reduce(
          (total, entry) => total + entry.bytes,
          requiredBytes,
        )
        for (const entry of entries.sort(
          (left, right) => left.modified - right.modified,
        )) {
          if (size <= maximumBytes) break
          yield* fs.remove(entry.file, { force: true })
          size -= entry.bytes
        }
      })
    const readVerified = (target: string, sha256: string) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(target))) return Option.none<Uint8Array>()
        const stat = yield* fs.stat(target)
        if (
          stat.type === "File" &&
          Number(stat.size) <= maximumPackageBytes &&
          Number(stat.size) <= maximumBytes
        ) {
          const bytes = yield* fs.readFile(target)
          if ((yield* digest(bytes)) === sha256) {
            const now = new Date(yield* Clock.currentTimeMillis)
            yield* fs.utimes(target, now, now)
            return Option.some(bytes)
          }
        }
        yield* fs.remove(target, { recursive: true, force: true })
        return Option.none<Uint8Array>()
      })
    const save = (target: string, bytes: Uint8Array) =>
      Effect.gen(function* () {
        yield* prune(bytes.byteLength)
        yield* Effect.scoped(
          Effect.gen(function* () {
            const stage = yield* fs.makeTempDirectoryScoped({
              directory: input.root,
              prefix: ".download-",
            })
            const file = path.join(stage, "package")
            yield* fs.writeFile(file, bytes, { mode: 0o600 })
            yield* fs.rename(file, target)
          }),
        )
      })
    return VmPackageCache.of({
      get: (request) =>
        Effect.gen(function* () {
          yield* Schema.decodeUnknownEffect(DigestSchema)(request.sha256)
          const owner = yield* digest(new TextEncoder().encode(request.owner))
          const target = path.join(input.root, `${owner}-${request.sha256}`)
          yield* fs.makeDirectory(input.root, { recursive: true, mode: 0o700 })
          return yield* fills.withPermit(
            target,
            Effect.gen(function* () {
              const cached = yield* directory.withPermit(
                readVerified(target, request.sha256),
              )
              if (Option.isSome(cached))
                return { bytes: cached.value, hit: true }
              const bytes = yield* request.download
              if (
                bytes.byteLength > maximumPackageBytes ||
                bytes.byteLength > maximumBytes
              )
                return yield* fail(
                  "The VM package exceeds the download cache size limit.",
                )
              if ((yield* digest(bytes)) !== request.sha256)
                return yield* fail(
                  "The VM package download does not match its pinned SHA-256.",
                )
              yield* directory.withPermit(save(target, bytes))
              return { bytes, hit: false }
            }),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof VmPackageCacheError
              ? cause
              : new VmPackageCacheError({
                  message:
                    "The VM package cache could not read or save a verified package.",
                  cause,
                }),
          ),
        ),
    })
  })

export const vmPackageCacheLayer = (
  input: Parameters<typeof makeVmPackageCache>[0],
) => Layer.effect(VmPackageCache, makeVmPackageCache(input))
