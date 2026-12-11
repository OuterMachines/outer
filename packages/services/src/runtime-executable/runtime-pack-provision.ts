import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { RuntimePackChildEnvironmentDeclarationSchema } from "@outer/process-environment/runtime-pack-child"
import { createHash } from "node:crypto"
import { Data, Effect, Predicate, Schema } from "effect"
import type { PlaceTarget } from "@outer/gate/contracts/place"

export const RUNTIME_PACK_PROVISION_SCHEMA_VERSION =
  "outer.runtime-pack-provision.v1" as const
export const RUNTIME_PACK_POLICY_SCHEMA_VERSION =
  "outer.runtime-pack-policy.v1" as const
export const RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION =
  "outer.runtime-pack-resolution-set.v1" as const
export const RUNTIME_PACK_PRODUCT_SUPPLY_SCHEMA_VERSION =
  "outer.runtime-pack-product-supply.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const SemverSchema = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
)
export type RuntimePackSemver = readonly [number, number, number]

export type RuntimePackVersionInterval = {
  readonly floor: RuntimePackSemver
  readonly ceiling: RuntimePackSemver | null
}

const SemverPartsPattern = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)"
const CaretRangePattern = new RegExp(`^\\^${SemverPartsPattern}$`, "u")
const MinimumRangePattern = new RegExp(
  `^>=${SemverPartsPattern}(?: <${SemverPartsPattern})?$`,
  "u",
)

export function parseRuntimePackSemver(
  value: string,
): RuntimePackSemver | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function compareRuntimePackSemver(
  left: RuntimePackSemver,
  right: RuntimePackSemver,
) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function runtimePackVersionInterval(
  range: string,
): RuntimePackVersionInterval | null {
  const caret = CaretRangePattern.exec(range)
  if (caret) {
    const floor: RuntimePackSemver = [
      Number(caret[1]),
      Number(caret[2]),
      Number(caret[3]),
    ]
    const ceiling: RuntimePackSemver =
      floor[0] > 0
        ? [floor[0] + 1, 0, 0]
        : floor[1] > 0
          ? [0, floor[1] + 1, 0]
          : [0, 0, floor[2] + 1]
    return { floor, ceiling }
  }
  const minimum = MinimumRangePattern.exec(range)
  if (!minimum) return null
  const floor: RuntimePackSemver = [
    Number(minimum[1]),
    Number(minimum[2]),
    Number(minimum[3]),
  ]
  if (minimum[4] === undefined) return { floor, ceiling: null }
  const ceiling: RuntimePackSemver = [
    Number(minimum[4]),
    Number(minimum[5]),
    Number(minimum[6]),
  ]
  return compareRuntimePackSemver(ceiling, floor) > 0
    ? { floor, ceiling }
    : null
}

export function runtimePackVersionSatisfies(version: string, range: string) {
  const candidate = parseRuntimePackSemver(version)
  const interval = runtimePackVersionInterval(range)
  return (
    candidate !== null &&
    interval !== null &&
    compareRuntimePackSemver(candidate, interval.floor) >= 0 &&
    (interval.ceiling === null ||
      compareRuntimePackSemver(candidate, interval.ceiling) < 0)
  )
}

const SemverRangeSchema = Schema.String.check(
  Schema.isPattern(
    /^(?:\^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|>=(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?: <(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))?)$/u,
  ),
  Schema.makeFilter((value) =>
    runtimePackVersionInterval(value) === null
      ? "Runtime-pack version ranges must be ^x.y.z, >=x.y.z, or >=x.y.z <a.b.c with a ceiling above the floor."
      : undefined,
  ),
)
const ExactPackageVersionSchema = Schema.String.check(
  Schema.isPattern(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,127}$/u),
)
const PackIdTextSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u),
)
const EntrypointNameTextSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
)
const StableIdTextSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:[._:-][a-z0-9]+)*$/u),
)
const Sha256TextSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const OpaqueReferenceTextSchema = Schema.String.check(
  Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
)
const EnvironmentNameSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]*$/u),
)
const PackageNameSchema = Schema.String.check(
  Schema.isPattern(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u),
)
const RelativeLayoutPathSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const normalized = value.replace(/\\/gu, "/")
    if (
      normalized.startsWith("/") ||
      /^[A-Za-z]:\//u.test(normalized) ||
      normalized.includes("\0")
    ) {
      return "Runtime-pack layout paths must be relative."
    }
    const parts = normalized.split("/")
    return parts.some((part) => part === "" || part === "." || part === "..")
      ? "Runtime-pack layout paths must stay inside the realized root."
      : undefined
  }),
)
export function runtimePackPrivateHttpHost(hostname: string) {
  const host = hostname.toLowerCase()
  const [first, second, ...rest] =
    /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u
      .exec(host)
      ?.slice(1)
      .map(Number) ?? []
  return (
    host === "localhost" ||
    host === "[::1]" ||
    first === 127 ||
    (first === 100 &&
      second !== undefined &&
      second >= 64 &&
      second <= 127 &&
      rest.every((octet) => octet <= 255)) ||
    /^(?:[a-z0-9-]+\.)+ts\.net$/u.test(host)
  )
}

const ArchiveUrlSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    try {
      const parsed = new URL(value)
      return (parsed.protocol === "https:" ||
        (parsed.protocol === "http:" &&
          runtimePackPrivateHttpHost(parsed.hostname))) &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash
        ? undefined
        : "Runtime-pack archives must be credential-free HTTPS URLs without fragments, or plain HTTP on this computer or a Tailscale address."
    } catch {
      return "Runtime-pack sources must be valid absolute URLs."
    }
  }),
)

const HttpsUrlSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === "https:" &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash
        ? undefined
        : "Runtime-pack sources must be credential-free HTTPS URLs without fragments."
    } catch {
      return "Runtime-pack sources must be valid absolute URLs."
    }
  }),
)

const AbsoluteDirectoryPathSchema = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) =>
    value.startsWith("/") &&
    !value.includes("\0") &&
    !value.endsWith("/") &&
    value
      .slice(1)
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
      ? undefined
      : "Local runtime-pack directories must be canonical absolute paths.",
  ),
)

export const RuntimePackSourceRedirectOriginsSchema = Schema.Array(
  HttpsUrlSchema.check(
    Schema.makeFilter((value) =>
      new URL(value).origin === value
        ? undefined
        : "Runtime-pack redirect authorities must be canonical HTTPS origins.",
    ),
  ),
).check(
  Schema.isMaxLength(8),
  Schema.makeFilter((origins) =>
    new Set(origins).size === origins.length
      ? undefined
      : "Runtime-pack redirect authorities must be unique.",
  ),
)

export function runtimePackSourceRedirectAllowed(input: {
  readonly originalUrl: URL
  readonly url: URL
  readonly redirectOrigins?: ReadonlyArray<string>
}) {
  return (
    (input.url.protocol === "https:" ||
      (input.url.protocol === "http:" &&
        input.originalUrl.protocol === "http:" &&
        runtimePackPrivateHttpHost(input.url.hostname))) &&
    !input.url.username &&
    !input.url.password &&
    !input.url.hash &&
    (input.url.origin === input.originalUrl.origin ||
      (input.redirectOrigins?.includes(input.url.origin) ?? false))
  )
}

export const RuntimePackRequirementSchema = Schema.Struct({
  packId: PackIdTextSchema,
  versionRange: SemverRangeSchema,
  entrypoint: EntrypointNameTextSchema,
  usage: Schema.optional(Schema.Literal("attempt-api-client")),
  environment: Schema.optional(RuntimePackChildEnvironmentDeclarationSchema),
  inPlaces: Schema.optional(
    Schema.Literal(true).annotate({
      description:
        "The harness's own tool server runs this pack in each place its Task acts in, so every place gets it; a pack without it stays with the harness on its manager computer.",
    }),
  ),
})
export type RuntimePackRequirement = Schema.Schema.Type<
  typeof RuntimePackRequirementSchema
>

export const RuntimePackIdSchema = PackIdTextSchema.pipe(
  Schema.brand("RuntimePackId"),
)
export type RuntimePackId = Schema.Schema.Type<typeof RuntimePackIdSchema>

export const RuntimePackEntrypointNameSchema = EntrypointNameTextSchema.pipe(
  Schema.brand("RuntimePackEntrypointName"),
)
export type RuntimePackEntrypointName = Schema.Schema.Type<
  typeof RuntimePackEntrypointNameSchema
>

export const RuntimePackProvisionFingerprintSchema = Sha256TextSchema.pipe(
  Schema.brand("RuntimePackProvisionFingerprint"),
)
export type RuntimePackProvisionFingerprint = Schema.Schema.Type<
  typeof RuntimePackProvisionFingerprintSchema
>

export const RuntimePackResolutionSetFingerprintSchema = Sha256TextSchema.pipe(
  Schema.brand("RuntimePackResolutionSetFingerprint"),
)
export type RuntimePackResolutionSetFingerprint = Schema.Schema.Type<
  typeof RuntimePackResolutionSetFingerprintSchema
>

export const RuntimePackPrivateRealizationRefSchema =
  OpaqueReferenceTextSchema.pipe(
    Schema.brand("RuntimePackPrivateRealizationRef"),
  )
export type RuntimePackPrivateRealizationRef = Schema.Schema.Type<
  typeof RuntimePackPrivateRealizationRefSchema
>

export const RuntimePackProvisionTargetSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
})
export type RuntimePackProvisionTarget = Schema.Schema.Type<
  typeof RuntimePackProvisionTargetSchema
>

export function placeTargetsOfProvision(
  targets: ReadonlyArray<RuntimePackProvisionTarget>,
): ReadonlyArray<PlaceTarget> {
  const placeTargets = targets.flatMap((target): ReadonlyArray<PlaceTarget> => {
    if (target.platform === "darwin")
      return [target.architecture === "arm64" ? "darwin-arm64" : "darwin-x64"]
    if (target.platform !== "linux") return []
    const library = target.compatibilityTier === "musl" ? "musl" : "glibc"
    return [`linux-${target.architecture}-${library}`]
  })
  return [...new Set(placeTargets)]
}

export const RuntimePackProviderIdentitySchema = Schema.Struct({
  providerId: StableIdTextSchema,
})
export type RuntimePackProviderIdentity = Schema.Schema.Type<
  typeof RuntimePackProviderIdentitySchema
>

export const RuntimePackFileObjectSchema = Schema.Struct({
  path: RelativeLayoutPathSchema,
  url: ArchiveUrlSchema,
  encoding: Schema.Literals(["gzip", "identity"]),
  bytes: PositiveIntegerSchema,
  sha256: Sha256TextSchema,
}).check(
  Schema.makeFilter((object) =>
    decodeURIComponent(new URL(object.url).pathname).includes(
      object.sha256.slice("sha256:".length),
    )
      ? undefined
      : "Runtime-pack file object URLs must carry their own digest in the path.",
  ),
)
export type RuntimePackFileObject = Schema.Schema.Type<
  typeof RuntimePackFileObjectSchema
>

export const RuntimePackStaticManagedSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bundled-runtime-executable"),
    bytes: PositiveIntegerSchema,
    sha256: Sha256TextSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("https-archive"),
    url: ArchiveUrlSchema,
    redirectOrigins: Schema.optional(RuntimePackSourceRedirectOriginsSchema),
    mediaType: Schema.Literals([
      "application/gzip",
      "application/x-tar",
      "application/zip",
    ]),
    bytes: PositiveIntegerSchema,
    sha256: Sha256TextSchema,
    immutability: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("version"),
        value: SemverSchema,
      }),
      Schema.Struct({
        kind: Schema.Literal("content-address"),
        value: Sha256TextSchema,
      }),
    ]),
  }).check(
    Schema.makeFilter((source) => {
      const url = new URL(source.url)
      const pinned =
        source.immutability.kind === "version"
          ? source.immutability.value
          : source.immutability.value.slice("sha256:".length)
      return decodeURIComponent(url.pathname).includes(pinned)
        ? undefined
        : "Runtime-pack archive URLs must carry their declared immutable reference in the path."
    }),
  ),
  Schema.Struct({
    kind: Schema.Literal("https-objects"),
    redirectOrigins: Schema.optional(RuntimePackSourceRedirectOriginsSchema),
    objects: Schema.Array(RuntimePackFileObjectSchema).check(
      Schema.isMinLength(1),
    ),
  }).annotate({
    description:
      "The target's files, each fetched on its own from an address that carries the digest of what it serves, and only when this computer holds no verified file with that file's digest.",
  }),
  Schema.Struct({
    kind: Schema.Literal("local-directory"),
    path: AbsoluteDirectoryPathSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("npm-package"),
    packageName: PackageNameSchema,
    version: ExactPackageVersionSchema,
    integrity: NonEmptyStringSchema.check(
      Schema.isPattern(/^sha512-[A-Za-z0-9+/]+={0,2}$/u),
    ),
    tarballSha256: Sha256TextSchema,
    bytes: PositiveIntegerSchema,
  }),
])
export type RuntimePackStaticManagedSource = Schema.Schema.Type<
  typeof RuntimePackStaticManagedSourceSchema
>

export const RUNTIME_PACK_CHANNEL_DOCUMENT_MAXIMUM_BYTES = 4 * 1024 * 1024
export const RUNTIME_PACK_CHANNEL_VERSION_PLACEHOLDER = "{version}"

const ChannelDocumentBytesSchema = PositiveIntegerSchema.check(
  Schema.isLessThanOrEqualTo(RUNTIME_PACK_CHANNEL_DOCUMENT_MAXIMUM_BYTES),
)
const JsonPointerSchema = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((value) =>
    value === "" ||
    (value.startsWith("/") &&
      !/~[^01]|~$/u.test(value) &&
      !value.includes("\0"))
      ? undefined
      : "Runtime-pack channel pointers must be RFC 6901 JSON pointers.",
  ),
)
const ChannelUrlProbe = "outer-channel-version-probe"

function channelUrlTemplateFailure(value: string) {
  const placeholders = value.split(RUNTIME_PACK_CHANNEL_VERSION_PLACEHOLDER)
  if (placeholders.length !== 2)
    return "Runtime-pack channel URL templates must contain exactly one {version} placeholder."
  if (placeholders.some((part) => part.includes("{") || part.includes("}")))
    return "Runtime-pack channel URL templates allow only the {version} placeholder."
  try {
    const parsed = new URL(placeholders.join(ChannelUrlProbe))
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.hash ||
      value.includes("#")
    )
      return "Runtime-pack channel URL templates must be credential-free HTTPS URLs without fragments."
    const pathEnd = [value.indexOf("?"), value.length]
      .filter((index) => index >= 0)
      .reduce((left, right) => Math.min(left, right))
    const authorityEnd = value.indexOf("/", "https://".length)
    const placeholderIndex = value.indexOf(
      RUNTIME_PACK_CHANNEL_VERSION_PLACEHOLDER,
    )
    return authorityEnd >= 0 &&
      placeholderIndex > authorityEnd &&
      placeholderIndex < pathEnd &&
      parsed.pathname.includes(ChannelUrlProbe)
      ? undefined
      : "Runtime-pack channel URL templates may place {version} only in the path."
  } catch {
    return "Runtime-pack channel URL templates must be valid absolute URLs."
  }
}

const ChannelUrlTemplateSchema = NonEmptyStringSchema.check(
  Schema.isMaxLength(2_048),
  Schema.makeFilter(channelUrlTemplateFailure),
)

export function runtimePackChannelUrl(template: string, version: string) {
  return template.replace(RUNTIME_PACK_CHANNEL_VERSION_PLACEHOLDER, version)
}

function channelTemplateOrigin(template: string) {
  return new URL(runtimePackChannelUrl(template, ChannelUrlProbe)).origin
}

const MediaTypeSchema = Schema.String.check(
  Schema.isPattern(
    /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u,
  ),
)
const ArchiveMediaTypeSchema = Schema.Literals([
  "application/gzip",
  "application/x-tar",
  "application/zip",
])

export const RuntimePackChannelArchiveMemberSchema = Schema.Struct({
  archivePath: RelativeLayoutPathSchema,
  path: RelativeLayoutPathSchema,
  executable: Schema.Boolean,
})
export type RuntimePackChannelArchiveMember = Schema.Schema.Type<
  typeof RuntimePackChannelArchiveMemberSchema
>

export const RuntimePackVendorReleaseChannelSourceSchema = Schema.Struct({
  kind: Schema.Literal("vendor-release-channel"),
  channelId: StableIdTextSchema,
  version: Schema.Struct({
    url: HttpsUrlSchema.check(
      Schema.makeFilter((value) =>
        value.includes("{") || value.includes("}")
          ? "Runtime-pack channel version documents are fixed URLs without placeholders."
          : undefined,
      ),
    ),
    format: Schema.Literals(["text", "json"]),
    pointer: Schema.optional(JsonPointerSchema),
    stripPrefix: Schema.optional(
      NonEmptyStringSchema.check(Schema.isMaxLength(64)),
    ),
    maximumBytes: ChannelDocumentBytesSchema,
  }).check(
    Schema.makeFilter((version) =>
      version.format === "text" && version.pointer !== undefined
        ? "Runtime-pack text version documents cannot declare a JSON pointer."
        : undefined,
    ),
  ),
  digest: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("json-document"),
      urlTemplate: ChannelUrlTemplateSchema,
      pointer: JsonPointerSchema,
      sizePointer: Schema.optional(JsonPointerSchema),
      encoding: Schema.Literals(["hex", "sha256-prefixed"]),
      maximumBytes: ChannelDocumentBytesSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("sha256sums"),
      urlTemplate: ChannelUrlTemplateSchema,
      assetName: NonEmptyStringSchema.check(
        Schema.isMaxLength(255),
        Schema.makeFilter((value) =>
          /[\s/\\{}]/u.test(value) || value === "." || value === ".."
            ? "Runtime-pack checksum asset names must be plain file names."
            : undefined,
        ),
      ),
      maximumBytes: ChannelDocumentBytesSchema,
    }),
  ]),
  asset: Schema.Struct({
    urlTemplate: ChannelUrlTemplateSchema,
    redirectOrigins: Schema.optional(RuntimePackSourceRedirectOriginsSchema),
    acceptedContentTypes: Schema.Array(MediaTypeSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
      Schema.makeFilter((values) =>
        new Set(values).size === values.length
          ? undefined
          : "Runtime-pack channel content types must be unique.",
      ),
    ),
    maximumBytes: PositiveIntegerSchema,
  }),
  layout: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("single-file"),
      path: RelativeLayoutPathSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("archive"),
      mediaType: ArchiveMediaTypeSchema,
      members: Schema.Array(RuntimePackChannelArchiveMemberSchema).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(64),
      ),
    }),
  ]),
  maximumExpandedBytes: PositiveIntegerSchema,
  maximumStoredBytes: PositiveIntegerSchema,
  versionCeiling: Schema.optional(SemverSchema),
  compatibility: Schema.optional(
    Schema.Struct({
      pointer: JsonPointerSchema,
      mustContain: NonEmptyStringSchema.check(Schema.isMaxLength(256)),
    }),
  ),
}).check(
  Schema.makeFilter((source) => {
    const allowed = new Set([
      new URL(source.version.url).origin,
      ...(source.asset.redirectOrigins ?? []),
    ])
    return [source.asset.urlTemplate, source.digest.urlTemplate].every(
      (template) => allowed.has(channelTemplateOrigin(template)),
    )
      ? undefined
      : "Runtime-pack channel asset and digest origins must match the version origin or a declared redirect origin."
  }),
  Schema.makeFilter((source) =>
    source.compatibility === undefined ||
    source.digest.kind === "json-document" ||
    source.version.format === "json"
      ? undefined
      : "Runtime-pack channel compatibility needs a JSON digest document or a JSON version document to read.",
  ),
)
export type RuntimePackVendorReleaseChannelSource = Schema.Schema.Type<
  typeof RuntimePackVendorReleaseChannelSourceSchema
>

export const RuntimePackManagedSourceSchema = Schema.Union([
  ...RuntimePackStaticManagedSourceSchema.members,
  RuntimePackVendorReleaseChannelSourceSchema,
])
export type RuntimePackManagedSource = Schema.Schema.Type<
  typeof RuntimePackManagedSourceSchema
>

export const RuntimePackClosureFileSchema = Schema.Struct({
  path: RelativeLayoutPathSchema,
  sha256: Sha256TextSchema,
  bytes: NonNegativeIntegerSchema,
  executable: Schema.Boolean,
})

export const RuntimePackManagedEntrypointSchema = Schema.Struct({
  name: RuntimePackEntrypointNameSchema,
  path: RelativeLayoutPathSchema,
  kind: Schema.Literals(["executable", "module"]),
})

export const RuntimePackStaticManagedTargetSchema = Schema.Struct({
  target: RuntimePackProvisionTargetSchema,
  source: RuntimePackStaticManagedSourceSchema,
  files: Schema.Array(RuntimePackClosureFileSchema).check(
    Schema.isMinLength(1),
  ),
  entrypoints: Schema.Array(RuntimePackManagedEntrypointSchema).check(
    Schema.isMinLength(1),
  ),
  totalBytes: PositiveIntegerSchema,
})
export type RuntimePackStaticManagedTarget = Schema.Schema.Type<
  typeof RuntimePackStaticManagedTargetSchema
>

export const RuntimePackChannelManagedTargetSchema = Schema.Struct({
  target: RuntimePackProvisionTargetSchema,
  source: RuntimePackVendorReleaseChannelSourceSchema,
  entrypoints: Schema.Array(RuntimePackManagedEntrypointSchema).check(
    Schema.isMinLength(1),
  ),
})
export type RuntimePackChannelManagedTarget = Schema.Schema.Type<
  typeof RuntimePackChannelManagedTargetSchema
>

export const RuntimePackManagedTargetSchema = Schema.Union([
  RuntimePackStaticManagedTargetSchema,
  RuntimePackChannelManagedTargetSchema,
])
export type RuntimePackManagedTarget = Schema.Schema.Type<
  typeof RuntimePackManagedTargetSchema
>

export function isRuntimePackChannelManagedTarget(
  target: RuntimePackManagedTarget,
): target is RuntimePackChannelManagedTarget {
  return target.source.kind === "vendor-release-channel"
}

export function runtimePackManagedTargetBudget(
  target: RuntimePackManagedTarget,
) {
  if (isRuntimePackChannelManagedTarget(target))
    return {
      downloadBytes: target.source.asset.maximumBytes,
      storageBytes: target.source.maximumStoredBytes,
    }
  switch (target.source.kind) {
    case "bundled-runtime-executable":
    case "local-directory":
      return { downloadBytes: 0, storageBytes: target.totalBytes }
    case "https-archive":
    case "npm-package":
      return {
        downloadBytes: target.source.bytes,
        storageBytes: target.totalBytes,
      }
    case "https-objects":
      return {
        downloadBytes: target.source.objects.reduce(
          (total, object) => total + object.bytes,
          0,
        ),
        storageBytes: target.totalBytes,
      }
  }
  return target.source satisfies never
}

const BoundedCommandArgumentSchema = Schema.String.check(
  Schema.makeFilter((value) =>
    value.length <= 1_024 && !value.includes("\0")
      ? undefined
      : "Ambient witness command arguments must be bounded and NUL-free.",
  ),
)
const BoundedCommandArgumentsSchema = Schema.Array(
  BoundedCommandArgumentSchema,
).check(
  Schema.makeFilter((values) =>
    values.length <= 32
      ? undefined
      : "Ambient witness commands may have at most 32 arguments.",
  ),
)
const BoundedOutputPatternSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    if (value.length > 512) {
      return "Ambient witness output patterns must be at most 512 characters."
    }
    try {
      new RegExp(value, "u")
      return undefined
    } catch {
      return "Ambient witness output patterns must be valid regular expressions."
    }
  }),
)
const BoundedPositiveIntegerSchema = PositiveIntegerSchema.check(
  Schema.makeFilter((value) =>
    value <= 1_000_000_000
      ? undefined
      : "Ambient witness bounds must not exceed one billion.",
  ),
)

const AmbientExecutableNameSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) =>
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
      ? "Ambient executable discovery must name a basename, never a path."
      : undefined,
  ),
)

export const RuntimePackAmbientDiscoverySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("executable-name"),
    value: AmbientExecutableNameSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("account-executable-name"),
    value: AmbientExecutableNameSchema.annotate({
      description:
        "An executable the account Outer runs as installed for itself: the link of that name in ~/.local/bin or in the account's Nix profile, followed to the file it names in ~/.local/share or the Nix store.",
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("application-registration"),
    value: StableIdTextSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("package-manager-record"),
    value: PackageNameSchema,
  }),
])

export const RuntimePackAmbientClosureRequirementSchema = Schema.Struct({
  closureId: StableIdTextSchema,
  kind: Schema.Literals(["file", "tree"]),
  source: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("entrypoint"),
      entrypointName: RuntimePackEntrypointNameSchema,
    }),
    Schema.Struct({
      kind: Schema.Literal("command-output"),
      entrypointName: RuntimePackEntrypointNameSchema,
      args: BoundedCommandArgumentsSchema,
      outputPattern: BoundedOutputPatternSchema,
      pathProjection: Schema.optional(
        Schema.Struct({
          parentLevels: Schema.Int.check(
            Schema.isGreaterThanOrEqualTo(0),
            Schema.isLessThanOrEqualTo(8),
          ),
          relativePath: RelativeLayoutPathSchema.check(
            Schema.makeFilter((value) =>
              value.includes("\\") ||
              value.includes(":") ||
              value.length > 1_024
                ? "Ambient path projection must use a bounded canonical relative path."
                : undefined,
            ),
          ),
        }),
      ),
    }),
  ]),
  maximumFiles: BoundedPositiveIntegerSchema,
  maximumBytes: BoundedPositiveIntegerSchema,
})
export type RuntimePackAmbientClosureRequirement = Schema.Schema.Type<
  typeof RuntimePackAmbientClosureRequirementSchema
>

export const RuntimePackAmbientWitnessSchema = Schema.Struct({
  witnessId: StableIdTextSchema,
  versionPolicy: Schema.optional(Schema.Literals(["exact", "minimum"])),
  discovery: Schema.Array(RuntimePackAmbientDiscoverySchema).check(
    Schema.isMinLength(1),
  ),
  versionCommand: Schema.Struct({
    executableName: RuntimePackEntrypointNameSchema,
    args: BoundedCommandArgumentsSchema,
    outputPattern: BoundedOutputPatternSchema,
  }),
  requiredEntrypoints: Schema.Array(RuntimePackEntrypointNameSchema).check(
    Schema.isMinLength(1),
  ),
  provenanceClasses: Schema.Array(
    Schema.Literals([
      "operating-system",
      "signed-application",
      "package-manager",
      "operator-managed",
    ]),
  ).check(Schema.isMinLength(1)),
  requiredEnvironment: Schema.Array(EnvironmentNameSchema),
  closureRequirements: Schema.Array(
    RuntimePackAmbientClosureRequirementSchema,
  ).check(Schema.isMinLength(1)),
})
export type RuntimePackAmbientWitness = Schema.Schema.Type<
  typeof RuntimePackAmbientWitnessSchema
>

export const RuntimePackManualRemediationSchema = Schema.Struct({
  responsibleParty: Schema.Literals([
    "user",
    "administrator",
    "fleet-operator",
  ]),
  summary: NonEmptyStringSchema,
  instructions: NonEmptyStringSchema,
  documentationUrl: Schema.optional(HttpsUrlSchema),
})
export type RuntimePackManualRemediation = Schema.Schema.Type<
  typeof RuntimePackManualRemediationSchema
>

export const RuntimePackDependencySchema = Schema.Struct({
  packId: RuntimePackIdSchema,
  versionRange: SemverRangeSchema,
  requiredEntrypoints: Schema.Array(RuntimePackEntrypointNameSchema).check(
    Schema.isMinLength(1),
  ),
})
export type RuntimePackDependency = Schema.Schema.Type<
  typeof RuntimePackDependencySchema
>

export const RuntimePackSeatbeltSchema = Schema.Struct({
  machServices: Schema.Array(
    Schema.String.check(
      Schema.isPattern(
        /^\^(?:[A-Za-z0-9-]+\\\.){2,}(?:[A-Za-z0-9.\\[\]-][A-Za-z0-9.\\[\]+*-]*)?\$$/u,
      ),
      Schema.isPattern(/^(?!\^com\\\.apple\\\.)/u),
    ),
  ).check(Schema.isMaxLength(8)),
  iokitUserClients: Schema.Array(
    Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*$/u)),
  ).check(Schema.isMaxLength(8)),
}).annotate({
  identifier: "RuntimePackSeatbelt",
  description:
    "The Seatbelt rules a macOS process run from this pack needs beyond its environment's profile: the Mach services it registers and looks up, as anchored patterns that each begin with a literal reverse-DNS prefix of two or more labels such as ^org\\.chromium\\., never Apple's own com.apple services, and the IOKit user clients it opens. An exec server adds them only to an MCP server it grants this pack.",
})
export type RuntimePackSeatbelt = Schema.Schema.Type<
  typeof RuntimePackSeatbeltSchema
>

export const RuntimePackProvisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_PROVISION_SCHEMA_VERSION),
  packId: RuntimePackIdSchema,
  version: SemverSchema,
  provider: RuntimePackProviderIdentitySchema,
  managedTargets: Schema.Array(RuntimePackManagedTargetSchema),
  ambientWitnesses: Schema.Array(RuntimePackAmbientWitnessSchema),
  manualRemediation: Schema.NullOr(RuntimePackManualRemediationSchema),
  dependencies: Schema.Array(RuntimePackDependencySchema),
  revoked: Schema.Boolean,
  seatbelt: Schema.optional(RuntimePackSeatbeltSchema),
})
export type RuntimePackProvision = Schema.Schema.Type<
  typeof RuntimePackProvisionSchema
>

export const AdmittedRuntimePackProvisionSchema = Schema.Struct({
  ...RuntimePackProvisionSchema.fields,
  providerArtifactFingerprint: Sha256TextSchema,
  provisionFingerprint: RuntimePackProvisionFingerprintSchema,
  admittedCompositionFingerprint: Sha256TextSchema,
})
export type AdmittedRuntimePackProvision = Schema.Schema.Type<
  typeof AdmittedRuntimePackProvisionSchema
>

export const RuntimePackPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_POLICY_SCHEMA_VERSION),
  policyId: StableIdTextSchema,
  policyRevision: PositiveIntegerSchema,
  modeOrder: Schema.Array(Schema.Literals(["ambient", "managed"])).check(
    Schema.isMinLength(1),
  ),
  acquisition: Schema.Literals(["startup", "on-activation"]),
  retainedRollbackGenerations: NonNegativeIntegerSchema,
})
export type RuntimePackPolicy = Schema.Schema.Type<
  typeof RuntimePackPolicySchema
>

export const RuntimePackEnvironmentSchema = Schema.Literals(["local", "remote"])
export type RuntimePackEnvironment = Schema.Schema.Type<
  typeof RuntimePackEnvironmentSchema
>

export const RUNTIME_PACK_ENVIRONMENT_POLICIES = {
  local: {
    schemaVersion: RUNTIME_PACK_POLICY_SCHEMA_VERSION,
    policyId: "outer.runtime-packs.local",
    policyRevision: 1,
    modeOrder: ["ambient", "managed"],
    acquisition: "on-activation",
    retainedRollbackGenerations: 1,
  },
  remote: {
    schemaVersion: RUNTIME_PACK_POLICY_SCHEMA_VERSION,
    policyId: "outer.runtime-packs.remote",
    policyRevision: 1,
    modeOrder: ["managed", "ambient"],
    acquisition: "startup",
    retainedRollbackGenerations: 2,
  },
} as const satisfies Record<RuntimePackEnvironment, RuntimePackPolicy>

function repeated(values: ReadonlyArray<string>) {
  return new Set(values).size !== values.length
}

export const RuntimePackProductSupplySchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_PRODUCT_SUPPLY_SCHEMA_VERSION),
  runtimeExecutablePacks: Schema.Array(
    Schema.Struct({
      packId: RuntimePackIdSchema,
      provider: RuntimePackProviderIdentitySchema,
      entrypoint: RuntimePackEntrypointNameSchema,
    }),
  ),
}).check(
  Schema.makeFilter((supply) =>
    repeated(supply.runtimeExecutablePacks.map(({ packId }) => packId))
      ? "Runtime-pack product executable packs must have unique pack identities."
      : undefined,
  ),
)
export type RuntimePackProductSupply = Schema.Schema.Type<
  typeof RuntimePackProductSupplySchema
>

export const RuntimePackResolutionSchema = Schema.Struct({
  packId: RuntimePackIdSchema,
  version: SemverSchema,
  provisionFingerprint: RuntimePackProvisionFingerprintSchema,
  mode: Schema.Literals(["managed", "ambient"]),
  privateRealizationRef: RuntimePackPrivateRealizationRefSchema,
  witnessFingerprint: Sha256TextSchema,
  dependencyFingerprint: Sha256TextSchema,
  entrypoints: Schema.Array(RuntimePackEntrypointNameSchema).check(
    Schema.isMinLength(1),
  ),
})
export type RuntimePackResolution = Schema.Schema.Type<
  typeof RuntimePackResolutionSchema
>

export const RuntimePackResolutionSetSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION),
  selectedComputerId: StableIdTextSchema,
  compositionFingerprint: Sha256TextSchema,
  policyId: StableIdTextSchema,
  policyRevision: PositiveIntegerSchema,
  convergenceRevision: PositiveIntegerSchema,
  resolutions: Schema.Array(RuntimePackResolutionSchema).check(
    Schema.isMinLength(1),
  ),
  resolutionSetFingerprint: RuntimePackResolutionSetFingerprintSchema,
}).check(
  Schema.makeFilter((resolutionSet) => {
    if (repeated(resolutionSet.resolutions.map(({ packId }) => packId))) {
      return "Runtime-pack resolution sets must contain unique pack identities."
    }
    if (
      resolutionSet.resolutions.some(({ entrypoints }) => repeated(entrypoints))
    ) {
      return "Runtime-pack resolutions must contain unique entrypoint identities."
    }
    const expectedFingerprint = runtimePackResolutionSetFingerprint({
      selectedComputerId: resolutionSet.selectedComputerId,
      compositionFingerprint: resolutionSet.compositionFingerprint,
      policyId: resolutionSet.policyId,
      policyRevision: resolutionSet.policyRevision,
      convergenceRevision: resolutionSet.convergenceRevision,
      resolutions: resolutionSet.resolutions,
    })
    return resolutionSet.resolutionSetFingerprint === expectedFingerprint
      ? undefined
      : "Runtime-pack resolution-set fingerprints must bind the exact canonical set."
  }),
)
export type RuntimePackResolutionSet = Schema.Schema.Type<
  typeof RuntimePackResolutionSetSchema
>

export const RuntimePackConvergenceStateSchema = Schema.Literals([
  "available",
  "acquisition_required",
  "acquiring",
  "manual_install_required",
  "offline",
  "incompatible",
  "unwitnessable",
  "corrupt",
  "revoked",
  "unavailable",
])
export type RuntimePackConvergenceState = Schema.Schema.Type<
  typeof RuntimePackConvergenceStateSchema
>

export const RuntimePackFailureSchema = Schema.Struct({
  code: Schema.Literals([
    "invalid_document",
    "fingerprint_mismatch",
    "collision",
    "missing_dependency",
    "dependency_cycle",
    "target_gap",
    "manual_install_required",
    "offline",
    "unavailable",
    "corrupt",
    "revoked",
    "wrong_computer",
    "stale_revision",
    "expired_grant",
    "grant_replay",
    "witness_changed",
  ]),
  message: NonEmptyStringSchema,
  responsibleParty: Schema.NullOr(
    Schema.Literals(["user", "administrator", "fleet-operator"]),
  ),
  retryable: Schema.Boolean,
})
export type RuntimePackFailure = Schema.Schema.Type<
  typeof RuntimePackFailureSchema
>

export class RuntimePackContractError extends Data.TaggedError(
  "RuntimePackContractError",
)<{
  readonly code:
    | "invalid_document"
    | "duplicate_provision"
    | "duplicate_entrypoint"
    | "duplicate_target"
    | "missing_supply"
    | "dependency_cycle"
    | "unsafe_remediation"
  readonly message: string
  readonly cause?: unknown
}> {}

const strictDecodeOptions = { onExcessProperty: "error" } as const

export const decodeRuntimePackProvision = Schema.decodeUnknownEffect(
  RuntimePackProvisionSchema,
  strictDecodeOptions,
)
export const decodeAdmittedRuntimePackProvision = Schema.decodeUnknownEffect(
  AdmittedRuntimePackProvisionSchema,
  strictDecodeOptions,
)
export const decodeRuntimePackPolicy = Schema.decodeUnknownEffect(
  RuntimePackPolicySchema,
  strictDecodeOptions,
)
export const decodeRuntimePackProductSupply = Schema.decodeUnknownEffect(
  RuntimePackProductSupplySchema,
  strictDecodeOptions,
)
export const decodeRuntimePackResolutionSet = Schema.decodeUnknownEffect(
  RuntimePackResolutionSetSchema,
  strictDecodeOptions,
)

type RuntimePackCanonicalValue = Schema.Schema.Type<typeof Schema.Unknown>

function sha256(value: RuntimePackCanonicalValue) {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}` as const
}

function targetKey(target: RuntimePackProvisionTarget) {
  return `${target.platform}/${target.architecture}/${target.compatibilityTier}`
}

function sortedEntrypoints(
  entrypoints: RuntimePackManagedTarget["entrypoints"],
) {
  return [...entrypoints].sort((left, right) =>
    compareCanonicalText(left.name, right.name),
  )
}

function canonicalRuntimePackChannelSource(
  source: RuntimePackVendorReleaseChannelSource,
): RuntimePackVendorReleaseChannelSource {
  return {
    ...source,
    asset: {
      ...source.asset,
      ...(source.asset.redirectOrigins === undefined
        ? {}
        : { redirectOrigins: [...source.asset.redirectOrigins].sort() }),
      acceptedContentTypes: [...source.asset.acceptedContentTypes].sort(),
    },
    layout:
      source.layout.kind === "archive"
        ? {
            ...source.layout,
            members: [...source.layout.members].sort((left, right) =>
              compareCanonicalText(left.path, right.path),
            ),
          }
        : source.layout,
  }
}

function canonicalStaticManagedSource(
  source: RuntimePackStaticManagedSource,
): RuntimePackStaticManagedSource {
  if (source.kind === "https-objects")
    return {
      ...source,
      ...(source.redirectOrigins === undefined
        ? {}
        : { redirectOrigins: [...source.redirectOrigins].sort() }),
      objects: [...source.objects].sort((left, right) =>
        compareCanonicalText(left.path, right.path),
      ),
    }
  return source.kind === "https-archive" && source.redirectOrigins !== undefined
    ? { ...source, redirectOrigins: [...source.redirectOrigins].sort() }
    : source
}

function canonicalRuntimePackManagedTarget(
  target: RuntimePackManagedTarget,
): RuntimePackManagedTarget {
  if (isRuntimePackChannelManagedTarget(target))
    return {
      ...target,
      source: canonicalRuntimePackChannelSource(target.source),
      entrypoints: sortedEntrypoints(target.entrypoints),
    }
  return {
    ...target,
    source: canonicalStaticManagedSource(target.source),
    files: [...target.files].sort((left, right) =>
      compareCanonicalText(left.path, right.path),
    ),
    entrypoints: sortedEntrypoints(target.entrypoints),
  }
}

export function canonicalRuntimePackProvision(
  provision: RuntimePackProvision,
): RuntimePackProvision {
  return {
    ...provision,
    managedTargets: [...provision.managedTargets]
      .map(canonicalRuntimePackManagedTarget)
      .sort((left, right) =>
        compareCanonicalText(targetKey(left.target), targetKey(right.target)),
      ),
    ambientWitnesses: [...provision.ambientWitnesses]
      .map((witness) => ({
        ...witness,
        discovery: [...witness.discovery].sort((left, right) =>
          compareCanonicalText(
            `${left.kind}:${left.value}`,
            `${right.kind}:${right.value}`,
          ),
        ),
        requiredEntrypoints: [...witness.requiredEntrypoints].sort(),
        provenanceClasses: [...witness.provenanceClasses].sort(),
        requiredEnvironment: [...witness.requiredEnvironment].sort(),
        closureRequirements: [...witness.closureRequirements]
          .map((requirement) => ({
            ...requirement,
            source:
              requirement.source.kind === "command-output"
                ? {
                    ...requirement.source,
                    args: [...requirement.source.args],
                  }
                : requirement.source,
          }))
          .sort((left, right) =>
            compareCanonicalText(left.closureId, right.closureId),
          ),
      }))
      .sort((left, right) =>
        compareCanonicalText(left.witnessId, right.witnessId),
      ),
    dependencies: [...provision.dependencies]
      .map((dependency) => ({
        ...dependency,
        requiredEntrypoints: [...dependency.requiredEntrypoints].sort(),
      }))
      .sort((left, right) => compareCanonicalText(left.packId, right.packId)),
  }
}

const provisionFingerprints = new WeakMap<
  RuntimePackProvision,
  `sha256:${string}`
>()

export function runtimePackProvisionFingerprint(
  provision: RuntimePackProvision,
) {
  const known = provisionFingerprints.get(provision)
  if (known !== undefined) return known
  const fingerprint = sha256(canonicalRuntimePackProvision(provision))
  provisionFingerprints.set(provision, fingerprint)
  return fingerprint
}

export function runtimePackProductSupplyFingerprint(
  supply: RuntimePackProductSupply,
) {
  return sha256({
    ...supply,
    runtimeExecutablePacks: [...supply.runtimeExecutablePacks].sort(
      (left, right) => compareCanonicalText(left.packId, right.packId),
    ),
  })
}

function duplicates(values: ReadonlyArray<string>) {
  return values.filter((value, index) => values.indexOf(value) !== index)
}

function channelTargetFailure(
  provision: RuntimePackProvision,
  target: RuntimePackChannelManagedTarget,
): {
  readonly code: RuntimePackContractError["code"]
  readonly message: string
} | null {
  const { source } = target
  const floor = parseRuntimePackSemver(provision.version)
  const ceiling =
    source.versionCeiling === undefined
      ? null
      : parseRuntimePackSemver(source.versionCeiling)
  if (
    floor !== null &&
    ceiling !== null &&
    compareRuntimePackSemver(ceiling, floor) <= 0
  )
    return {
      code: "invalid_document",
      message: "declares a channel version ceiling at or below its floor.",
    }
  const members =
    source.layout.kind === "archive"
      ? source.layout.members
      : [
          {
            archivePath: source.layout.path,
            path: source.layout.path,
            executable: true,
          },
        ]
  if (
    duplicates(members.map(({ path }) => path)).length > 0 ||
    duplicates(members.map(({ archivePath }) => archivePath)).length > 0
  )
    return {
      code: "duplicate_entrypoint",
      message: "declares a channel member path more than once.",
    }
  if (duplicates(target.entrypoints.map(({ name }) => name)).length > 0)
    return {
      code: "duplicate_entrypoint",
      message: "declares an entrypoint more than once.",
    }
  const executablePaths = new Set(
    members.filter(({ executable }) => executable).map(({ path }) => path),
  )
  if (target.entrypoints.some(({ path }) => !executablePaths.has(path)))
    return {
      code: "invalid_document",
      message:
        "declares a channel entrypoint that is not an executable member.",
    }
  return null
}

function fileObjectsCoverFiles(
  objects: ReadonlyArray<RuntimePackFileObject>,
  files: ReadonlyArray<{ readonly path: string }>,
) {
  const objectPaths = objects.map((object) => object.path)
  const filePaths = new Set(files.map((file) => file.path))
  return (
    duplicates(objectPaths).length === 0 &&
    objectPaths.length === filePaths.size &&
    objectPaths.every((objectPath) => filePaths.has(objectPath))
  )
}

const validatedProvisions = new WeakMap<object, RuntimePackProvision>()

function validateProvision(provision: RuntimePackProvision) {
  if (
    provision.managedTargets.some(
      (target) => target.source.kind === "bundled-runtime-executable",
    ) &&
    (provision.ambientWitnesses.length > 0 ||
      provision.managedTargets.some(
        (target) => target.source.kind !== "bundled-runtime-executable",
      ))
  )
    return Effect.fail(
      new RuntimePackContractError({
        code: "invalid_document",
        message:
          "Bundled executable provisions cannot include an ambient or downloadable fallback.",
      }),
    )
  const targets = provision.managedTargets.map(({ target }) =>
    targetKey(target),
  )
  if (duplicates(targets).length > 0) {
    return Effect.fail(
      new RuntimePackContractError({
        code: "duplicate_target",
        message: `Provision ${provision.packId} declares a target more than once.`,
      }),
    )
  }
  for (const target of provision.managedTargets) {
    if (isRuntimePackChannelManagedTarget(target)) {
      const failure = channelTargetFailure(provision, target)
      if (failure)
        return Effect.fail(
          new RuntimePackContractError({
            code: failure.code,
            message: `Provision ${provision.packId} ${failure.message}`,
          }),
        )
      continue
    }
    if (
      target.source.kind === "bundled-runtime-executable" &&
      (target.files.length !== 1 ||
        target.files[0]?.path !== "bin/outer" ||
        target.files[0]?.sha256 !== target.source.sha256 ||
        target.files[0]?.bytes !== target.source.bytes ||
        !target.files[0]?.executable ||
        target.totalBytes !== target.source.bytes ||
        target.entrypoints.some(
          (entry) => entry.path !== "bin/outer" || entry.kind !== "executable",
        ))
    )
      return Effect.fail(
        new RuntimePackContractError({
          code: "invalid_document",
          message:
            "Bundled executable provision must bind exactly its released executable bytes.",
        }),
      )
    if (
      target.source.kind === "https-objects" &&
      !fileObjectsCoverFiles(target.source.objects, target.files)
    )
      return Effect.fail(
        new RuntimePackContractError({
          code: "invalid_document",
          message: `Provision ${provision.packId} must name exactly one file object for each of its files.`,
        }),
      )
    const entrypoints = target.entrypoints.map(({ name }) => name)
    if (duplicates(entrypoints).length > 0) {
      return Effect.fail(
        new RuntimePackContractError({
          code: "duplicate_entrypoint",
          message: `Provision ${provision.packId} declares an entrypoint more than once.`,
        }),
      )
    }
    const paths = target.files.map(({ path }) => path)
    if (duplicates(paths).length > 0) {
      return Effect.fail(
        new RuntimePackContractError({
          code: "duplicate_entrypoint",
          message: `Provision ${provision.packId} declares a closure path more than once.`,
        }),
      )
    }
  }
  for (const witness of provision.ambientWitnesses) {
    const requiredEntrypoints = new Set(witness.requiredEntrypoints)
    if (
      duplicates(witness.requiredEntrypoints).length > 0 ||
      duplicates(witness.provenanceClasses).length > 0 ||
      duplicates(witness.requiredEnvironment).length > 0 ||
      duplicates(witness.discovery.map(({ kind, value }) => `${kind}:${value}`))
        .length > 0 ||
      duplicates(witness.closureRequirements.map(({ closureId }) => closureId))
        .length > 0 ||
      !requiredEntrypoints.has(witness.versionCommand.executableName) ||
      witness.closureRequirements.some(
        ({ source }) => !requiredEntrypoints.has(source.entrypointName),
      )
    ) {
      return Effect.fail(
        new RuntimePackContractError({
          code: "duplicate_entrypoint",
          message: `Provision ${provision.packId} has an incoherent ambient witness ${witness.witnessId}.`,
        }),
      )
    }
  }
  if (
    provision.managedTargets.length === 0 &&
    provision.ambientWitnesses.length === 0
  ) {
    return Effect.fail(
      new RuntimePackContractError({
        code: "missing_supply",
        message: `Provision ${provision.packId} has neither managed nor ambient supply.`,
      }),
    )
  }
  const canonical = canonicalRuntimePackProvision(provision)
  validatedProvisions.set(canonical, canonical)
  return Effect.succeed(canonical)
}

type RuntimePackProvisionCandidate = Schema.Schema.Type<typeof Schema.Unknown>

export function validateRuntimePackProvision(
  input: RuntimePackProvisionCandidate,
) {
  if (Predicate.isObject(input)) {
    const known = validatedProvisions.get(input)
    if (known !== undefined) return Effect.succeed(known)
  }
  return decodeRuntimePackProvision(input).pipe(
    Effect.mapError(
      (cause) =>
        new RuntimePackContractError({
          code: "invalid_document",
          message: "Runtime-pack provision is malformed.",
          cause,
        }),
    ),
    Effect.flatMap(validateProvision),
  )
}

export function validateRuntimePackProvisionSet(
  input: ReadonlyArray<RuntimePackProvisionCandidate>,
) {
  return Effect.forEach(input, validateRuntimePackProvision).pipe(
    Effect.flatMap((provisions) => {
      const ids = provisions.map(({ packId }) => packId)
      if (duplicates(ids).length > 0) {
        return Effect.fail(
          new RuntimePackContractError({
            code: "duplicate_provision",
            message: "Runtime-pack provision identifiers must be unique.",
          }),
        )
      }
      const byId = new Map<string, RuntimePackProvision>(
        provisions.map((provision) => [provision.packId, provision]),
      )
      const visiting = new Set<string>()
      const visited = new Set<string>()
      const visit = (packId: string): boolean => {
        if (visiting.has(packId)) return false
        if (visited.has(packId)) return true
        visiting.add(packId)
        const provision = byId.get(packId)
        for (const dependency of provision?.dependencies ?? []) {
          if (byId.has(dependency.packId) && !visit(dependency.packId))
            return false
        }
        visiting.delete(packId)
        visited.add(packId)
        return true
      }
      if (ids.some((packId) => !visit(packId))) {
        return Effect.fail(
          new RuntimePackContractError({
            code: "dependency_cycle",
            message: "Runtime-pack provision dependencies contain a cycle.",
          }),
        )
      }
      return Effect.succeed(
        [...provisions].sort((left, right) =>
          compareCanonicalText(left.packId, right.packId),
        ),
      )
    }),
  )
}

export function runtimePackResolutionSetFingerprint(input: {
  readonly selectedComputerId: string
  readonly compositionFingerprint: string
  readonly policyId: string
  readonly policyRevision: number
  readonly convergenceRevision: number
  readonly resolutions: ReadonlyArray<RuntimePackResolution>
}) {
  return sha256({
    ...input,
    resolutions: [...input.resolutions]
      .map((resolution) => ({
        ...resolution,
        entrypoints: [...resolution.entrypoints].sort(),
      }))
      .sort((left, right) => compareCanonicalText(left.packId, right.packId)),
  })
}

export function sanitizeRuntimePackManualRemediation(
  remediation: RuntimePackManualRemediation,
) {
  const summary = remediation.summary
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
  const instructions = remediation.instructions
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
  const unsafe =
    summary.length > 240 ||
    instructions.length > 2_000 ||
    /(?:^|\s)(?:sudo|curl|wget|bash|sh|powershell)(?:\s|$)/iu.test(
      instructions,
    ) ||
    /(?:^|\s)(?:\/|[A-Za-z]:\\|\.\.\/)/u.test(instructions)
  return unsafe
    ? Effect.fail(
        new RuntimePackContractError({
          code: "unsafe_remediation",
          message:
            "Runtime-pack remediation must be display-only and path-free.",
        }),
      )
    : Effect.succeed({ ...remediation, summary, instructions })
}
