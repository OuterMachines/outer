import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"

import {
  RuntimePackManagedSourceSchema,
  RuntimePackSeatbeltSchema,
  type AdmittedRuntimePackProvision,
  type RuntimePackChannelManagedTarget,
  type RuntimePackStaticManagedSource,
  type RuntimePackStaticManagedTarget,
  type RuntimePackProvisionTarget,
} from "@outer/services/runtime-executable"
import { Data, Effect, Schema } from "effect"
import {
  RuntimePackResolvedReleaseSchema,
  type RuntimePackResolvedRelease,
} from "#outer/runtime-packs/vendor-channel"

const RUNTIME_PACK_MANAGED_GENERATION_SCHEMA_VERSION =
  "outer.runtime-pack-managed-generation.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const RelativePathSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const normalized = value.replace(/\\/gu, "/")
    if (
      normalized !== value ||
      normalized.startsWith("/") ||
      /^[A-Za-z]:\//u.test(normalized) ||
      normalized.includes("\0")
    ) {
      return "Managed generation paths must be canonical relative paths."
    }
    return normalized
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
      ? "Managed generation paths must stay inside the generation root."
      : undefined
  }),
)

const ManagedGenerationFileSchema = Schema.Struct({
  path: RelativePathSchema,
  sha256: Sha256Schema,
  bytes: Schema.Number.check(
    Schema.isFinite(),
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  executable: Schema.Boolean,
})

const ManagedGenerationEntrypointSchema = Schema.Struct({
  name: NonEmptyStringSchema,
  path: RelativePathSchema,
  kind: Schema.Literals(["executable", "module"]),
})

const ManagedGenerationTargetSchema = Schema.Struct({
  platform: Schema.Literals(["darwin", "linux", "windows"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["native", "baseline", "musl"]),
})

export const RuntimePackManagedGenerationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_MANAGED_GENERATION_SCHEMA_VERSION),
  generationFingerprint: Sha256Schema,
  privateRealizationRef: NonEmptyStringSchema.check(
    Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
  ),
  packId: NonEmptyStringSchema,
  version: NonEmptyStringSchema,
  providerId: NonEmptyStringSchema,
  providerArtifactFingerprint: Sha256Schema,
  provisionFingerprint: Sha256Schema,
  admittedCompositionFingerprint: Sha256Schema,
  recipeFingerprint: Sha256Schema,
  targetFingerprint: Sha256Schema,
  treeFingerprint: Sha256Schema,
  entrypointsFingerprint: Sha256Schema,
  dependencyFingerprint: Sha256Schema,
  realizationRevision: PositiveIntegerSchema,
  target: ManagedGenerationTargetSchema,
  source: RuntimePackManagedSourceSchema,
  release: Schema.optional(RuntimePackResolvedReleaseSchema),
  files: Schema.Array(ManagedGenerationFileSchema).check(Schema.isMinLength(1)),
  entrypoints: Schema.Array(ManagedGenerationEntrypointSchema).check(
    Schema.isMinLength(1),
  ),
  totalBytes: PositiveIntegerSchema,
  seatbelt: Schema.optional(RuntimePackSeatbeltSchema),
  contentsChecked: Schema.optional(Schema.Literal(true)),
  realizedAt: NonEmptyStringSchema,
})

export type RuntimePackManagedGeneration = Schema.Schema.Type<
  typeof RuntimePackManagedGenerationSchema
>

export type RuntimePackManagedGenerationIdentity = Omit<
  RuntimePackManagedGeneration,
  "realizedAt"
>

export type RuntimePackStaticManagedGenerationIdentity = Omit<
  RuntimePackManagedGenerationIdentity,
  "source" | "release"
> & { readonly source: RuntimePackStaticManagedSource }

export class RuntimePackManagedGenerationError extends Data.TaggedError(
  "RuntimePackManagedGenerationError",
)<{
  readonly code:
    | "invalid_recipe"
    | "invalid_archive"
    | "integrity_failed"
    | "unsupported_archive"
  readonly message: string
  readonly cause?: unknown
}> {}

function generationError(
  code: RuntimePackManagedGenerationError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackManagedGenerationError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

type ManagedGenerationFingerprintInput =
  | RuntimePackStaticManagedTarget["source"]
  | RuntimePackChannelManagedTarget["source"]
  | RuntimePackStaticManagedTarget["target"]
  | RuntimePackStaticManagedTarget["entrypoints"]
  | {
      readonly packId: string
      readonly target: RuntimePackProvisionTarget
      readonly recipeFingerprint: string
      readonly version: string
    }
  | (Pick<
      RuntimePackManagedGenerationIdentity,
      | "packId"
      | "version"
      | "providerId"
      | "providerArtifactFingerprint"
      | "provisionFingerprint"
      | "admittedCompositionFingerprint"
      | "recipeFingerprint"
      | "targetFingerprint"
      | "entrypointsFingerprint"
      | "dependencyFingerprint"
      | "realizationRevision"
    > & { readonly release: RuntimePackResolvedRelease })
  | AdmittedRuntimePackProvision["dependencies"]
  | Pick<RuntimePackStaticManagedTarget, "files" | "totalBytes">
  | Pick<
      RuntimePackManagedGenerationIdentity,
      | "packId"
      | "version"
      | "providerId"
      | "providerArtifactFingerprint"
      | "provisionFingerprint"
      | "admittedCompositionFingerprint"
      | "recipeFingerprint"
      | "targetFingerprint"
      | "treeFingerprint"
      | "entrypointsFingerprint"
      | "dependencyFingerprint"
      | "realizationRevision"
    >

function fingerprint(
  value: ManagedGenerationFingerprintInput,
): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

export function runtimePackBytesSha512Integrity() {
  return createHash("sha512")
}

function targetKey(target: RuntimePackProvisionTarget) {
  return `${target.platform}/${target.architecture}/${target.compatibilityTier}`
}

export function selectManagedRuntimePackTarget(
  provision: AdmittedRuntimePackProvision,
  target: RuntimePackProvisionTarget,
) {
  return provision.managedTargets.find(
    (candidate) => targetKey(candidate.target) === targetKey(target),
  )
}

export function runtimePackManagedGenerationIdentity(input: {
  readonly provision: AdmittedRuntimePackProvision
  readonly target: RuntimePackStaticManagedTarget
  readonly realizationRevision?: number
}): RuntimePackStaticManagedGenerationIdentity {
  const files = [...input.target.files].sort((left, right) =>
    compareCanonicalText(left.path, right.path),
  )
  const entrypoints = [...input.target.entrypoints].sort((left, right) =>
    compareCanonicalText(left.name, right.name),
  )
  const dependencies = [...input.provision.dependencies]
    .map((dependency) => ({
      ...dependency,
      requiredEntrypoints: [...dependency.requiredEntrypoints].sort(),
    }))
    .sort((left, right) => compareCanonicalText(left.packId, right.packId))
  const recipeFingerprint = fingerprint(input.target.source)
  const targetFingerprint = fingerprint(input.target.target)
  const treeFingerprint = fingerprint({
    files,
    totalBytes: input.target.totalBytes,
  })
  const entrypointsFingerprint = fingerprint(entrypoints)
  const dependencyFingerprint = fingerprint(dependencies)
  const realizationRevision = input.realizationRevision ?? 1
  const generationFingerprint = fingerprint({
    packId: input.provision.packId,
    version: input.provision.version,
    providerId: input.provision.provider.providerId,
    providerArtifactFingerprint: input.provision.providerArtifactFingerprint,
    provisionFingerprint: input.provision.provisionFingerprint,
    admittedCompositionFingerprint:
      input.provision.admittedCompositionFingerprint,
    recipeFingerprint,
    targetFingerprint,
    treeFingerprint,
    entrypointsFingerprint,
    dependencyFingerprint,
    realizationRevision,
  })
  const privateRealizationRef = `rpk_${Buffer.from(
    generationFingerprint.slice("sha256:".length),
    "hex",
  ).toString("base64url")}`
  return {
    schemaVersion: RUNTIME_PACK_MANAGED_GENERATION_SCHEMA_VERSION,
    generationFingerprint,
    privateRealizationRef,
    packId: input.provision.packId,
    version: input.provision.version,
    providerId: input.provision.provider.providerId,
    providerArtifactFingerprint: input.provision.providerArtifactFingerprint,
    provisionFingerprint: input.provision.provisionFingerprint,
    admittedCompositionFingerprint:
      input.provision.admittedCompositionFingerprint,
    recipeFingerprint,
    targetFingerprint,
    treeFingerprint,
    entrypointsFingerprint,
    dependencyFingerprint,
    realizationRevision,
    target: input.target.target,
    source: input.target.source,
    files,
    entrypoints,
    totalBytes: input.target.totalBytes,
    ...seatbeltOf(input.provision),
  }
}

function seatbeltOf(provision: AdmittedRuntimePackProvision) {
  return provision.seatbelt === undefined
    ? {}
    : { seatbelt: provision.seatbelt }
}

type RuntimePackChannelMember = {
  readonly archivePath: string
  readonly path: string
  readonly executable: boolean
}

export function runtimePackChannelMembers(
  target: RuntimePackChannelManagedTarget,
): ReadonlyArray<RuntimePackChannelMember> {
  const layout = target.source.layout
  return (
    layout.kind === "archive"
      ? layout.members.map(({ archivePath, path, executable }) => ({
          archivePath,
          path,
          executable,
        }))
      : [{ archivePath: layout.path, path: layout.path, executable: true }]
  ).sort((left, right) => compareCanonicalText(left.path, right.path))
}

function channelFingerprints(input: {
  readonly provision: AdmittedRuntimePackProvision
  readonly target: RuntimePackChannelManagedTarget
}) {
  const entrypoints = [...input.target.entrypoints].sort((left, right) =>
    compareCanonicalText(left.name, right.name),
  )
  const dependencies = [...input.provision.dependencies]
    .map((dependency) => ({
      ...dependency,
      requiredEntrypoints: [...dependency.requiredEntrypoints].sort(),
    }))
    .sort((left, right) => compareCanonicalText(left.packId, right.packId))
  return {
    entrypoints,
    recipeFingerprint: fingerprint(input.target.source),
    targetFingerprint: fingerprint(input.target.target),
    entrypointsFingerprint: fingerprint(entrypoints),
    dependencyFingerprint: fingerprint(dependencies),
  }
}

export function runtimePackChannelCandidateFingerprint(input: {
  readonly packId: string
  readonly target: RuntimePackChannelManagedTarget
  readonly version: string
}) {
  return fingerprint({
    packId: input.packId,
    target: input.target.target,
    recipeFingerprint: fingerprint(input.target.source),
    version: input.version,
  })
}

export function runtimePackChannelGenerationFingerprint(input: {
  readonly provision: AdmittedRuntimePackProvision
  readonly target: RuntimePackChannelManagedTarget
  readonly release: RuntimePackResolvedRelease
  readonly realizationRevision: number
}) {
  const fingerprints = channelFingerprints(input)
  return fingerprint({
    packId: input.provision.packId,
    version: input.provision.version,
    providerId: input.provision.provider.providerId,
    providerArtifactFingerprint: input.provision.providerArtifactFingerprint,
    provisionFingerprint: input.provision.provisionFingerprint,
    admittedCompositionFingerprint:
      input.provision.admittedCompositionFingerprint,
    recipeFingerprint: fingerprints.recipeFingerprint,
    targetFingerprint: fingerprints.targetFingerprint,
    entrypointsFingerprint: fingerprints.entrypointsFingerprint,
    dependencyFingerprint: fingerprints.dependencyFingerprint,
    realizationRevision: input.realizationRevision,
    release: {
      version: input.release.version,
      assetUrl: input.release.assetUrl,
      assetBytes: input.release.assetBytes,
      assetSha256: input.release.assetSha256,
      digestDocumentUrl: input.release.digestDocumentUrl,
      digestDocumentSha256: input.release.digestDocumentSha256,
    },
  })
}

export function runtimePackChannelGenerationIdentity(input: {
  readonly provision: AdmittedRuntimePackProvision
  readonly target: RuntimePackChannelManagedTarget
  readonly release: RuntimePackResolvedRelease
  readonly realizationRevision: number
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly sha256: string
    readonly bytes: number
  }>
}): Effect.Effect<
  RuntimePackManagedGenerationIdentity,
  RuntimePackManagedGenerationError
> {
  return Effect.gen(function* () {
    const members = runtimePackChannelMembers(input.target)
    const recorded = new Map(input.files.map((file) => [file.path, file]))
    if (
      recorded.size !== input.files.length ||
      recorded.size !== members.length ||
      members.some((member) => !recorded.has(member.path))
    )
      return yield* Effect.fail(
        generationError(
          "integrity_failed",
          "Managed channel files do not match the declared release members.",
        ),
      )
    const files = members.map((member) => {
      const file = recorded.get(member.path)!
      return {
        path: member.path,
        sha256: file.sha256,
        bytes: file.bytes,
        executable: member.executable,
      }
    })
    const totalBytes = files.reduce((total, file) => total + file.bytes, 0)
    if (totalBytes < 1 || totalBytes > input.target.source.maximumStoredBytes)
      return yield* Effect.fail(
        generationError(
          "integrity_failed",
          "Managed channel files exceed their declared storage bound.",
        ),
      )
    const fingerprints = channelFingerprints(input)
    const generationFingerprint = runtimePackChannelGenerationFingerprint(input)
    return {
      schemaVersion: RUNTIME_PACK_MANAGED_GENERATION_SCHEMA_VERSION,
      generationFingerprint,
      privateRealizationRef: `rpk_${Buffer.from(
        generationFingerprint.slice("sha256:".length),
        "hex",
      ).toString("base64url")}`,
      packId: input.provision.packId,
      version: input.provision.version,
      providerId: input.provision.provider.providerId,
      providerArtifactFingerprint: input.provision.providerArtifactFingerprint,
      provisionFingerprint: input.provision.provisionFingerprint,
      admittedCompositionFingerprint:
        input.provision.admittedCompositionFingerprint,
      recipeFingerprint: fingerprints.recipeFingerprint,
      targetFingerprint: fingerprints.targetFingerprint,
      treeFingerprint: fingerprint({ files, totalBytes }),
      entrypointsFingerprint: fingerprints.entrypointsFingerprint,
      dependencyFingerprint: fingerprints.dependencyFingerprint,
      realizationRevision: input.realizationRevision,
      target: input.target.target,
      source: input.target.source,
      release: input.release,
      files,
      entrypoints: fingerprints.entrypoints,
      totalBytes,
      ...seatbeltOf(input.provision),
    }
  })
}

export function runtimePackManagedGenerationIdentityEquals(
  left: RuntimePackManagedGenerationIdentity,
  right: RuntimePackManagedGenerationIdentity,
) {
  return sharedCanonicalJson(left) === sharedCanonicalJson(right)
}

export type RuntimePackManagedTreeDeclaration = Pick<
  RuntimePackManagedGenerationIdentity,
  "files" | "totalBytes" | "entrypoints"
>

export function verifyRuntimePackManagedTreeDigests(input: {
  readonly generation: RuntimePackManagedTreeDeclaration
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly bytes: number
    readonly sha256: `sha256:${string}`
  }>
}) {
  return Effect.gen(function* () {
    const declarations = new Map(
      input.generation.files.map((file) => [file.path, file] as const),
    )
    const seen = new Set<string>()
    let totalBytes = 0
    for (const file of input.files) {
      const declaration = declarations.get(file.path)
      if (!declaration || seen.has(file.path)) {
        return yield* Effect.fail(
          generationError(
            "integrity_failed",
            `Managed source contains undeclared or duplicate file ${JSON.stringify(file.path)}.`,
          ),
        )
      }
      if (
        file.bytes !== declaration.bytes ||
        file.sha256 !== declaration.sha256
      ) {
        return yield* Effect.fail(
          generationError(
            "integrity_failed",
            `Managed source file ${JSON.stringify(file.path)} failed exact verification.`,
          ),
        )
      }
      totalBytes += file.bytes
      seen.add(file.path)
    }
    if (
      seen.size !== declarations.size ||
      totalBytes !== input.generation.totalBytes
    ) {
      return yield* Effect.fail(
        generationError(
          "integrity_failed",
          "Managed source does not contain the complete declared tree.",
        ),
      )
    }
    for (const entrypoint of input.generation.entrypoints) {
      const declaration = declarations.get(entrypoint.path)
      if (
        !declaration ||
        (entrypoint.kind === "executable" && !declaration.executable)
      ) {
        return yield* Effect.fail(
          generationError(
            "invalid_recipe",
            `Managed entrypoint ${entrypoint.name} does not bind a declared executable file.`,
          ),
        )
      }
    }
    return yield* Effect.void
  })
}
