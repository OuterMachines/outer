import * as Schema from "effect/Schema"

const OwnerPrincipalIdSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.makeFilter((value) =>
    value === "__global__"
      ? "The global template sentinel cannot be an owner principal"
      : undefined,
  ),
)

export const ContextIdentityOwnerPrincipalRefSchema = Schema.Struct({
  kind: Schema.Literal("context_identity"),
  contextIdentityId: OwnerPrincipalIdSchema,
})
export type ContextIdentityOwnerPrincipalRef = Schema.Codec.Encoded<
  typeof ContextIdentityOwnerPrincipalRefSchema
>

export const CollectiveOwnerPrincipalRefSchema = Schema.Struct({
  kind: Schema.Literal("collective"),
  collectiveContextId: OwnerPrincipalIdSchema,
})
export type CollectiveOwnerPrincipalRef = Schema.Codec.Encoded<
  typeof CollectiveOwnerPrincipalRefSchema
>

/** Stable person-context or collective tenancy principal. */
export const OwnerPrincipalRefSchema = Schema.Union([
  ContextIdentityOwnerPrincipalRefSchema,
  CollectiveOwnerPrincipalRefSchema,
])
export type OwnerPrincipalRef = Schema.Codec.Encoded<
  typeof OwnerPrincipalRefSchema
>

export const decodeOwnerPrincipalRef = Schema.decodeUnknownSync(
  OwnerPrincipalRefSchema,
)

export function ownerPrincipalRefsEqual(
  left: OwnerPrincipalRef,
  right: OwnerPrincipalRef,
): boolean {
  if (left.kind !== right.kind) return false
  return left.kind === "context_identity" && right.kind === "context_identity"
    ? left.contextIdentityId === right.contextIdentityId
    : left.kind === "collective" && right.kind === "collective"
      ? left.collectiveContextId === right.collectiveContextId
      : false
}
