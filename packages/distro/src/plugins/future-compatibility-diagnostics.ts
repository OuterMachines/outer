import {
  requiresNewerOuterDiagnostic,
  type SpaceCompileDiagnostic,
} from "@outer/gate"
import { Effect, Option, Predicate, Schema } from "effect"

const PLUGIN_ARTIFACT_MANIFEST_SCHEMA_VERSION = 4

const CompatibilityTextSchema = Schema.NullOr(
  Schema.Trim.check(Schema.isMinLength(1)),
).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
const CompatibilityVersionSchema = Schema.NullOr(
  Schema.Union([Schema.Number, Schema.String]),
).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
const CompatibilityKindSchema = Schema.NullOr(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.some(null))),
)
const CompatibilityEngineSchema = Schema.NullOr(
  Schema.Struct({ outer: Schema.optional(CompatibilityTextSchema) }),
).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
const CompatibilityDocumentSchema = Schema.Struct({
  id: Schema.optional(CompatibilityTextSchema),
  kind: Schema.optional(CompatibilityKindSchema),
  schemaVersion: Schema.optional(CompatibilityVersionSchema),
  engine: Schema.optional(CompatibilityEngineSchema),
})
type CompatibilityDocument = Schema.Schema.Type<
  typeof CompatibilityDocumentSchema
>
type CompatibilityDetails = NonNullable<SpaceCompileDiagnostic["details"]>

function outerEngineVersion() {
  return process.env.OUTER_ENGINE_VERSION?.trim() || "1.0.0"
}

function majorVersion(value: string): number | null {
  const match = /^(0|[1-9]\d*)\./.exec(value.trim())
  return match ? Number.parseInt(match[1] ?? "", 10) : null
}

function caretRangeMajor(value: string): number | null {
  const match = /^\^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(
    value.trim(),
  )
  return match ? Number.parseInt(match[1] ?? "", 10) : null
}

function schemaVersionDiagnostic(input: {
  readonly document: CompatibilityDocument
  readonly supportedVersion: number | string
  readonly subject: string
  readonly path: string
  readonly details?: CompatibilityDetails
}): SpaceCompileDiagnostic | null {
  const version = input.document.schemaVersion
  const receivedVersion =
    Predicate.isNumber(version) || Predicate.isString(version) ? version : null
  const requiresNewer = Predicate.isNumber(input.supportedVersion)
    ? Predicate.isNumber(version) &&
      Number.isInteger(version) &&
      version > input.supportedVersion
    : Predicate.isString(version) &&
      version !== input.supportedVersion &&
      (() => {
        const received = /^(.*)\.v(\d+)$/.exec(version)
        const supported = /^(.*)\.v(\d+)$/.exec(input.supportedVersion)
        return (
          received !== null &&
          supported !== null &&
          received[1] === supported[1] &&
          Number.parseInt(received[2] ?? "", 10) >
            Number.parseInt(supported[2] ?? "", 10)
        )
      })()
  if (!requiresNewer || receivedVersion === null) return null
  return requiresNewerOuterDiagnostic({
    subject: input.subject,
    field: "schemaVersion",
    receivedVersion,
    supportedVersion: input.supportedVersion,
    path: input.path,
    message: `${input.subject} schemaVersion ${receivedVersion} requires a newer Outer.`,
    details: input.details,
  })
}

function engineOuterDiagnostic(input: {
  readonly document: CompatibilityDocument
  readonly subject: string
  readonly path: string
  readonly details?: CompatibilityDetails
}): SpaceCompileDiagnostic | null {
  const range = input.document.engine?.outer
  if (!range) return null
  const requiredMajor = caretRangeMajor(range)
  const supportedVersion = outerEngineVersion()
  const supportedMajor = majorVersion(supportedVersion)
  if (requiredMajor === null || supportedMajor === null) {
    return null
  }
  if (requiredMajor === supportedMajor) return null
  if (requiredMajor < supportedMajor) {
    return {
      severity: "error",
      code: "space_requirement.unsatisfied",
      path: input.path,
      message: `${input.subject} engine.outer ${range} is incompatible with Outer ${supportedVersion}.`,
      details: {
        reason: "incompatible_outer_engine",
        subject: input.subject,
        field: "engine.outer",
        receivedVersion: range,
        supportedVersion,
        requiredMajor,
        supportedMajor,
        ...input.details,
      },
    }
  }
  return requiresNewerOuterDiagnostic({
    subject: input.subject,
    field: "engine.outer",
    receivedVersion: range,
    supportedVersion,
    path: input.path,
    message: `${input.subject} engine.outer ${range} requires a newer Outer.`,
    details: input.details,
  })
}

export class FutureCompatibilityDiagnosticError extends Error {
  readonly diagnostics: ReadonlyArray<SpaceCompileDiagnostic>

  constructor(diagnostics: ReadonlyArray<SpaceCompileDiagnostic>) {
    super(diagnostics[0]?.message ?? "Installable requires a newer Outer.")
    this.name = "FutureCompatibilityDiagnosticError"
    this.diagnostics = diagnostics
  }
}

export function pluginArtifactManifestFutureCompatibilityDiagnostics(
  value: unknown,
  input: {
    readonly path?: string
    readonly subject?: string
    readonly details?: CompatibilityDetails
  } = {},
): ReadonlyArray<SpaceCompileDiagnostic> {
  const document = Option.getOrNull(
    Schema.decodeUnknownOption(CompatibilityDocumentSchema)(value),
  )
  if (!document) return []
  const subject = input.subject ?? "plugin_artifact_manifest"
  return [
    schemaVersionDiagnostic({
      document,
      supportedVersion: PLUGIN_ARTIFACT_MANIFEST_SCHEMA_VERSION,
      subject,
      path: input.path ? `${input.path}.schemaVersion` : "schemaVersion",
      details: input.details,
    }),
    engineOuterDiagnostic({
      document,
      subject,
      path: input.path ? `${input.path}.engine.outer` : "engine.outer",
      details: input.details,
    }),
  ].filter((diagnostic): diagnostic is SpaceCompileDiagnostic =>
    Boolean(diagnostic),
  )
}
