import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { PluginArtifactRelativePathSchema } from "@outer/gate/contracts/plugin-runtime-services"
import type { PresentationSurfaceRef } from "@outer/gate/contracts/plugin-presentation"
import type { PresentationActionDeclaration } from "@outer/gate/contracts/presentation-action"
import {
  PRESENTATION_CELL_PROTOCOL_REF,
  PRESENTATION_CELL_SECURITY_PROFILE,
} from "@outer/services/presentation-cell"
import {
  canonicalPresentationJson,
  presentationContentAddress as computePresentationContentAddress,
  type PresentationCanonicalValue,
} from "@outer/services/presentation"
import { UI_DOCUMENT_PROTOCOL_REF } from "@outer/services/ui-document"
import { Context as EffectContext, Data, Effect, Schema } from "effect"
import {
  PRESENTATION_HOST_BUNDLE_ENTRY,
  PresentationContributionDefinitionSchema,
  PreparedPresentationContributionSetSchema,
  type PresentationCellContributionDefinition,
  type PresentationContributionDefinition,
  type PresentationSubjectDeclaration,
  type UiDocumentPresentationContributionDefinition,
  preparePresentationContribution,
  presentationCellBundleEntry,
  validatePreparedPresentationContributionSet,
} from "./presentation-contribution.js"
import * as Crypto from "@outer/utils/crypto"

export const PRESENTATION_AUTHORING_BUILD_REQUEST_SCHEMA_VERSION =
  "presentation-authoring-build-request.v1" as const
export const PRESENTATION_AUTHORING_BUILD_RESULT_SCHEMA_VERSION =
  "presentation-authoring-build-result.v1" as const
export const PRESENTATION_AUTHORING_CANDIDATE_SCHEMA_VERSION =
  "presentation-authoring-candidate.v1" as const

export const PRESENTATION_AUTHORING_BUILD_LIMITS = Object.freeze({
  maximumSourceFiles: 256,
  maximumSourceBytes: 4_194_304,
  maximumDiffBytes: 1_048_576,
  maximumHostBundleBytes: 8_388_608,
  maximumWebBundleBytes: 1_048_576,
  maximumDiagnostics: 128,
  maximumDiagnosticBytes: 262_144,
  maximumBuildImports: 128,
  maximumRequestedAuthority: 128,
  timeoutMs: 120_000,
  cpuTimeMs: 120_000,
  memoryBytes: 1_073_741_824,
} as const)

const strictDecodeOptions = {
  onExcessProperty: "error",
  errors: "all",
} as const
const textEncoder = new TextEncoder()
const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(192),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const BoundedTextSchema = Schema.String.check(Schema.isMaxLength(262_144))
const Base64Schema = Schema.String.check(
  Schema.isMinLength(4),
  Schema.isMaxLength(12_000_000),
  Schema.isPattern(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
  ),
)
const ExactPackageImportSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.isPattern(
    /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._/-]+)*$/u,
  ),
)

const PresentationAuthoringSourceSchema = Schema.Struct({
  path: PluginArtifactRelativePathSchema,
  contentBase64: Base64Schema,
  contentFingerprint: GatewayContentAddressSchema,
})
export type PresentationAuthoringSource = Schema.Schema.Type<
  typeof PresentationAuthoringSourceSchema
>

export const PresentationAuthoringSourceDiffSchema = Schema.Struct({
  path: PluginArtifactRelativePathSchema,
  beforeFingerprint: Schema.NullOr(GatewayContentAddressSchema),
  afterFingerprint: Schema.NullOr(GatewayContentAddressSchema),
  additions: NonNegativeIntegerSchema,
  deletions: NonNegativeIntegerSchema,
  patch: BoundedTextSchema,
})
export type PresentationAuthoringSourceDiff = Schema.Schema.Type<
  typeof PresentationAuthoringSourceDiffSchema
>

export const PresentationAuthoringRequestedAuthoritySchema = Schema.Struct({
  kind: IdentifierSchema,
  requirementFingerprint: GatewayContentAddressSchema,
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024)),
})
export type PresentationAuthoringRequestedAuthority = Schema.Schema.Type<
  typeof PresentationAuthoringRequestedAuthoritySchema
>

export const PresentationAuthoringBuildImportSchema = Schema.Struct({
  specifier: ExactPackageImportSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
})
export type PresentationAuthoringBuildImport = Schema.Schema.Type<
  typeof PresentationAuthoringBuildImportSchema
>

const PresentationAuthoringBundleRequirementSchema = Schema.Struct({
  kind: IdentifierSchema,
  requirementFingerprint: GatewayContentAddressSchema,
})

export const PresentationAuthoringDiagnosticSchema = Schema.Struct({
  code: IdentifierSchema,
  severity: Schema.Literals(["info", "warning", "error"]),
  message: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4_096),
  ),
  path: Schema.optional(PluginArtifactRelativePathSchema),
  line: Schema.optional(PositiveIntegerSchema),
  column: Schema.optional(PositiveIntegerSchema),
})
export type PresentationAuthoringDiagnostic = Schema.Schema.Type<
  typeof PresentationAuthoringDiagnosticSchema
>

const PresentationAuthoringBuildBundleSchema = Schema.Struct({
  entry: PluginArtifactRelativePathSchema,
  contentBase64: Base64Schema,
  observedExternalImports: Schema.Array(
    PresentationAuthoringBuildImportSchema,
  ).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumBuildImports),
  ),
  retainedImports: Schema.Array(
    Schema.String.check(Schema.isMaxLength(512)),
  ).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumBuildImports),
  ),
  runtimeSourcePaths: Schema.Array(PluginArtifactRelativePathSchema).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumSourceFiles),
  ),
  requirements: Schema.Array(
    PresentationAuthoringBundleRequirementSchema,
  ).check(
    Schema.isMaxLength(
      PRESENTATION_AUTHORING_BUILD_LIMITS.maximumRequestedAuthority,
    ),
  ),
})
export type PresentationAuthoringBuildBundle = Schema.Schema.Type<
  typeof PresentationAuthoringBuildBundleSchema
>

const PresentationAuthoringBuildWebBundleSchema = Schema.Struct({
  contributionId: IdentifierSchema,
  ...PresentationAuthoringBuildBundleSchema.fields,
})

const PresentationProtocolRefSchema = Schema.Union([
  Schema.Struct({
    id: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.id),
    version: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.version),
  }),
  Schema.Struct({
    id: Schema.Literal(PRESENTATION_CELL_PROTOCOL_REF.id),
    version: Schema.Literal(PRESENTATION_CELL_PROTOCOL_REF.version),
  }),
])

const PresentationAuthoringCandidateBundleSchema = Schema.Struct({
  entry: PluginArtifactRelativePathSchema,
  contentBase64: Base64Schema,
  byteLength: PositiveIntegerSchema,
  contentFingerprint: GatewayContentAddressSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
})

const PresentationAuthoringCandidateWebBundleSchema = Schema.Struct({
  contributionId: IdentifierSchema,
  ...PresentationAuthoringCandidateBundleSchema.fields,
  securityProfileFingerprint: GatewayContentAddressSchema,
})

const PresentationAuthoringIntegrityEntrySchema = Schema.Struct({
  entry: PluginArtifactRelativePathSchema,
  byteLength: PositiveIntegerSchema,
  contentFingerprint: GatewayContentAddressSchema,
})

const CandidateDiagnosticSchema = Schema.Struct({
  code: IdentifierSchema,
  severity: Schema.Literals(["info", "warning"]),
  message: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4_096),
  ),
  path: Schema.optional(PluginArtifactRelativePathSchema),
  line: Schema.optional(PositiveIntegerSchema),
  column: Schema.optional(PositiveIntegerSchema),
})

const PresentationAuthoringCandidateBodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    PRESENTATION_AUTHORING_CANDIDATE_SCHEMA_VERSION,
  ),
  taskId: IdentifierSchema,
  sourceSnapshotFingerprint: GatewayContentAddressSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
  toolchainFingerprint: GatewayContentAddressSchema,
  executionProfileFingerprint: GatewayContentAddressSchema,
  executionReceiptFingerprint: GatewayContentAddressSchema,
  buildRequestFingerprint: GatewayContentAddressSchema,
  sourceDiff: Schema.Array(PresentationAuthoringSourceDiffSchema).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumSourceFiles),
  ),
  requestedAuthority: Schema.Array(
    PresentationAuthoringRequestedAuthoritySchema,
  ).check(
    Schema.isMaxLength(
      PRESENTATION_AUTHORING_BUILD_LIMITS.maximumRequestedAuthority,
    ),
  ),
  protocols: Schema.Array(PresentationProtocolRefSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(2),
  ),
  contributions: PreparedPresentationContributionSetSchema,
  hostBundle: PresentationAuthoringCandidateBundleSchema,
  webBundles: Schema.Array(PresentationAuthoringCandidateWebBundleSchema).check(
    Schema.isMaxLength(128),
  ),
  integrity: Schema.Array(PresentationAuthoringIntegrityEntrySchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(129),
  ),
  diagnostics: Schema.Array(CandidateDiagnosticSchema).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumDiagnostics),
  ),
})

export const PresentationAuthoringCandidateSchema = Schema.Struct({
  ...PresentationAuthoringCandidateBodySchema.fields,
  candidateFingerprint: GatewayContentAddressSchema,
})
export type PresentationAuthoringCandidate = Schema.Schema.Type<
  typeof PresentationAuthoringCandidateSchema
>

export type PresentationAuthoringBuildRequest = {
  readonly schemaVersion: typeof PRESENTATION_AUTHORING_BUILD_REQUEST_SCHEMA_VERSION
  readonly taskId: string
  readonly hostSourcePath: string
  readonly sources: ReadonlyArray<PresentationAuthoringSource>
  readonly definitions: ReadonlyArray<PresentationContributionDefinition>
  readonly allowedExternalImports: ReadonlyArray<PresentationAuthoringBuildImport>
  readonly dependencyFingerprint: `sha256:${string}`
  readonly toolchainFingerprint: `sha256:${string}`
  readonly executionProfileFingerprint: `sha256:${string}`
  readonly sourceSnapshotFingerprint: `sha256:${string}`
  readonly limits: typeof PRESENTATION_AUTHORING_BUILD_LIMITS
  readonly limitsFingerprint: `sha256:${string}`
  readonly requestFingerprint: `sha256:${string}`
}

export const PresentationAuthoringBuildResultSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    PRESENTATION_AUTHORING_BUILD_RESULT_SCHEMA_VERSION,
  ),
  requestFingerprint: GatewayContentAddressSchema,
  limitsFingerprint: GatewayContentAddressSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
  toolchainFingerprint: GatewayContentAddressSchema,
  executionProfileFingerprint: GatewayContentAddressSchema,
  executionReceiptFingerprint: GatewayContentAddressSchema,
  hostBundle: PresentationAuthoringBuildBundleSchema,
  webBundles: Schema.Array(PresentationAuthoringBuildWebBundleSchema).check(
    Schema.isMaxLength(128),
  ),
  diagnostics: Schema.Array(PresentationAuthoringDiagnosticSchema).check(
    Schema.isMaxLength(PRESENTATION_AUTHORING_BUILD_LIMITS.maximumDiagnostics),
  ),
})
export type PresentationAuthoringBuildResult = Schema.Schema.Type<
  typeof PresentationAuthoringBuildResultSchema
>

const PresentationAuthoringBoundaryValueSchema = Schema.Unknown
type PresentationAuthoringBoundaryValue = Schema.Schema.Type<
  typeof PresentationAuthoringBoundaryValueSchema
>

export type PresentationAuthoringBuildCellApi = {
  readonly build: (
    request: PresentationAuthoringBuildRequest,
  ) => Effect.Effect<
    PresentationAuthoringBoundaryValue,
    PresentationAuthoringError
  >
}

export class PresentationAuthoringBuildCell extends EffectContext.Service<
  PresentationAuthoringBuildCell,
  PresentationAuthoringBuildCellApi
>()("@outer/authoring/PresentationAuthoringBuildCell") {}

export class PresentationAuthoringError extends Data.TaggedError(
  "PresentationAuthoringError",
)<{
  readonly code:
    | "invalid_input"
    | "build_failed"
    | "invalid_build_result"
    | "boundary_violation"
    | "fingerprint_mismatch"
    | "invalid_candidate"
  readonly message: string
  readonly cause?: unknown
}> {}

export type BuildPresentationAuthoringCandidateInput = {
  readonly taskId: string
  readonly hostSourcePath: string
  readonly sources: ReadonlyArray<{
    readonly path: string
    readonly content: string
  }>
  readonly definitions: ReadonlyArray<PresentationContributionDefinition>
  readonly sourceDiff: ReadonlyArray<PresentationAuthoringSourceDiff>
  readonly requestedAuthority: ReadonlyArray<PresentationAuthoringRequestedAuthority>
  readonly allowedExternalImports: ReadonlyArray<PresentationAuthoringBuildImport>
  readonly dependencyFingerprint: `sha256:${string}`
  readonly toolchainFingerprint: `sha256:${string}`
  readonly executionProfileFingerprint: `sha256:${string}`
}

export const Presentation = Object.freeze({
  surface: (surface: PresentationSurfaceRef): PresentationSurfaceRef => surface,
  siblingCallable: (
    subject: Extract<
      PresentationSubjectDeclaration,
      { readonly kind: "sibling_callable" }
    >,
  ) => subject,
  subjectProtocol: (
    subject: Extract<
      PresentationSubjectDeclaration,
      { readonly kind: "subject_protocol" }
    >,
  ) => subject,
  projection: (schemaFingerprint: `sha256:${string}`) => ({
    schemaFingerprint,
  }),
  action: (action: PresentationActionDeclaration) => action,
  uiDocument: (
    definition: UiDocumentPresentationContributionDefinition,
  ): UiDocumentPresentationContributionDefinition => definition,
  frameBundle: (sourcePath: string) => ({ sourcePath }),
  cell: (
    definition: PresentationCellContributionDefinition,
  ): PresentationCellContributionDefinition => definition,
})

function fail(
  code: PresentationAuthoringError["code"],
  message: string,
  cause?: unknown,
) {
  return new PresentationAuthoringError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function presentationContentAddress(value: PresentationCanonicalValue) {
  return computePresentationContentAddress(value).pipe(
    Effect.mapError((cause) =>
      fail(
        "fingerprint_mismatch",
        "Presentation authoring fingerprint computation failed.",
        cause,
      ),
    ),
  )
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 32_768
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return globalThis.btoa(binary)
}

function decodeBase64(content: string) {
  return Effect.try({
    try: () => {
      const binary = globalThis.atob(content)
      return Uint8Array.from(binary, (character) => character.charCodeAt(0))
    },
    catch: (cause) =>
      fail(
        "invalid_input",
        "Authoring build content is not valid base64.",
        cause,
      ),
  })
}

function contentFingerprint(bytes: Uint8Array) {
  return Effect.tryPromise({
    try: async () => {
      const digestBytes = new Uint8Array(bytes.byteLength)
      digestBytes.set(bytes)
      const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        digestBytes.buffer,
      )
      return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")}` as const
    },
    catch: (cause) =>
      fail(
        "fingerprint_mismatch",
        "Authoring bundle content fingerprint could not be computed.",
        cause,
      ),
  })
}

function deepFreeze<A>(value: A): A {
  if (!value || typeof value !== "object" || Object.isFrozen(value))
    return value
  for (const nested of Object.values(value)) deepFreeze(nested)
  return Object.freeze(value)
}

function compareCanonical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalUnique<A>(
  values: ReadonlyArray<A>,
  key: (value: A) => string,
  label: string,
) {
  const sorted = [...values].sort((left, right) =>
    compareCanonical(key(left), key(right)),
  )
  const keys = sorted.map(key)
  return new Set(keys).size === keys.length
    ? Effect.succeed(sorted)
    : Effect.fail(
        fail(
          "invalid_input",
          `Presentation authoring ${label} must be unique.`,
        ),
      )
}

function decodeArray<A, I, R>(
  schema: Schema.Codec<A, I, R>,
  input: unknown,
  label: string,
) {
  return Schema.decodeUnknownEffect(
    schema,
    strictDecodeOptions,
  )(input).pipe(
    Effect.mapError((cause) =>
      fail(
        "invalid_input",
        `Presentation authoring ${label} is invalid.`,
        cause,
      ),
    ),
  )
}

function candidateProtocols(
  definitions: ReadonlyArray<PresentationContributionDefinition>,
) {
  const refs = definitions.map((definition) =>
    definition.variant === "ui_document"
      ? UI_DOCUMENT_PROTOCOL_REF
      : PRESENTATION_CELL_PROTOCOL_REF,
  )
  return [
    ...new Map(refs.map((ref) => [`${ref.id}:${ref.version}`, ref])).values(),
  ].sort((left, right) =>
    compareCanonical(
      `${left.id}:${left.version}`,
      `${right.id}:${right.version}`,
    ),
  )
}

function candidateProtocolsFromPrepared(
  contributions: PresentationAuthoringCandidate["contributions"],
) {
  return [
    ...new Map(
      contributions.map((contribution) => [
        `${contribution.protocol.ref.id}:${contribution.protocol.ref.version}`,
        contribution.protocol.ref,
      ]),
    ).values(),
  ].sort((left, right) =>
    compareCanonical(
      `${left.id}:${left.version}`,
      `${right.id}:${right.version}`,
    ),
  )
}

function diagnosticKey(diagnostic: PresentationAuthoringDiagnostic): string {
  return [
    diagnostic.path ?? "",
    String(diagnostic.line ?? 0).padStart(10, "0"),
    String(diagnostic.column ?? 0).padStart(10, "0"),
    diagnostic.severity,
    diagnostic.code,
    diagnostic.message,
  ].join("\0")
}

function exactJson(
  left: PresentationAuthoringBoundaryValue,
  right: PresentationAuthoringBoundaryValue,
): boolean {
  return canonicalPresentationJson(left) === canonicalPresentationJson(right)
}

function assertBuildBoundary(input: {
  readonly bundle: PresentationAuthoringBuildBundle
  readonly allowedImports: ReadonlyArray<PresentationAuthoringBuildImport>
  readonly requestedAuthority: ReadonlyArray<PresentationAuthoringRequestedAuthority>
  readonly web: boolean
}) {
  return Effect.gen(function* () {
    if (
      input.bundle.retainedImports.length > 0 ||
      input.bundle.runtimeSourcePaths.length > 0
    ) {
      return yield* Effect.fail(
        fail(
          "boundary_violation",
          "Authoring bundles cannot retain imports or runtime source paths.",
        ),
      )
    }
    const allowedImports = new Map(
      input.allowedImports.map((entry) => [entry.specifier, entry]),
    )
    for (const observed of input.bundle.observedExternalImports) {
      if (!exactJson(allowedImports.get(observed.specifier), observed)) {
        return yield* Effect.fail(
          fail(
            "boundary_violation",
            `Authoring bundle used undeclared or drifted import ${observed.specifier}.`,
          ),
        )
      }
    }
    if (input.web && input.bundle.requirements.length > 0) {
      return yield* Effect.fail(
        fail(
          "boundary_violation",
          "Presentation web bundles cannot request host authority.",
        ),
      )
    }
    const authority = new Set(
      input.requestedAuthority.map(
        (entry) => `${entry.kind}\0${entry.requirementFingerprint}`,
      ),
    )
    for (const requirement of input.bundle.requirements) {
      if (
        !authority.has(
          `${requirement.kind}\0${requirement.requirementFingerprint}`,
        )
      ) {
        return yield* Effect.fail(
          fail(
            "boundary_violation",
            `Authoring host bundle requirement ${requirement.kind} was not requested for review.`,
          ),
        )
      }
    }
    return undefined
  })
}

function decodedBundle(input: {
  readonly bundle: PresentationAuthoringBuildBundle
  readonly maximumBytes: number
  readonly errorCode: PresentationAuthoringError["code"]
}) {
  return Effect.gen(function* () {
    const bytes = yield* decodeBase64(input.bundle.contentBase64).pipe(
      Effect.mapError((error) =>
        fail(input.errorCode, error.message, error.cause),
      ),
    )
    if (bytes.byteLength < 1 || bytes.byteLength > input.maximumBytes) {
      return yield* Effect.fail(
        fail(
          input.errorCode,
          `Authoring bundle bytes must be between 1 and ${input.maximumBytes}.`,
        ),
      )
    }
    return { bytes, fingerprint: yield* contentFingerprint(bytes) }
  })
}

export function buildPresentationAuthoringCandidate(
  input: BuildPresentationAuthoringCandidateInput,
): Effect.Effect<
  PresentationAuthoringCandidate,
  PresentationAuthoringError,
  PresentationAuthoringBuildCell | Crypto.Crypto
> {
  return Effect.gen(function* () {
    const taskId = yield* decodeArray(IdentifierSchema, input.taskId, "Task ID")
    const hostSourcePath = yield* decodeArray(
      PluginArtifactRelativePathSchema,
      input.hostSourcePath,
      "host source path",
    )
    const decodedDefinitions = yield* Schema.decodeUnknownEffect(
      Schema.Array(PresentationContributionDefinitionSchema).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(128),
      ),
      strictDecodeOptions,
    )(input.definitions).pipe(
      Effect.mapError((cause) =>
        fail("invalid_input", "Presentation declarations are invalid.", cause),
      ),
    )
    const canonicalDefinitions = yield* canonicalUnique(
      decodedDefinitions,
      (definition) => definition.contributionId,
      "contribution IDs",
    )

    if (
      input.sources.length < 1 ||
      input.sources.length >
        PRESENTATION_AUTHORING_BUILD_LIMITS.maximumSourceFiles
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_input",
          "Presentation authoring source count is outside the build limits.",
        ),
      )
    }
    const sources = yield* Effect.forEach(input.sources, (source) =>
      Effect.gen(function* () {
        const path = yield* decodeArray(
          PluginArtifactRelativePathSchema,
          source.path,
          "source path",
        )
        const bytes = textEncoder.encode(source.content)
        return {
          path,
          contentBase64: encodeBase64(bytes),
          contentFingerprint: yield* contentFingerprint(bytes),
          byteLength: bytes.byteLength,
        }
      }),
    )
    const canonicalSources = yield* canonicalUnique(
      sources,
      (source) => source.path,
      "source paths",
    )
    const sourceBytes = canonicalSources.reduce(
      (total, source) => total + source.byteLength,
      0,
    )
    if (
      sourceBytes > PRESENTATION_AUTHORING_BUILD_LIMITS.maximumSourceBytes ||
      !canonicalSources.some((source) => source.path === hostSourcePath)
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_input",
          "Presentation authoring sources exceed the byte limit or omit the exact host entry.",
        ),
      )
    }
    for (const definition of canonicalDefinitions) {
      if (
        definition.variant === "presentation_cell" &&
        !canonicalSources.some(
          (source) => source.path === definition.webBundle.sourcePath,
        )
      ) {
        return yield* Effect.fail(
          fail(
            "invalid_input",
            `Presentation cell ${definition.contributionId} omits its exact web source.`,
          ),
        )
      }
    }

    const sourceDiff = yield* decodeArray(
      Schema.Array(PresentationAuthoringSourceDiffSchema).check(
        Schema.isMaxLength(
          PRESENTATION_AUTHORING_BUILD_LIMITS.maximumSourceFiles,
        ),
      ),
      input.sourceDiff,
      "source diff",
    ).pipe(
      Effect.flatMap((entries) =>
        canonicalUnique(entries, (entry) => entry.path, "source diff paths"),
      ),
    )
    if (
      sourceDiff.reduce(
        (total, entry) => total + textEncoder.encode(entry.patch).byteLength,
        0,
      ) > PRESENTATION_AUTHORING_BUILD_LIMITS.maximumDiffBytes
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_input",
          "Presentation authoring source diff exceeds its byte limit.",
        ),
      )
    }
    const sourceByPath = new Map(
      canonicalSources.map((source) => [source.path, source]),
    )
    for (const entry of sourceDiff) {
      const source = sourceByPath.get(entry.path)
      if (
        (entry.afterFingerprint === null && source) ||
        (entry.afterFingerprint !== null &&
          source?.contentFingerprint !== entry.afterFingerprint)
      ) {
        return yield* Effect.fail(
          fail(
            "fingerprint_mismatch",
            `Presentation authoring diff ${entry.path} does not match the source snapshot.`,
          ),
        )
      }
    }

    const requestedAuthority = yield* decodeArray(
      Schema.Array(PresentationAuthoringRequestedAuthoritySchema).check(
        Schema.isMaxLength(
          PRESENTATION_AUTHORING_BUILD_LIMITS.maximumRequestedAuthority,
        ),
      ),
      input.requestedAuthority,
      "requested authority",
    ).pipe(
      Effect.flatMap((entries) =>
        canonicalUnique(
          entries,
          (entry) => `${entry.kind}\0${entry.requirementFingerprint}`,
          "requested authority refs",
        ),
      ),
    )
    const allowedExternalImports = yield* decodeArray(
      Schema.Array(PresentationAuthoringBuildImportSchema).check(
        Schema.isMaxLength(
          PRESENTATION_AUTHORING_BUILD_LIMITS.maximumBuildImports,
        ),
      ),
      input.allowedExternalImports,
      "build imports",
    ).pipe(
      Effect.flatMap((entries) =>
        canonicalUnique(entries, (entry) => entry.specifier, "build imports"),
      ),
    )
    yield* decodeArray(
      Schema.Struct({
        dependencyFingerprint: GatewayContentAddressSchema,
        toolchainFingerprint: GatewayContentAddressSchema,
        executionProfileFingerprint: GatewayContentAddressSchema,
      }),
      {
        dependencyFingerprint: input.dependencyFingerprint,
        toolchainFingerprint: input.toolchainFingerprint,
        executionProfileFingerprint: input.executionProfileFingerprint,
      },
      "exact fingerprints",
    )
    const exactFingerprints = {
      dependencyFingerprint: input.dependencyFingerprint,
      toolchainFingerprint: input.toolchainFingerprint,
      executionProfileFingerprint: input.executionProfileFingerprint,
    }

    const sourceSnapshotFingerprint = yield* presentationContentAddress(
      canonicalSources.map(({ path, contentFingerprint }) => ({
        path,
        contentFingerprint,
      })),
    )
    const limitsFingerprint = yield* presentationContentAddress(
      PRESENTATION_AUTHORING_BUILD_LIMITS,
    )
    const requestBody = {
      schemaVersion: PRESENTATION_AUTHORING_BUILD_REQUEST_SCHEMA_VERSION,
      taskId,
      hostSourcePath,
      sources: canonicalSources.map(
        ({ path, contentBase64, contentFingerprint }) => ({
          path,
          contentBase64,
          contentFingerprint,
        }),
      ),
      definitions: canonicalDefinitions,
      allowedExternalImports,
      ...exactFingerprints,
      sourceSnapshotFingerprint,
      limits: PRESENTATION_AUTHORING_BUILD_LIMITS,
      limitsFingerprint,
    }
    const request: PresentationAuthoringBuildRequest = deepFreeze({
      ...requestBody,
      requestFingerprint: yield* presentationContentAddress(requestBody),
    })
    const buildCell = yield* PresentationAuthoringBuildCell
    const rawResult = yield* buildCell
      .build(request)
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof PresentationAuthoringError
            ? cause
            : fail(
                "build_failed",
                "Presentation authoring build cell failed.",
                cause,
              ),
        ),
      )
    const result = yield* Schema.decodeUnknownEffect(
      PresentationAuthoringBuildResultSchema,
      strictDecodeOptions,
    )(rawResult).pipe(
      Effect.mapError((cause) =>
        fail(
          "invalid_build_result",
          "Presentation authoring build result is invalid.",
          cause,
        ),
      ),
    )
    if (
      result.requestFingerprint !== request.requestFingerprint ||
      result.limitsFingerprint !== request.limitsFingerprint ||
      result.dependencyFingerprint !== request.dependencyFingerprint ||
      result.toolchainFingerprint !== request.toolchainFingerprint ||
      result.executionProfileFingerprint !== request.executionProfileFingerprint
    ) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation authoring build result drifted from its exact request or build environment.",
        ),
      )
    }
    if (
      result.diagnostics.some((diagnostic) => diagnostic.severity === "error")
    ) {
      return yield* Effect.fail(
        fail(
          "build_failed",
          "Presentation authoring build returned error diagnostics.",
        ),
      )
    }
    if (
      result.diagnostics.reduce(
        (total, diagnostic) =>
          total + textEncoder.encode(diagnostic.message).byteLength,
        0,
      ) > PRESENTATION_AUTHORING_BUILD_LIMITS.maximumDiagnosticBytes
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_build_result",
          "Presentation authoring diagnostics exceed the byte limit.",
        ),
      )
    }
    const diagnostics = yield* canonicalUnique(
      result.diagnostics,
      diagnosticKey,
      "diagnostics",
    )

    if (result.hostBundle.entry !== PRESENTATION_HOST_BUNDLE_ENTRY) {
      return yield* Effect.fail(
        fail(
          "boundary_violation",
          "Presentation host output must use the exact installed artifact entry.",
        ),
      )
    }
    yield* assertBuildBoundary({
      bundle: result.hostBundle,
      allowedImports: request.allowedExternalImports,
      requestedAuthority,
      web: false,
    })
    const hostContent = yield* decodedBundle({
      bundle: result.hostBundle,
      maximumBytes: PRESENTATION_AUTHORING_BUILD_LIMITS.maximumHostBundleBytes,
      errorCode: "invalid_build_result",
    })

    const expectedCells = canonicalDefinitions.filter(
      (definition) => definition.variant === "presentation_cell",
    )
    const webBundles = yield* canonicalUnique(
      result.webBundles,
      (bundle) => bundle.contributionId,
      "web bundle contribution IDs",
    )
    if (
      webBundles.length !== expectedCells.length ||
      !expectedCells.every((definition, index) => {
        const bundle = webBundles[index]
        return (
          bundle?.contributionId === definition.contributionId &&
          bundle.entry ===
            presentationCellBundleEntry(definition.contributionId)
        )
      })
    ) {
      return yield* Effect.fail(
        fail(
          "boundary_violation",
          "Presentation authoring web outputs do not exactly match declared cell contributions.",
        ),
      )
    }
    const candidateWebBundles = yield* Effect.forEach(webBundles, (bundle) =>
      Effect.gen(function* () {
        yield* assertBuildBoundary({
          bundle,
          allowedImports: request.allowedExternalImports,
          requestedAuthority,
          web: true,
        })
        const content = yield* decodedBundle({
          bundle,
          maximumBytes:
            PRESENTATION_AUTHORING_BUILD_LIMITS.maximumWebBundleBytes,
          errorCode: "invalid_build_result",
        })
        return {
          contributionId: bundle.contributionId,
          entry: bundle.entry,
          contentBase64: bundle.contentBase64,
          byteLength: content.bytes.byteLength,
          contentFingerprint: content.fingerprint,
          dependencyFingerprint: request.dependencyFingerprint,
          securityProfileFingerprint: yield* presentationContentAddress(
            PRESENTATION_CELL_SECURITY_PROFILE,
          ),
        }
      }),
    )
    const hostBundle = {
      entry: result.hostBundle.entry,
      contentBase64: result.hostBundle.contentBase64,
      byteLength: hostContent.bytes.byteLength,
      contentFingerprint: hostContent.fingerprint,
      dependencyFingerprint: request.dependencyFingerprint,
    }
    const webByContribution = new Map(
      candidateWebBundles.map((bundle) => [bundle.contributionId, bundle]),
    )
    const contributions = yield* Effect.forEach(
      canonicalDefinitions,
      (definition) =>
        Effect.gen(function* () {
          const webBundle =
            definition.variant === "presentation_cell"
              ? webByContribution.get(definition.contributionId)
              : undefined
          if (definition.variant === "presentation_cell" && !webBundle) {
            return yield* Effect.fail(
              fail(
                "invalid_build_result",
                `Missing web bundle ${definition.contributionId}.`,
              ),
            )
          }
          return yield* preparePresentationContribution({
            definition,
            host: {
              entry: hostBundle.entry,
              contentFingerprint: hostBundle.contentFingerprint,
              dependencyFingerprint: hostBundle.dependencyFingerprint,
            },
            ...(definition.variant === "presentation_cell"
              ? {
                  webBundle: {
                    entry: webBundle!.entry,
                    contentFingerprint: webBundle!.contentFingerprint,
                    dependencyFingerprint: webBundle!.dependencyFingerprint,
                  },
                }
              : {}),
          }).pipe(
            Effect.mapError((cause) =>
              fail(
                "invalid_candidate",
                `Presentation contribution ${definition.contributionId} failed installed-shape preparation.`,
                cause,
              ),
            ),
          )
        }),
    )
    const validatedContributions =
      yield* validatePreparedPresentationContributionSet(contributions).pipe(
        Effect.mapError((cause) =>
          fail(
            "invalid_candidate",
            "Presentation candidate contributions fail installed admission shape.",
            cause,
          ),
        ),
      )
    const integrity = [hostBundle, ...candidateWebBundles]
      .map(({ entry, byteLength, contentFingerprint }) => ({
        entry,
        byteLength,
        contentFingerprint,
      }))
      .sort((left, right) => compareCanonical(left.entry, right.entry))
    const candidateBody = {
      schemaVersion: PRESENTATION_AUTHORING_CANDIDATE_SCHEMA_VERSION,
      taskId,
      sourceSnapshotFingerprint,
      dependencyFingerprint: request.dependencyFingerprint,
      toolchainFingerprint: request.toolchainFingerprint,
      executionProfileFingerprint: request.executionProfileFingerprint,
      executionReceiptFingerprint: result.executionReceiptFingerprint,
      buildRequestFingerprint: request.requestFingerprint,
      sourceDiff,
      requestedAuthority,
      protocols: candidateProtocols(canonicalDefinitions),
      contributions: validatedContributions,
      hostBundle,
      webBundles: candidateWebBundles,
      integrity,
      diagnostics,
    }
    const candidate = yield* Schema.decodeUnknownEffect(
      PresentationAuthoringCandidateSchema,
      strictDecodeOptions,
    )({
      ...candidateBody,
      candidateFingerprint: yield* presentationContentAddress(candidateBody),
    }).pipe(
      Effect.mapError((cause) =>
        fail(
          "invalid_candidate",
          "Presentation authoring candidate is invalid.",
          cause,
        ),
      ),
    )
    return deepFreeze(candidate)
  })
}

export function validatePresentationAuthoringCandidate(input: unknown) {
  return Effect.gen(function* () {
    const candidate = yield* Schema.decodeUnknownEffect(
      PresentationAuthoringCandidateSchema,
      strictDecodeOptions,
    )(input).pipe(
      Effect.mapError((cause) =>
        fail(
          "invalid_candidate",
          "Presentation authoring candidate is malformed.",
          cause,
        ),
      ),
    )
    const { candidateFingerprint, ...body } = candidate
    if (candidateFingerprint !== (yield* presentationContentAddress(body))) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation candidate fingerprint does not match its exact members.",
        ),
      )
    }
    const contributions = yield* validatePreparedPresentationContributionSet(
      candidate.contributions,
    ).pipe(
      Effect.mapError((cause) =>
        fail(
          "invalid_candidate",
          "Presentation candidate contributions are not admissible installed shapes.",
          cause,
        ),
      ),
    )
    const canonicalSourceDiff = [...candidate.sourceDiff].sort((left, right) =>
      compareCanonical(left.path, right.path),
    )
    const canonicalAuthority = [...candidate.requestedAuthority].sort(
      (left, right) =>
        compareCanonical(
          `${left.kind}\0${left.requirementFingerprint}`,
          `${right.kind}\0${right.requirementFingerprint}`,
        ),
    )
    const canonicalWebBundles = [...candidate.webBundles].sort((left, right) =>
      compareCanonical(left.contributionId, right.contributionId),
    )
    const canonicalDiagnostics = [...candidate.diagnostics].sort(
      (left, right) =>
        compareCanonical(diagnosticKey(left), diagnosticKey(right)),
    )
    if (
      !exactJson(candidate.sourceDiff, canonicalSourceDiff) ||
      !exactJson(candidate.requestedAuthority, canonicalAuthority) ||
      !exactJson(candidate.webBundles, canonicalWebBundles) ||
      !exactJson(candidate.diagnostics, canonicalDiagnostics) ||
      new Set(candidate.sourceDiff.map(({ path }) => path)).size !==
        candidate.sourceDiff.length ||
      new Set(
        candidate.requestedAuthority.map(
          ({ kind, requirementFingerprint }) =>
            `${kind}\0${requirementFingerprint}`,
        ),
      ).size !== candidate.requestedAuthority.length ||
      new Set(candidate.webBundles.map(({ contributionId }) => contributionId))
        .size !== candidate.webBundles.length ||
      new Set(candidate.diagnostics.map(diagnosticKey)).size !==
        candidate.diagnostics.length
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_candidate",
          "Presentation candidate arrays must be unique and canonically ordered.",
        ),
      )
    }
    if (
      !exactJson(
        candidate.protocols,
        candidateProtocolsFromPrepared(contributions),
      )
    ) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation candidate protocol refs drifted from its contributions.",
        ),
      )
    }
    const hostBytes = yield* decodeBase64(candidate.hostBundle.contentBase64)
    if (
      hostBytes.byteLength !== candidate.hostBundle.byteLength ||
      (yield* contentFingerprint(hostBytes)) !==
        candidate.hostBundle.contentFingerprint
    ) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation candidate host bundle bytes do not match their fingerprint.",
        ),
      )
    }
    const webByContribution = new Map(
      candidate.webBundles.map((bundle) => [bundle.contributionId, bundle]),
    )
    const securityProfileFingerprint = yield* presentationContentAddress(
      PRESENTATION_CELL_SECURITY_PROFILE,
    )
    if (
      candidate.hostBundle.dependencyFingerprint !==
        candidate.dependencyFingerprint ||
      candidate.webBundles.some(
        ({ dependencyFingerprint }) =>
          dependencyFingerprint !== candidate.dependencyFingerprint,
      )
    ) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation candidate bundles drifted from the exact dependency fingerprint.",
        ),
      )
    }
    for (const contribution of contributions) {
      if (
        contribution.host.entry !== candidate.hostBundle.entry ||
        contribution.host.contentFingerprint !==
          candidate.hostBundle.contentFingerprint ||
        contribution.host.dependencyFingerprint !==
          candidate.hostBundle.dependencyFingerprint
      ) {
        return yield* Effect.fail(
          fail(
            "fingerprint_mismatch",
            "Presentation candidate host member drifted from its prepared contribution.",
          ),
        )
      }
      if (contribution.variant === "presentation_cell") {
        const bundle = webByContribution.get(contribution.contributionId)
        if (!bundle) {
          return yield* Effect.fail(
            fail(
              "invalid_candidate",
              `Presentation candidate lacks web bundle ${contribution.contributionId}.`,
            ),
          )
        }
        const bytes = yield* decodeBase64(bundle.contentBase64)
        if (
          bundle.byteLength !== bytes.byteLength ||
          bundle.contentFingerprint !== (yield* contentFingerprint(bytes)) ||
          bundle.securityProfileFingerprint !== securityProfileFingerprint ||
          contribution.webBundle.entry !== bundle.entry ||
          contribution.webBundle.contentFingerprint !==
            bundle.contentFingerprint ||
          contribution.webBundle.dependencyFingerprint !==
            bundle.dependencyFingerprint
        ) {
          return yield* Effect.fail(
            fail(
              "fingerprint_mismatch",
              `Presentation candidate web bundle ${contribution.contributionId} drifted from its prepared contribution.`,
            ),
          )
        }
      }
    }
    if (
      candidate.webBundles.length !==
      contributions.filter(
        (contribution) => contribution.variant === "presentation_cell",
      ).length
    ) {
      return yield* Effect.fail(
        fail(
          "invalid_candidate",
          "Presentation candidate contains an undeclared web bundle.",
        ),
      )
    }
    const integrity = [candidate.hostBundle, ...candidate.webBundles]
      .map(({ entry, byteLength, contentFingerprint }) => ({
        entry,
        byteLength,
        contentFingerprint,
      }))
      .sort((left, right) => compareCanonical(left.entry, right.entry))
    if (!exactJson(candidate.integrity, integrity)) {
      return yield* Effect.fail(
        fail(
          "fingerprint_mismatch",
          "Presentation candidate integrity does not match its exact bundles.",
        ),
      )
    }
    return deepFreeze(candidate)
  })
}
