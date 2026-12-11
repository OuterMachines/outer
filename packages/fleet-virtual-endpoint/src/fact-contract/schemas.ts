import { Schema } from "effect"

export const FVE_FACT_FAMILY_REGISTRY_VERSION =
  "outer.fact-family-registry.v1" as const

export const FactStorageClassStampSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("signed_fact"),
    scope: Schema.Literals(["context", "space"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("content_addressed_blob"),
    scope: Schema.Literal("space"),
  }),
  Schema.Struct({ kind: Schema.Literal("deterministic_projection_index") }),
  Schema.Struct({
    kind: Schema.Literal("computer_local_operational_authority"),
  }),
  Schema.Struct({ kind: Schema.Literal("secret_custody_material") }),
  Schema.Struct({ kind: Schema.Literal("cache_telemetry") }),
  Schema.Struct({ kind: Schema.Literal("idempotent_seatless_fact") }),
])
export type FactStorageClassStamp = Schema.Schema.Type<
  typeof FactStorageClassStampSchema
>

export const RegisteredFactKindSchema = Schema.Literals(["task_place"])
export type RegisteredFactKind = Schema.Schema.Type<
  typeof RegisteredFactKindSchema
>

export const RegisteredFactFamilySchema = Schema.Struct({
  recordKind: RegisteredFactKindSchema,
  storageClass: FactStorageClassStampSchema,
})
export type RegisteredFactFamily = Schema.Schema.Type<
  typeof RegisteredFactFamilySchema
>

const REGISTERED_FACT_KIND_COUNT = RegisteredFactKindSchema.literals.length

export const RegisteredFactFamilyRegistrySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FVE_FACT_FAMILY_REGISTRY_VERSION),
  families: Schema.Array(RegisteredFactFamilySchema).check(
    Schema.isMinLength(REGISTERED_FACT_KIND_COUNT),
    Schema.isMaxLength(REGISTERED_FACT_KIND_COUNT),
    Schema.makeFilter((families) => {
      const recordKinds = families.map(({ recordKind }) => recordKind)
      return new Set(recordKinds).size === recordKinds.length
        ? undefined
        : "Registered fact kinds must be unique."
    }),
  ),
})
export type RegisteredFactFamilyRegistry = Schema.Schema.Type<
  typeof RegisteredFactFamilyRegistrySchema
>

export class FactContractError extends Schema.TaggedError<FactContractError>()(
  "FactContractError",
  {
    code: Schema.Literals([
      "invalid_fact_family_registry",
      "storage_class_mismatch",
      "unregistered_fact_kind",
    ]),
    message: Schema.String,
    recordKind: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}
