import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema } from "effect"
import { Digest, Id, Path } from "#space-resources/common.js"

const field = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/u),
  Schema.makeFilter((key) =>
    key === "__proto__" || key === "prototype" || key === "constructor"
      ? "Invalid tool field."
      : undefined,
  ),
)

const file = Schema.Struct({
  direction: Schema.Literals(["input", "output"]),
  key: Path,
})
export const JobToolFilesSchema = Schema.Record(field, file).check(
  Schema.makeFilter((files) => {
    const keys = Object.values(files).map(({ key }) => key)
    if (keys.length > 128 || new Set(keys).size !== keys.length)
      return "Each tool file needs a distinct workspace key."
    return undefined
  }),
)

export const JobToolFileMarkerSchema = Schema.Struct({
  $outerFile: file,
})

export const JobToolProviderRefSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.resource-ref.v1"),
  kind: Schema.Literals(["service", "app_place"]),
  owner: OwnerPrincipalRefSchema,
  providerId: Id,
  id: Id,
})

export const JobToolWorkloadSchema = Schema.Struct({
  kind: Schema.Literal("tool"),
  tool: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  catalogFingerprint: Digest,
  provider: Schema.optionalKey(JobToolProviderRefSchema),
  input: Schema.JsonObject.check(
    Schema.makeFilter((input) =>
      new TextEncoder().encode(canonicalJson(input)).length > 65536
        ? "A distributed tool accepts up to 64 KiB of arguments."
        : undefined,
    ),
  ),
})
export type JobToolWorkload = typeof JobToolWorkloadSchema.Type

export function containsJobFileMarker(value: Schema.Json): boolean {
  if (value === null || typeof value !== "object") return false
  if (Object.hasOwn(value, "$outerFile")) return true
  return Object.values(value).some(containsJobFileMarker)
}

const validMarker = Schema.is(JobToolFileMarkerSchema)

export function checkToolFiles(
  input: JobToolWorkload["input"],
  inputs: ReadonlySet<string>,
  outputs: ReadonlySet<string>,
  files?: typeof JobToolFilesSchema.Type,
) {
  if (Object.hasOwn(input, "$outerFile")) return "Unexpected file marker."
  const unclaimed = new Set([...inputs, ...outputs])
  for (const [field, value] of Object.entries(input)) {
    const file = files && Object.hasOwn(files, field) ? files[field] : undefined
    if (!validMarker(value)) {
      if (file || containsJobFileMarker(value))
        return "Unexpected tool file reference."
      continue
    }
    const marker = value.$outerFile
    if (
      Object.keys(value).length !== 1 ||
      Object.keys(marker).length !== 2 ||
      (files &&
        (marker.direction !== file?.direction || marker.key !== file.key)) ||
      !(marker.direction === "input" ? inputs : outputs).has(marker.key) ||
      !unclaimed.delete(marker.key)
    )
      return "Tool file does not match its declared field, direction and key."
  }
  return unclaimed.size ? "Unreferenced tool file." : undefined
}
