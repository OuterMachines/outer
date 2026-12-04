import { Schema } from "effect"
import { ComputerIdentityRefSchema } from "./computer-identity.js"
import { decodeUnknownSyncWithVersionGuard } from "./schema-version.js"
import { SpaceRefSchema } from "@outer/gate/contracts/space"

export const FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION =
  "fleet-entry-policy.v1" as const
export const EFFECTIVE_FLEET_ENTRY_POLICY_SCHEMA_VERSION =
  "effective-fleet-entry-policy.v2" as const
export const FLEET_ENTRY_POLICY_ERROR_SCHEMA_VERSION =
  "fleet-entry-policy-error.v2" as const

export const FLEET_ENTRY_POLICY_MAXIMUM_COMPUTERS = 64

const ComputerRefsSchema = Schema.Array(ComputerIdentityRefSchema).check(
  Schema.isMaxLength(FLEET_ENTRY_POLICY_MAXIMUM_COMPUTERS),
  Schema.makeFilter((computers) =>
    new Set(computers.map(({ computerId }) => computerId)).size ===
    computers.length
      ? undefined
      : "Fleet entry-policy computer references must be unique.",
  ),
)
export const FleetClientEntryPolicySchema = Schema.Union([
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION),
    kind: Schema.Literal("auto"),
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION),
    kind: Schema.Literal("prefer"),
    computer: ComputerIdentityRefSchema,
  }),
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION),
    kind: Schema.Literal("pin"),
    computer: ComputerIdentityRefSchema,
  }),
])
export type FleetClientEntryPolicy = Schema.Schema.Type<
  typeof FleetClientEntryPolicySchema
>

export const DEFAULT_FLEET_CLIENT_ENTRY_POLICY = Object.freeze({
  schemaVersion: FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION,
  kind: "auto",
} as const satisfies FleetClientEntryPolicy)

export const FleetEntryPolicyRefusalReasonSchema = Schema.Literals([
  "no_available_entry",
  "pinned_entry_unavailable",
])
export type FleetEntryPolicyRefusalReason = Schema.Schema.Type<
  typeof FleetEntryPolicyRefusalReasonSchema
>

const FleetEntryPolicyRefusalSchema = Schema.Struct({
  reason: FleetEntryPolicyRefusalReasonSchema,
  retryable: Schema.Boolean,
})

function sameComputer(
  left: { readonly computerId: string },
  right: { readonly computerId: string },
): boolean {
  return left.computerId === right.computerId
}

function allowedEntryComputers(input: {
  readonly clientPolicy: FleetClientEntryPolicy
  readonly authoringAuthorityComputer: { readonly computerId: string }
  readonly candidateEntryComputers: ReadonlyArray<{
    readonly computerId: string
  }>
}) {
  const clientPolicy = input.clientPolicy
  const candidates = input.candidateEntryComputers
  if (clientPolicy.kind === "pin")
    return candidates.filter((computer) =>
      sameComputer(computer, clientPolicy.computer),
    )
  const first =
    candidates.find((computer) =>
      sameComputer(
        computer,
        clientPolicy.kind === "prefer"
          ? clientPolicy.computer
          : input.authoringAuthorityComputer,
      ),
    ) ??
    candidates.find((computer) =>
      sameComputer(computer, input.authoringAuthorityComputer),
    )
  return first === undefined
    ? candidates
    : [
        first,
        ...candidates.filter((computer) => !sameComputer(computer, first)),
      ]
}

function refusalFor(input: { readonly clientPolicy: FleetClientEntryPolicy }): {
  readonly reason: FleetEntryPolicyRefusalReason
  readonly retryable: boolean
} {
  return input.clientPolicy.kind === "pin"
    ? { reason: "pinned_entry_unavailable", retryable: true }
    : { reason: "no_available_entry", retryable: true }
}

export const EffectiveFleetEntryPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal(EFFECTIVE_FLEET_ENTRY_POLICY_SCHEMA_VERSION),
  clientPreference: FleetClientEntryPolicySchema,
  authoringAuthorityComputer: ComputerIdentityRefSchema,
  candidateEntryComputers: ComputerRefsSchema,
  allowedEntryComputers: ComputerRefsSchema,
  selectedEntryComputer: Schema.NullOr(ComputerIdentityRefSchema),
  fallbackAllowed: Schema.Boolean,
  refusal: Schema.NullOr(FleetEntryPolicyRefusalSchema),
}).check(
  Schema.makeFilter((effective) => {
    const expectedAllowed = allowedEntryComputers({
      clientPolicy: effective.clientPreference,
      authoringAuthorityComputer: effective.authoringAuthorityComputer,
      candidateEntryComputers: effective.candidateEntryComputers,
    })
    if (
      expectedAllowed.length !== effective.allowedEntryComputers.length ||
      !expectedAllowed.every((computer, index) => {
        const actualComputer = effective.allowedEntryComputers[index]
        return (
          actualComputer !== undefined && sameComputer(computer, actualComputer)
        )
      })
    ) {
      return "Effective fleet entry policy must order the candidates by the client preference."
    }
    const expectedSelected = expectedAllowed[0] ?? null
    if (
      (expectedSelected === null) !==
        (effective.selectedEntryComputer === null) ||
      (expectedSelected !== null &&
        effective.selectedEntryComputer !== null &&
        !sameComputer(expectedSelected, effective.selectedEntryComputer))
    ) {
      return "Effective fleet entry selection must be the first allowed candidate."
    }
    const expectedFallback =
      effective.clientPreference.kind !== "pin" && expectedAllowed.length > 1
    if (effective.fallbackAllowed !== expectedFallback) {
      return "Strict pin cannot permit fallback and other policies expose fallback only when another allowed entry exists."
    }
    const expectedRefusal =
      expectedSelected === null
        ? refusalFor({ clientPolicy: effective.clientPreference })
        : null
    if (
      (expectedRefusal === null) !== (effective.refusal === null) ||
      (expectedRefusal !== null &&
        effective.refusal !== null &&
        (expectedRefusal.reason !== effective.refusal.reason ||
          expectedRefusal.retryable !== effective.refusal.retryable))
    ) {
      return "Effective fleet entry refusal must be the exact metadata-only policy reason."
    }
    return undefined
  }),
)
export type EffectiveFleetEntryPolicy = Schema.Schema.Type<
  typeof EffectiveFleetEntryPolicySchema
>

export const FleetEntryPolicyErrorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_ENTRY_POLICY_ERROR_SCHEMA_VERSION),
  code: Schema.Union([
    FleetEntryPolicyRefusalReasonSchema,
    Schema.Literals(["invalid_policy", "unsupported_policy_version"]),
  ]),
  retryable: Schema.Boolean,
  space: Schema.optional(SpaceRefSchema),
  authoringAuthorityComputer: Schema.optional(ComputerIdentityRefSchema),
  requestedEntryComputer: Schema.optional(ComputerIdentityRefSchema),
})
export type FleetEntryPolicyError = Schema.Schema.Type<
  typeof FleetEntryPolicyErrorSchema
>

export const decodeFleetClientEntryPolicy = decodeUnknownSyncWithVersionGuard({
  schema: FleetClientEntryPolicySchema,
  schemaName: "FleetClientEntryPolicy",
  supportedVersion: FLEET_CLIENT_ENTRY_POLICY_SCHEMA_VERSION,
})
export const decodeEffectiveFleetEntryPolicy =
  decodeUnknownSyncWithVersionGuard({
    schema: EffectiveFleetEntryPolicySchema,
    schemaName: "EffectiveFleetEntryPolicy",
    supportedVersion: EFFECTIVE_FLEET_ENTRY_POLICY_SCHEMA_VERSION,
  })
export const decodeFleetEntryPolicyError = decodeUnknownSyncWithVersionGuard({
  schema: FleetEntryPolicyErrorSchema,
  schemaName: "FleetEntryPolicyError",
  supportedVersion: FLEET_ENTRY_POLICY_ERROR_SCHEMA_VERSION,
})

export const encodeFleetClientEntryPolicy = Schema.encodeSync(
  FleetClientEntryPolicySchema,
)
export const encodeEffectiveFleetEntryPolicy = Schema.encodeSync(
  EffectiveFleetEntryPolicySchema,
)
export const encodeFleetEntryPolicyError = Schema.encodeSync(
  FleetEntryPolicyErrorSchema,
)

export function projectEffectiveFleetEntryPolicy(input: {
  readonly clientPreference: FleetClientEntryPolicy
  readonly authoringAuthorityComputer: Schema.Schema.Type<
    typeof ComputerIdentityRefSchema
  >
  readonly candidateEntryComputers: ReadonlyArray<
    Schema.Schema.Type<typeof ComputerIdentityRefSchema>
  >
}): EffectiveFleetEntryPolicy {
  const clientPreference = decodeFleetClientEntryPolicy(input.clientPreference)
  const allowed = allowedEntryComputers({
    clientPolicy: clientPreference,
    authoringAuthorityComputer: input.authoringAuthorityComputer,
    candidateEntryComputers: input.candidateEntryComputers,
  })
  const selected = allowed[0] ?? null
  return decodeEffectiveFleetEntryPolicy({
    schemaVersion: EFFECTIVE_FLEET_ENTRY_POLICY_SCHEMA_VERSION,
    clientPreference,
    authoringAuthorityComputer: input.authoringAuthorityComputer,
    candidateEntryComputers: input.candidateEntryComputers,
    allowedEntryComputers: allowed,
    selectedEntryComputer: selected,
    fallbackAllowed: clientPreference.kind !== "pin" && allowed.length > 1,
    refusal:
      selected === null ? refusalFor({ clientPolicy: clientPreference }) : null,
  })
}
