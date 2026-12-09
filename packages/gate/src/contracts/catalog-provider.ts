import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

/**
 * Host-observed lifecycle facts retained by normalized capability catalogs.
 *
 * These fields are deliberately separate from plugin capability declarations:
 * a manifest can describe compatibility, but only the host can state whether
 * the prepared provider is enabled and available for selection.
 */
export const CatalogProviderLifecycleSchema = Schema.Struct({
  activationEvents: Schema.Array(NonEmptyStringSchema),
  scope: NonEmptyStringSchema,
  enabled: Schema.Boolean,
  availability: Schema.Literals(["available", "unavailable", "disabled"]),
  health: Schema.Literals(["healthy", "degraded", "unhealthy", "unknown"]),
  runtimeOrigin: Schema.Literals(["host", "prepared_plugin"]),
  trustTier: Schema.Literals(["host", "integrity_pinned"]),
  spaceBindings: Schema.Array(NonEmptyStringSchema),
  reason: Schema.optional(NonEmptyStringSchema),
}).check(
  Schema.makeFilter((lifecycle) =>
    lifecycle.enabled && lifecycle.availability === "disabled"
      ? "An enabled catalog provider cannot have disabled availability."
      : undefined,
  ),
  Schema.makeFilter((lifecycle) =>
    !lifecycle.enabled && lifecycle.availability !== "disabled"
      ? "A disabled catalog provider must retain disabled availability."
      : undefined,
  ),
  Schema.makeFilter((lifecycle) =>
    new Set(lifecycle.spaceBindings).size === lifecycle.spaceBindings.length
      ? undefined
      : "Catalog provider Space bindings must be unique.",
  ),
)
export type CatalogProviderLifecycle = Schema.Schema.Type<
  typeof CatalogProviderLifecycleSchema
>

export function catalogProviderIsEligible(
  lifecycle: CatalogProviderLifecycle,
): boolean {
  return (
    lifecycle.enabled &&
    lifecycle.availability === "available" &&
    lifecycle.health !== "unhealthy"
  )
}
