import { PREPARED_SKILL_MAX_DOCUMENT_BYTES } from "@outer/gate/contracts/prepared-skill"
import { Effect, Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096),
)
const SkillIdSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/),
)
export const DeclarativeBundleBoundaryRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type DeclarativeBundleBoundaryRecord = Schema.Schema.Type<
  typeof DeclarativeBundleBoundaryRecordSchema
>

export const DeclarativeSkillManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: Schema.Literal("skill"),
  id: SkillIdSchema,
  displayName: NonEmptyStringSchema.check(Schema.isMaxLength(256)),
  description: Schema.NullOr(NonEmptyStringSchema),
  version: NonEmptyStringSchema.check(Schema.isMaxLength(128)),
  tags: Schema.optional(
    Schema.Array(NonEmptyStringSchema.check(Schema.isMaxLength(64))).check(
      Schema.isMaxLength(64),
    ),
  ),
  image: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  metadata: Schema.optional(DeclarativeBundleBoundaryRecordSchema),
})

export const SkillFrontmatterSchema = Schema.Struct({
  name: SkillIdSchema,
  description: NonEmptyStringSchema,
  "disable-model-invocation": Schema.optional(Schema.Boolean),
})

export const DeclarativeBundleIntegritySchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  algorithm: Schema.Literal("sha256"),
  artifactFingerprint: NonEmptyStringSchema,
  files: Schema.Record(NonEmptyStringSchema, NonEmptyStringSchema),
  manifestHash: NonEmptyStringSchema,
  bundleHash: NonEmptyStringSchema,
  signature: Schema.optional(
    Schema.NullOr(DeclarativeBundleBoundaryRecordSchema),
  ),
  publisher: Schema.optional(
    Schema.NullOr(DeclarativeBundleBoundaryRecordSchema),
  ),
  build: Schema.optional(DeclarativeBundleBoundaryRecordSchema),
})

export type DeclarativeSkillManifest = Schema.Schema.Type<
  typeof DeclarativeSkillManifestSchema
>
export type SkillFrontmatter = Schema.Schema.Type<typeof SkillFrontmatterSchema>
export type DeclarativeBundleIntegrity = Schema.Schema.Type<
  typeof DeclarativeBundleIntegritySchema
>

export function parseDeclarativeSkillFrontmatter(source: string) {
  return Effect.gen(function* () {
    if (
      new TextEncoder().encode(source).byteLength >
      PREPARED_SKILL_MAX_DOCUMENT_BYTES
    ) {
      return yield* Effect.fail(
        new Error("SKILL.md exceeds the prepared document byte limit."),
      )
    }
    const normalized = source.replace(/\r\n/g, "\n")
    if (!normalized.startsWith("---\n")) {
      return yield* Effect.fail(
        new Error("SKILL.md must start with YAML frontmatter."),
      )
    }
    const closingIndex = normalized.indexOf("\n---\n", 4)
    if (closingIndex < 0) {
      return yield* Effect.fail(
        new Error("SKILL.md frontmatter must end with a closing marker."),
      )
    }
    const frontmatter = normalized.slice(4, closingIndex)
    const values: Record<string, string | boolean> = {}
    for (const line of frontmatter.split("\n")) {
      if (!line.trim()) continue
      const separatorIndex = line.indexOf(":")
      if (separatorIndex < 1) {
        return yield* Effect.fail(
          new Error("Invalid SKILL.md frontmatter line."),
        )
      }
      const key = line.slice(0, separatorIndex).trim()
      if (key in values) {
        return yield* Effect.fail(
          new Error(`Duplicate SKILL.md frontmatter key "${key}".`),
        )
      }
      const rawValue = line
        .slice(separatorIndex + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "")
      if (key === "disable-model-invocation") {
        if (rawValue !== "true" && rawValue !== "false") {
          return yield* Effect.fail(
            new Error(
              "SKILL.md disable-model-invocation must be true or false.",
            ),
          )
        }
        values[key] = rawValue === "true"
      } else {
        values[key] = rawValue
      }
    }
    return yield* Schema.decodeUnknownEffect(SkillFrontmatterSchema, {
      onExcessProperty: "error",
    })(values).pipe(
      Effect.mapError(
        (error) =>
          new Error(
            `Invalid SKILL.md frontmatter: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
      ),
    )
  })
}
