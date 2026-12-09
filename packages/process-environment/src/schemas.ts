import type * as Brand from "effect/Brand"
import * as Schema from "effect/Schema"

export const RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION =
  "runtime-executable-environment-projection.v1" as const
const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
export const RuntimeExecutableEnvironmentProjectionClassSchema =
  Schema.Literals([
    "kernel_service",
    "managed_app",
    "mcp",
    "sidecar",
    "supervisor",
    "confinement_provider_host",
    "isolated_cell",
    "ambient_login_shell_bootstrap",
  ])
export type RuntimeExecutableEnvironmentProjectionClass = Schema.Schema.Type<
  typeof RuntimeExecutableEnvironmentProjectionClassSchema
>

export const RuntimeExecutableEnvironmentEntrySchema = Schema.Struct({
  /**
   * Upper-case names plus the exact lower-case proxy names curl and Git read
   * (`https_proxy`, `http_proxy`, `no_proxy`) for the cell egress broker.
   */
  name: Schema.String.check(
    Schema.isPattern(
      /^(?:[A-Z][A-Z0-9_]*|BUN_JSC_forceMiniVMMode|https_proxy|http_proxy|no_proxy)$/u,
    ),
  ),
  value: Schema.String,
  source: Schema.Literals(["managed_platform", "launch_declaration"]),
  provenance: NonEmptyStringSchema,
  /** `secret` marks launch-bound proxy credentials that must never be logged. */
  redaction: Schema.Literals(["public", "path", "identity", "secret"]),
})

export const RuntimeExecutableEnvironmentProjectionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    RUNTIME_EXECUTABLE_ENVIRONMENT_PROJECTION_SCHEMA_VERSION,
  ),
  projectionId: NonEmptyStringSchema,
  projectionClass: RuntimeExecutableEnvironmentProjectionClassSchema,
  entries: Schema.Array(RuntimeExecutableEnvironmentEntrySchema).check(
    Schema.makeFilter((entries) =>
      entries.every(
        (entry, index) => index === 0 || entries[index - 1]!.name < entry.name,
      )
        ? undefined
        : "Environment projection entries must be unique and sorted by name.",
    ),
  ),
  digest: Sha256ContentAddressSchema,
})
export type RuntimeExecutableEnvironmentProjectionData = Schema.Schema.Type<
  typeof RuntimeExecutableEnvironmentProjectionSchema
>
export type RuntimeExecutableEnvironmentProjection =
  RuntimeExecutableEnvironmentProjectionData &
    Brand.Brand<"RuntimeExecutableEnvironmentProjection">
