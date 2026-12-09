import { Schema } from "effect"

const EvidenceNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const WorkspaceWitnessNonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
export const WORKSPACE_WITNESS_PATH_MAX_LENGTH = 4_096

export const WorkspaceWitnessContentAddressSchema =
  EvidenceNonEmptyStringSchema.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u))
export const WorkspaceWitnessLogicalPathSchema =
  EvidenceNonEmptyStringSchema.check(
    Schema.isMaxLength(WORKSPACE_WITNESS_PATH_MAX_LENGTH),
    Schema.makeFilter((logicalPath) => {
      if (
        logicalPath.startsWith("/") ||
        /^[A-Za-z]:[\\/]/u.test(logicalPath) ||
        logicalPath.endsWith("/") ||
        logicalPath.includes("\\") ||
        logicalPath.includes("\0")
      ) {
        return "A workspace-witness path must be a normalized relative POSIX path."
      }
      const segments = logicalPath.split("/")
      return segments.some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === "..",
      )
        ? "A workspace-witness path cannot contain empty, dot, or traversal segments."
        : undefined
    }),
  )

export const WorkspaceWitnessEntryKindSchema = Schema.Literals([
  "file",
  "directory",
  "symlink",
])
export const WorkspaceWitnessManifestEntrySchema = Schema.Struct({
  logicalPath: WorkspaceWitnessLogicalPathSchema,
  kind: WorkspaceWitnessEntryKindSchema,
  mode: WorkspaceWitnessNonNegativeIntegerSchema,
  byteLength: WorkspaceWitnessNonNegativeIntegerSchema,
  contentDigest: Schema.NullOr(WorkspaceWitnessContentAddressSchema),
})
export type WorkspaceWitnessManifestEntry = Schema.Schema.Type<
  typeof WorkspaceWitnessManifestEntrySchema
>
