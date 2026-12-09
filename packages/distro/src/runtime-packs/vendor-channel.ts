import {
  compareRuntimePackSemver,
  parseRuntimePackSemver,
  runtimePackChannelUrl,
  runtimePackSourceRedirectAllowed,
  type RuntimePackSemver,
  type RuntimePackVendorReleaseChannelSource,
} from "@outer/services/runtime-executable"
import { Clock, Data, Effect, Result, Schema, Scope } from "effect"
import { FileSystem } from "effect/FileSystem"
import {
  type Sha256Hasher,
  StreamingHash,
} from "@outer/services/streaming-hash"
import { makeTransferCollector } from "#outer/runtime-packs/transfer-collector"
import * as Hex from "effect/encoding/Hex"

const RUNTIME_PACK_CHANNEL_DOCUMENT_TIMEOUT_MILLISECONDS = 30_000
export const RUNTIME_PACK_CHANNEL_ASSET_IDLE_TIMEOUT_MILLISECONDS = 60_000
const RUNTIME_PACK_CHANNEL_DOWNLOAD_PATIENCE_MILLISECONDS = 15 * 60_000
const RUNTIME_PACK_CHANNEL_RETRY_FLOOR_MILLISECONDS = 1_000
const RUNTIME_PACK_CHANNEL_RETRY_CEILING_MILLISECONDS = 30_000
const MAXIMUM_REDIRECTS = 3

const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const StableSemverSchema = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
)
const RecordedHttpsUrlSchema = Schema.String.check(
  Schema.isMaxLength(4_096),
  Schema.makeFilter((value) => {
    const parsed = URL.parse(value)
    return parsed !== null &&
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
      ? undefined
      : "Recorded runtime-pack release URLs must be credential-free HTTPS URLs."
  }),
)

export const RuntimePackResolvedReleaseSchema = Schema.Struct({
  version: StableSemverSchema,
  assetUrl: RecordedHttpsUrlSchema,
  assetBytes: Schema.NullOr(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
    ),
  ),
  assetSha256: Sha256Schema,
  digestDocumentUrl: RecordedHttpsUrlSchema,
  digestDocumentSha256: Sha256Schema,
})
export type RuntimePackResolvedRelease = Schema.Schema.Type<
  typeof RuntimePackResolvedReleaseSchema
>
type RuntimePackResolvedVersion = {
  readonly version: string
  readonly versionDocument: Schema.Json | null
}

export class RuntimePackVendorChannelError extends Data.TaggedError(
  "RuntimePackVendorChannelError",
)<{
  readonly code:
    | "unavailable"
    | "interrupted"
    | "redirect_refused"
    | "document_too_large"
    | "invalid_version_document"
    | "no_stable_release"
    | "below_floor"
    | "at_or_above_ceiling"
    | "invalid_digest_document"
    | "incompatible"
    | "asset_too_large"
    | "media_type_refused"
    | "size_mismatch"
  readonly message: string
  readonly cause?: unknown
}> {}

function channelError(
  code: RuntimePackVendorChannelError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackVendorChannelError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

type RuntimePackChannelFetchRequest = {
  readonly url: string
  readonly maximumBytes: number
  readonly timeoutMilliseconds: number
}

type RuntimePackChannelFetchResponse = {
  readonly status: number
  readonly contentType: string | null
  readonly location: string | null
  readonly bytes: Uint8Array
}

type RuntimePackChannelFetch<E> = (
  request: RuntimePackChannelFetchRequest,
) => Effect.Effect<RuntimePackChannelFetchResponse, E>

export type RuntimePackChannelStreamRequest = {
  readonly url: string
  readonly idleTimeoutMilliseconds: number
  readonly rangeStart?: number
}

export type RuntimePackChannelStreamResponse<E> = {
  readonly status: number
  readonly contentType: string | null
  readonly location: string | null
  readonly contentLength: number | null
  readonly contentRange: string | null
  readonly read: Effect.Effect<Uint8Array | null, E>
}

export type RuntimePackChannelFetchStream<E> = (
  request: RuntimePackChannelStreamRequest,
) => Effect.Effect<RuntimePackChannelStreamResponse<E>, E, Scope.Scope>

export type RuntimePackChannelDownloadInterruption = {
  readonly failures: number
  readonly since: string
  readonly retryAt: string
  readonly detail: string
}

type RuntimePackChannelDownloadProgress = {
  readonly receivedBytes: number
  readonly totalBytes: number | null
  readonly interruption?: RuntimePackChannelDownloadInterruption
}

export function runtimePackChannelAllowedOrigins(
  source: RuntimePackVendorReleaseChannelSource,
): ReadonlyArray<string> {
  return [
    ...new Set([
      new URL(source.version.url).origin,
      ...(source.asset.redirectOrigins ?? []),
    ]),
  ]
}

export function runtimePackRecordedReleaseMatchesRecipe(
  source: RuntimePackVendorReleaseChannelSource,
  release: RuntimePackResolvedRelease,
) {
  return (
    release.assetUrl ===
      runtimePackChannelUrl(source.asset.urlTemplate, release.version) &&
    release.digestDocumentUrl ===
      runtimePackChannelUrl(source.digest.urlTemplate, release.version)
  )
}

function followRedirects<
  A extends { readonly status: number; readonly location: string | null },
  E,
  R,
>(input: {
  readonly url: string
  readonly redirectOrigins: ReadonlyArray<string> | undefined
  readonly request: (url: string) => Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    const originalUrl = new URL(input.url)
    let currentUrl = originalUrl
    for (let redirects = 0; ; redirects += 1) {
      if (
        !runtimePackSourceRedirectAllowed({
          originalUrl,
          url: currentUrl,
          redirectOrigins: input.redirectOrigins,
        })
      )
        return yield* Effect.fail(
          channelError(
            "redirect_refused",
            `Runtime-pack channel request ${currentUrl.origin} escaped its declared HTTPS origins.`,
          ),
        )
      const response = yield* input.request(currentUrl.href)
      if (response.status < 300 || response.status >= 400) return response
      const location = response.location
      if (location === null || redirects >= MAXIMUM_REDIRECTS)
        return yield* Effect.fail(
          channelError(
            "redirect_refused",
            "Runtime-pack channel redirect chain is incomplete or excessive.",
          ),
        )
      const next = URL.parse(location, currentUrl)
      if (next === null)
        return yield* Effect.fail(
          channelError(
            "redirect_refused",
            "Runtime-pack channel redirect location is malformed.",
          ),
        )
      currentUrl = next
    }
  })
}

function fetchChannelDocument<E>(input: {
  readonly fetch: RuntimePackChannelFetch<E>
  readonly url: string
  readonly maximumBytes: number
  readonly redirectOrigins: ReadonlyArray<string> | undefined
}) {
  return Effect.gen(function* () {
    const response = yield* followRedirects({
      url: input.url,
      redirectOrigins: input.redirectOrigins,
      request: (url) =>
        input.fetch({
          url,
          maximumBytes: input.maximumBytes,
          timeoutMilliseconds:
            RUNTIME_PACK_CHANNEL_DOCUMENT_TIMEOUT_MILLISECONDS,
        }),
    })
    if (response.status !== 200)
      return yield* Effect.fail(
        channelError(
          "unavailable",
          `Runtime-pack channel document ${input.url} returned HTTP ${response.status}.`,
        ),
      )
    if (response.bytes.byteLength > input.maximumBytes)
      return yield* Effect.fail(
        channelError(
          "document_too_large",
          `Runtime-pack channel document ${input.url} exceeds its declared bound.`,
        ),
      )
    return response.bytes
  })
}

const decodeUtf8 = (
  bytes: Uint8Array,
  code: RuntimePackVendorChannelError["code"],
) =>
  Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) =>
      channelError(code, "Runtime-pack channel document is not UTF-8.", cause),
  })

const decodeJsonDocument = (
  bytes: Uint8Array,
  code: RuntimePackVendorChannelError["code"],
) =>
  decodeUtf8(bytes, code).pipe(
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
        Effect.mapError((cause) =>
          channelError(
            code,
            "Runtime-pack channel document is not valid JSON.",
            cause,
          ),
        ),
      ),
    ),
  )

const isJsonArray = Schema.is(Schema.Array(Schema.Json))
const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isString = Schema.is(Schema.String)
const isStringArray = Schema.is(Schema.Array(Schema.String))
const isPositiveSafeInteger = Schema.is(
  Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
)

type JsonPointerResult =
  | { readonly found: true; readonly value: Schema.Json }
  | { readonly found: false }

function jsonPointerValue(
  document: Schema.Json,
  pointer: string,
): JsonPointerResult {
  if (pointer === "") return { found: true, value: document }
  let current: Schema.Json = document
  for (const token of pointer
    .slice(1)
    .split("/")
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))) {
    const next: Schema.Json | undefined = isJsonArray(current)
      ? /^(0|[1-9]\d*)$/u.test(token)
        ? current[Number(token)]
        : undefined
      : isJsonObject(current) && Object.hasOwn(current, token)
        ? current[token]
        : undefined
    if (next === undefined) return { found: false }
    current = next
  }
  return { found: true, value: current }
}

function versionCandidates(
  source: RuntimePackVendorReleaseChannelSource,
  bytes: Uint8Array,
) {
  return Effect.gen(function* () {
    if (source.version.format === "text") {
      const text = yield* decodeUtf8(bytes, "invalid_version_document")
      return {
        candidates: text
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
        versionDocument: null,
      }
    }
    const document = yield* decodeJsonDocument(
      bytes,
      "invalid_version_document",
    )
    const selected = jsonPointerValue(document, source.version.pointer ?? "")
    if (selected.found && isString(selected.value))
      return { candidates: [selected.value.trim()], versionDocument: document }
    if (selected.found && isStringArray(selected.value))
      return {
        candidates: selected.value.map((value) => value.trim()),
        versionDocument: document,
      }
    return yield* Effect.fail(
      channelError(
        "invalid_version_document",
        `Runtime-pack channel ${source.channelId} version document has no version string at its declared pointer.`,
      ),
    )
  })
}

function formatSemver(version: RuntimePackSemver) {
  return version.join(".")
}

export function resolveVendorReleaseVersion<E>(input: {
  readonly source: RuntimePackVendorReleaseChannelSource
  readonly floor: string
  readonly fetch: RuntimePackChannelFetch<E>
}) {
  return Effect.gen(function* () {
    const floor = parseRuntimePackSemver(input.floor)
    if (floor === null)
      return yield* Effect.fail(
        channelError(
          "below_floor",
          `Runtime-pack channel ${input.source.channelId} floor ${input.floor} is not a stable version.`,
        ),
      )
    const ceiling =
      input.source.versionCeiling === undefined
        ? null
        : parseRuntimePackSemver(input.source.versionCeiling)
    const bytes = yield* fetchChannelDocument({
      fetch: input.fetch,
      url: input.source.version.url,
      maximumBytes: input.source.version.maximumBytes,
      redirectOrigins: runtimePackChannelAllowedOrigins(input.source),
    })
    const prefix = input.source.version.stripPrefix
    const { candidates, versionDocument } = yield* versionCandidates(
      input.source,
      bytes,
    )
    const stable = candidates
      .flatMap((candidate) =>
        prefix === undefined
          ? [candidate]
          : candidate.startsWith(prefix)
            ? [candidate.slice(prefix.length)]
            : [],
      )
      .flatMap((candidate) => {
        const parsed = parseRuntimePackSemver(candidate)
        return parsed === null ? [] : [parsed]
      })
    if (stable.length === 0)
      return yield* Effect.fail(
        channelError(
          "no_stable_release",
          `Runtime-pack channel ${input.source.channelId} publishes no stable release.`,
        ),
      )
    const aboveFloor = stable.filter(
      (candidate) => compareRuntimePackSemver(candidate, floor) >= 0,
    )
    if (aboveFloor.length === 0)
      return yield* Effect.fail(
        channelError(
          "below_floor",
          `Runtime-pack channel ${input.source.channelId} release is below the admitted floor ${input.floor}.`,
        ),
      )
    const admitted = aboveFloor.filter(
      (candidate) =>
        ceiling === null || compareRuntimePackSemver(candidate, ceiling) < 0,
    )
    const [selected] = admitted.sort((left, right) =>
      compareRuntimePackSemver(right, left),
    )
    if (selected === undefined)
      return yield* Effect.fail(
        channelError(
          "at_or_above_ceiling",
          `Runtime-pack channel ${input.source.channelId} release is at or above the declared ceiling ${input.source.versionCeiling}.`,
        ),
      )
    return {
      version: formatSemver(selected),
      versionDocument,
    } satisfies RuntimePackResolvedVersion
  })
}

function digestFromJson(
  source: RuntimePackVendorReleaseChannelSource,
  digest: Extract<
    RuntimePackVendorReleaseChannelSource["digest"],
    { readonly kind: "json-document" }
  >,
  document: Schema.Json,
) {
  return Effect.gen(function* () {
    const selected = jsonPointerValue(document, digest.pointer)
    const value =
      selected.found && isString(selected.value) ? selected.value.trim() : null
    const hex =
      value === null
        ? null
        : digest.encoding === "hex"
          ? /^[A-Fa-f0-9]{64}$/u.test(value)
            ? value.toLowerCase()
            : null
          : /^sha256:[A-Fa-f0-9]{64}$/u.test(value)
            ? value.slice("sha256:".length).toLowerCase()
            : null
    if (hex === null)
      return yield* Effect.fail(
        channelError(
          "invalid_digest_document",
          `Runtime-pack channel ${source.channelId} digest document has no SHA-256 digest at its declared pointer.`,
        ),
      )
    if (digest.sizePointer === undefined)
      return { assetSha256: `sha256:${hex}` as const, assetBytes: null }
    const size = jsonPointerValue(document, digest.sizePointer)
    if (!size.found || !isPositiveSafeInteger(size.value))
      return yield* Effect.fail(
        channelError(
          "invalid_digest_document",
          `Runtime-pack channel ${source.channelId} digest document has no positive asset size at its declared pointer.`,
        ),
      )
    return {
      assetSha256: `sha256:${hex}` as const,
      assetBytes: size.value,
    }
  })
}

function digestFromSums(
  source: RuntimePackVendorReleaseChannelSource,
  assetName: string,
  text: string,
) {
  const matches = text
    .split(/\r?\n/u)
    .map((line) => /^([A-Fa-f0-9]{64}) [ *]?(.+)$/u.exec(line.trim()))
    .filter((match) => match !== null && match[2] === assetName)
  const [match] = matches
  return matches.length === 1 && match?.[1] !== undefined
    ? Effect.succeed({
        assetSha256: `sha256:${match[1].toLowerCase()}` as const,
        assetBytes: null,
      })
    : Effect.fail(
        channelError(
          "invalid_digest_document",
          `Runtime-pack channel ${source.channelId} checksum document does not list ${assetName} exactly once.`,
        ),
      )
}

type RecordedDigest = {
  readonly digest: {
    readonly assetSha256: `sha256:${string}`
    readonly assetBytes: number | null
  }
  readonly digestDocument: Schema.Json | null
}

function recordedDigest(
  source: RuntimePackVendorReleaseChannelSource,
  bytes: Uint8Array,
): Effect.Effect<RecordedDigest, RuntimePackVendorChannelError> {
  const specification = source.digest
  return specification.kind === "json-document"
    ? decodeJsonDocument(bytes, "invalid_digest_document").pipe(
        Effect.flatMap((digestDocument) =>
          digestFromJson(source, specification, digestDocument).pipe(
            Effect.map((digest) => ({
              digest,
              digestDocument,
            })),
          ),
        ),
      )
    : decodeUtf8(bytes, "invalid_digest_document").pipe(
        Effect.flatMap((text) =>
          digestFromSums(source, specification.assetName, text),
        ),
        Effect.map((digest) => ({
          digest,
          digestDocument: null,
        })),
      )
}

function assertCompatibility(
  source: RuntimePackVendorReleaseChannelSource,
  document: Schema.Json | null,
) {
  const compatibility = source.compatibility
  if (compatibility === undefined) return Effect.void
  const selected =
    document === null
      ? { found: false as const }
      : jsonPointerValue(document, compatibility.pointer)
  const compatible =
    selected.found &&
    (isJsonArray(selected.value)
      ? selected.value.includes(compatibility.mustContain)
      : selected.value === compatibility.mustContain)
  return compatible
    ? Effect.void
    : Effect.fail(
        channelError(
          "incompatible",
          `Runtime-pack channel ${source.channelId} release does not declare compatibility with ${compatibility.mustContain}.`,
        ),
      )
}

export function resolveVendorReleaseDigest<E>(input: {
  readonly source: RuntimePackVendorReleaseChannelSource
  readonly resolved: RuntimePackResolvedVersion
  readonly fetch: RuntimePackChannelFetch<E>
}) {
  return Effect.gen(function* () {
    const { source } = input
    const digestDocumentUrl = runtimePackChannelUrl(
      source.digest.urlTemplate,
      input.resolved.version,
    )
    const bytes = yield* fetchChannelDocument({
      fetch: input.fetch,
      url: digestDocumentUrl,
      maximumBytes: source.digest.maximumBytes,
      redirectOrigins: runtimePackChannelAllowedOrigins(source),
    })
    const hashing = yield* StreamingHash
    const digestDocumentSha256 = yield* Effect.scoped(
      Effect.gen(function* () {
        const hasher = yield* hashing.makeSha256
        yield* hasher.update(bytes)
        return `sha256:${Hex.encode(yield* hasher.finalize)}` as const
      }),
    ).pipe(
      Effect.mapError((cause) =>
        channelError(
          "invalid_digest_document",
          "Runtime-pack channel digest document could not be hashed.",
          cause,
        ),
      ),
    )
    const { digest, digestDocument } = yield* recordedDigest(source, bytes)
    yield* assertCompatibility(
      source,
      digestDocument ?? input.resolved.versionDocument,
    )
    if (
      digest.assetBytes !== null &&
      digest.assetBytes > source.asset.maximumBytes
    )
      return yield* Effect.fail(
        channelError(
          "asset_too_large",
          `Runtime-pack channel ${source.channelId} asset exceeds its declared download bound.`,
        ),
      )
    return yield* Schema.decodeUnknownEffect(RuntimePackResolvedReleaseSchema)({
      version: input.resolved.version,
      assetUrl: runtimePackChannelUrl(
        source.asset.urlTemplate,
        input.resolved.version,
      ),
      assetBytes: digest.assetBytes,
      assetSha256: digest.assetSha256,
      digestDocumentUrl,
      digestDocumentSha256,
    }).pipe(
      Effect.mapError((cause) =>
        channelError(
          "invalid_digest_document",
          "Runtime-pack channel release could not be recorded.",
          cause,
        ),
      ),
    )
  })
}

export function resolveVendorRelease<E>(input: {
  readonly source: RuntimePackVendorReleaseChannelSource
  readonly floor: string
  readonly fetch: RuntimePackChannelFetch<E>
}) {
  return resolveVendorReleaseVersion(input).pipe(
    Effect.flatMap((resolved) =>
      resolveVendorReleaseDigest({
        source: input.source,
        resolved,
        fetch: input.fetch,
      }),
    ),
  )
}

type ManagedDownloadState = {
  hasher: Sha256Hasher
  receivedBytes: number
  totalBytes: number | null
  contentType: string | null
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

function downloadedSoFar(download: {
  readonly receivedBytes: number
  readonly totalBytes: number | null
}) {
  return download.totalBytes === null
    ? `The download reached ${megabytes(download.receivedBytes)}`
    : `The download reached ${megabytes(download.receivedBytes)} of ${megabytes(download.totalBytes)}`
}

function interruptedStatus(status: number) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

function contentRangeStart(contentRange: string | null) {
  const match = /^bytes (\d+)-\d+\/(?:\d+|\*)$/u.exec(
    contentRange?.trim() ?? "",
  )
  return match?.[1] === undefined ? null : Number(match[1])
}

function openManagedDownload<E>(input: {
  readonly fetchStream: RuntimePackChannelFetchStream<E>
  readonly url: string
  readonly redirectOrigins: ReadonlyArray<string> | undefined
  readonly idleTimeoutMilliseconds: number
  readonly resumeFrom: number
}) {
  return followRedirects({
    url: input.url,
    redirectOrigins: input.redirectOrigins,
    request: (url) =>
      input
        .fetchStream({
          url,
          idleTimeoutMilliseconds: input.idleTimeoutMilliseconds,
          ...(input.resumeFrom > 0 ? { rangeStart: input.resumeFrom } : {}),
        })
        .pipe(
          Effect.timeoutOrElse({
            duration: input.idleTimeoutMilliseconds,
            orElse: () =>
              Effect.fail(
                channelError(
                  "interrupted",
                  `Runtime-pack channel download ${url} stalled past its idle timeout.`,
                ),
              ),
          }),
        ),
  })
}

export function managedFetchToFile<E>(input: {
  readonly fetchStream: RuntimePackChannelFetchStream<E>
  readonly url: string
  readonly redirectOrigins: ReadonlyArray<string> | undefined
  readonly acceptedContentTypes: ReadonlyArray<string>
  readonly destination: string
  readonly maximumBytes: number
  readonly expectedBytes: number | null
  readonly idleTimeoutMilliseconds: number
  readonly patienceMilliseconds?: number
  readonly onProgress?: (
    progress: RuntimePackChannelDownloadProgress,
  ) => Effect.Effect<void>
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const hashing = yield* StreamingHash
      const patience =
        input.patienceMilliseconds ??
        RUNTIME_PACK_CHANNEL_DOWNLOAD_PATIENCE_MILLISECONDS
      const file = yield* fileSystem.open(input.destination, {
        flag: "wx",
        mode: 0o600,
      })
      const outerScope = yield* Scope.Scope
      const newHasher = Scope.provide(outerScope)(hashing.makeSha256)
      const collect = makeTransferCollector()
      const download: ManagedDownloadState = {
        hasher: yield* newHasher,
        receivedBytes: 0,
        totalBytes: input.expectedBytes,
        contentType: null,
      }
      const report = (interruption?: RuntimePackChannelDownloadInterruption) =>
        input.onProgress
          ? input.onProgress({
              receivedBytes: download.receivedBytes,
              totalBytes: download.totalBytes,
              ...(interruption === undefined ? {} : { interruption }),
            })
          : Effect.void
      const startOver = Effect.gen(function* () {
        yield* file.truncate(0)
        yield* file.seek(BigInt(0), "start")
        download.hasher = yield* newHasher
        download.receivedBytes = 0
      })
      const attempt = Effect.scoped(
        Effect.gen(function* () {
          const resumeFrom = download.receivedBytes
          const response = yield* openManagedDownload({
            fetchStream: input.fetchStream,
            url: input.url,
            redirectOrigins: input.redirectOrigins,
            idleTimeoutMilliseconds: input.idleTimeoutMilliseconds,
            resumeFrom,
          })
          if (interruptedStatus(response.status))
            return yield* Effect.fail(
              channelError(
                "interrupted",
                `Runtime-pack channel asset ${input.url} returned HTTP ${response.status}.`,
              ),
            )
          const resumed =
            resumeFrom > 0 &&
            response.status === 206 &&
            contentRangeStart(response.contentRange) === resumeFrom
          if (response.status !== 200 && !resumed)
            return yield* Effect.fail(
              channelError(
                "unavailable",
                `Runtime-pack channel asset ${input.url} returned HTTP ${response.status}.`,
              ),
            )
          if (!resumed && resumeFrom > 0) yield* startOver
          const contentType =
            response.contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? null
          if (
            contentType === null ||
            !input.acceptedContentTypes.includes(contentType)
          )
            return yield* Effect.fail(
              channelError(
                "media_type_refused",
                `Runtime-pack channel asset media type ${contentType ?? "missing"} is not admitted.`,
              ),
            )
          download.contentType = contentType
          const announcedBytes =
            response.contentLength === null
              ? null
              : download.receivedBytes + response.contentLength
          download.totalBytes = input.expectedBytes ?? announcedBytes
          if (
            (announcedBytes !== null && announcedBytes > input.maximumBytes) ||
            (input.expectedBytes !== null &&
              announcedBytes !== null &&
              announcedBytes !== input.expectedBytes)
          )
            return yield* Effect.fail(
              channelError(
                announcedBytes !== null && announcedBytes > input.maximumBytes
                  ? "asset_too_large"
                  : "size_mismatch",
                `Runtime-pack channel asset ${input.url} declares an unexpected length.`,
              ),
            )
          yield* report()
          for (;;) {
            const chunk = yield* response.read.pipe(
              Effect.timeoutOrElse({
                duration: input.idleTimeoutMilliseconds,
                orElse: () =>
                  Effect.fail(
                    channelError(
                      "interrupted",
                      `Runtime-pack channel download ${input.url} stalled past its idle timeout.`,
                    ),
                  ),
              }),
            )
            if (chunk === null) break
            if (download.receivedBytes + chunk.byteLength > input.maximumBytes)
              return yield* Effect.fail(
                channelError(
                  "asset_too_large",
                  `Runtime-pack channel asset ${input.url} exceeds its declared download bound.`,
                ),
              )
            yield* file.writeAll(chunk)
            yield* download.hasher.update(chunk)
            download.receivedBytes += chunk.byteLength
            yield* collect(chunk.byteLength)
            yield* report()
          }
          if (
            download.totalBytes !== null &&
            download.receivedBytes < download.totalBytes
          )
            return yield* Effect.fail(
              channelError(
                "interrupted",
                `Runtime-pack channel download ${input.url} ended at byte ${download.receivedBytes} of ${download.totalBytes}.`,
              ),
            )
          if (
            input.expectedBytes !== null &&
            download.receivedBytes !== input.expectedBytes
          )
            return yield* Effect.fail(
              channelError(
                "size_mismatch",
                `Runtime-pack channel asset ${input.url} byte count differs from its recorded release.`,
              ),
            )
          return download.receivedBytes
        }),
      )
      let failures = 0
      let progressAt = yield* Clock.currentTimeMillis
      for (;;) {
        const before = download.receivedBytes
        const outcome = yield* Effect.result(attempt)
        if (Result.isSuccess(outcome)) break
        const failure = outcome.failure
        if (
          !(failure instanceof RuntimePackVendorChannelError) ||
          failure.code !== "interrupted"
        )
          return yield* Effect.fail(failure)
        const now = yield* Clock.currentTimeMillis
        if (download.receivedBytes > before) {
          failures = 0
          progressAt = now
        }
        failures += 1
        if (now - progressAt >= patience)
          return yield* Effect.fail(
            channelError(
              "unavailable",
              `${downloadedSoFar(download)} and nothing more arrived for ${Math.round(patience / 60_000)} minutes, so it stopped.`,
              failure,
            ),
          )
        const delay = Math.min(
          RUNTIME_PACK_CHANNEL_RETRY_CEILING_MILLISECONDS,
          RUNTIME_PACK_CHANNEL_RETRY_FLOOR_MILLISECONDS * 2 ** (failures - 1),
          Math.max(0, progressAt + patience - now),
        )
        yield* report({
          failures,
          since: new Date(progressAt).toISOString(),
          retryAt: new Date(now + delay).toISOString(),
          detail: failure.message,
        })
        yield* Effect.logWarning(
          `The download of ${input.url} was interrupted at byte ${download.receivedBytes}; trying again in ${Math.round(delay / 1000)} s (${failure.message}).`,
        )
        yield* Effect.sleep(delay)
      }
      yield* file.sync
      return {
        bytes: download.receivedBytes,
        sha256:
          `sha256:${Hex.encode(yield* download.hasher.finalize)}` as const,
        contentType: download.contentType,
      }
    }),
  )
}

export function defaultManagedFetchStream(
  request: RuntimePackChannelStreamRequest,
): Effect.Effect<
  RuntimePackChannelStreamResponse<RuntimePackVendorChannelError>,
  RuntimePackVendorChannelError,
  Scope.Scope
> {
  return Effect.gen(function* () {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (value) => Effect.sync(() => value.abort()),
    )
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(request.url, {
          redirect: "manual",
          credentials: "omit",
          signal: controller.signal,
          ...(request.rangeStart === undefined
            ? {}
            : { headers: { range: `bytes=${request.rangeStart}-` } }),
        }),
      catch: (cause) =>
        channelError(
          "interrupted",
          `Runtime-pack channel source ${request.url} is unavailable.`,
          cause,
        ),
    })
    const contentLength = response.headers.get("content-length")
    const reader = response.body?.getReader() ?? null
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      location: response.headers.get("location"),
      contentLength:
        contentLength !== null && /^\d+$/u.test(contentLength)
          ? Number(contentLength)
          : null,
      contentRange: response.headers.get("content-range"),
      read:
        reader === null
          ? Effect.succeed(null)
          : Effect.tryPromise({
              try: () => reader.read(),
              catch: (cause) =>
                channelError(
                  "interrupted",
                  `Runtime-pack channel source ${request.url} failed while streaming.`,
                  cause,
                ),
            }).pipe(
              Effect.map((result) => (result.done ? null : result.value)),
            ),
    }
  })
}
