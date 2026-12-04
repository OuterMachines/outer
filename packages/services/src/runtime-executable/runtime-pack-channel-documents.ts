import { Data, Effect, Schema } from "effect"
import {
  compareRuntimePackSemver,
  parseRuntimePackSemver,
  type RuntimePackSemver,
  type RuntimePackVendorReleaseChannelSource,
} from "#services/runtime-executable/runtime-pack-provision"

export class RuntimePackChannelDocumentError extends Data.TaggedError(
  "RuntimePackChannelDocumentError",
)<{
  readonly code:
    | "invalid_version_document"
    | "no_stable_release"
    | "below_floor"
    | "at_or_above_ceiling"
    | "invalid_digest_document"
    | "incompatible"
  readonly message: string
  readonly cause?: unknown
}> {}

function documentError(
  code: RuntimePackChannelDocumentError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackChannelDocumentError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export type RuntimePackChannelJsonPointerResult =
  | { readonly found: true; readonly value: Schema.Json }
  | { readonly found: false }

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

export function runtimePackChannelJsonPointer(
  document: Schema.Json,
  pointer: string,
): RuntimePackChannelJsonPointerResult {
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

function decodeUtf8(
  bytes: Uint8Array,
  code: RuntimePackChannelDocumentError["code"],
) {
  return Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: (cause) =>
      documentError(code, "Runtime-pack channel document is not UTF-8.", cause),
  })
}

function decodeJsonDocument(
  bytes: Uint8Array,
  code: RuntimePackChannelDocumentError["code"],
) {
  return decodeUtf8(bytes, code).pipe(
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(text).pipe(
        Effect.mapError((cause) =>
          documentError(
            code,
            "Runtime-pack channel document is not valid JSON.",
            cause,
          ),
        ),
      ),
    ),
  )
}

export type RuntimePackChannelVersionDocument = {
  readonly candidates: ReadonlyArray<string>
  readonly versionDocument: Schema.Json | null
}

export function runtimePackChannelVersionCandidates(
  source: RuntimePackVendorReleaseChannelSource,
  bytes: Uint8Array,
): Effect.Effect<
  RuntimePackChannelVersionDocument,
  RuntimePackChannelDocumentError
> {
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
    const selected = runtimePackChannelJsonPointer(
      document,
      source.version.pointer ?? "",
    )
    if (selected.found && isString(selected.value))
      return { candidates: [selected.value.trim()], versionDocument: document }
    if (selected.found && isStringArray(selected.value))
      return {
        candidates: selected.value.map((value) => value.trim()),
        versionDocument: document,
      }
    return yield* Effect.fail(
      documentError(
        "invalid_version_document",
        `Runtime-pack channel ${source.channelId} version document has no version string at its declared pointer.`,
      ),
    )
  })
}

function formatSemver(version: RuntimePackSemver) {
  return version.join(".")
}

export function selectRuntimePackChannelVersion(input: {
  readonly source: RuntimePackVendorReleaseChannelSource
  readonly floor: string
  readonly candidates: ReadonlyArray<string>
}): Effect.Effect<string, RuntimePackChannelDocumentError> {
  return Effect.gen(function* () {
    const floor = parseRuntimePackSemver(input.floor)
    if (floor === null)
      return yield* Effect.fail(
        documentError(
          "below_floor",
          `Runtime-pack channel ${input.source.channelId} floor ${input.floor} is not a stable version.`,
        ),
      )
    const ceiling =
      input.source.versionCeiling === undefined
        ? null
        : parseRuntimePackSemver(input.source.versionCeiling)
    const prefix = input.source.version.stripPrefix
    const stable = input.candidates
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
        documentError(
          "no_stable_release",
          `Runtime-pack channel ${input.source.channelId} publishes no stable release.`,
        ),
      )
    const aboveFloor = stable.filter(
      (candidate) => compareRuntimePackSemver(candidate, floor) >= 0,
    )
    if (aboveFloor.length === 0)
      return yield* Effect.fail(
        documentError(
          "below_floor",
          `Runtime-pack channel ${input.source.channelId} release is below the admitted floor ${input.floor}.`,
        ),
      )
    const [selected] = aboveFloor
      .filter(
        (candidate) =>
          ceiling === null || compareRuntimePackSemver(candidate, ceiling) < 0,
      )
      .sort((left, right) => compareRuntimePackSemver(right, left))
    if (selected === undefined)
      return yield* Effect.fail(
        documentError(
          "at_or_above_ceiling",
          `Runtime-pack channel ${input.source.channelId} release is at or above the declared ceiling ${input.source.versionCeiling}.`,
        ),
      )
    return formatSemver(selected)
  })
}

export type RuntimePackChannelDigest = {
  readonly assetSha256: `sha256:${string}`
  readonly assetBytes: number | null
  readonly digestDocument: Schema.Json | null
}

function digestFromJson(
  source: RuntimePackVendorReleaseChannelSource,
  digest: Extract<
    RuntimePackVendorReleaseChannelSource["digest"],
    { readonly kind: "json-document" }
  >,
  document: Schema.Json,
): Effect.Effect<RuntimePackChannelDigest, RuntimePackChannelDocumentError> {
  const selected = runtimePackChannelJsonPointer(document, digest.pointer)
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
    return Effect.fail(
      documentError(
        "invalid_digest_document",
        `Runtime-pack channel ${source.channelId} digest document has no SHA-256 digest at its declared pointer.`,
      ),
    )
  if (digest.sizePointer === undefined)
    return Effect.succeed({
      assetSha256: `sha256:${hex}`,
      assetBytes: null,
      digestDocument: document,
    })
  const size = runtimePackChannelJsonPointer(document, digest.sizePointer)
  return size.found && isPositiveSafeInteger(size.value)
    ? Effect.succeed({
        assetSha256: `sha256:${hex}`,
        assetBytes: size.value,
        digestDocument: document,
      })
    : Effect.fail(
        documentError(
          "invalid_digest_document",
          `Runtime-pack channel ${source.channelId} digest document has no positive asset size at its declared pointer.`,
        ),
      )
}

function digestFromSums(
  source: RuntimePackVendorReleaseChannelSource,
  assetName: string,
  text: string,
): Effect.Effect<RuntimePackChannelDigest, RuntimePackChannelDocumentError> {
  const matches = text
    .split(/\r?\n/u)
    .map((line) => /^([A-Fa-f0-9]{64}) [ *]?(.+)$/u.exec(line.trim()))
    .filter((match) => match !== null && match[2] === assetName)
  const [match] = matches
  return matches.length === 1 && match?.[1] !== undefined
    ? Effect.succeed({
        assetSha256: `sha256:${match[1].toLowerCase()}`,
        assetBytes: null,
        digestDocument: null,
      })
    : Effect.fail(
        documentError(
          "invalid_digest_document",
          `Runtime-pack channel ${source.channelId} checksum document does not list ${assetName} exactly once.`,
        ),
      )
}

export function runtimePackChannelDigest(
  source: RuntimePackVendorReleaseChannelSource,
  bytes: Uint8Array,
): Effect.Effect<RuntimePackChannelDigest, RuntimePackChannelDocumentError> {
  const specification = source.digest
  return specification.kind === "json-document"
    ? decodeJsonDocument(bytes, "invalid_digest_document").pipe(
        Effect.flatMap((document) =>
          digestFromJson(source, specification, document),
        ),
      )
    : decodeUtf8(bytes, "invalid_digest_document").pipe(
        Effect.flatMap((text) =>
          digestFromSums(source, specification.assetName, text),
        ),
      )
}

export function assertRuntimePackChannelCompatibility(
  source: RuntimePackVendorReleaseChannelSource,
  document: Schema.Json | null,
): Effect.Effect<void, RuntimePackChannelDocumentError> {
  const compatibility = source.compatibility
  if (compatibility === undefined) return Effect.void
  const selected =
    document === null
      ? { found: false as const }
      : runtimePackChannelJsonPointer(document, compatibility.pointer)
  const compatible =
    selected.found &&
    (isJsonArray(selected.value)
      ? selected.value.includes(compatibility.mustContain)
      : selected.value === compatibility.mustContain)
  return compatible
    ? Effect.void
    : Effect.fail(
        documentError(
          "incompatible",
          `Runtime-pack channel ${source.channelId} release does not declare compatibility with ${compatibility.mustContain}.`,
        ),
      )
}
