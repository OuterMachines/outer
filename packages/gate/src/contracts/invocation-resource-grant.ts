import { ContextIdentityIdSchema } from "@outer/gate/contracts/context-identity"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { decodeUnknownSyncWithVersionGuard } from "@outer/utils/schema-version"
import {
  EvidenceRefSchema as RecordEvidenceRefSchema,
  AttemptRefSchema as RecordAttemptRefSchema,
  TaskRefSchema as RecordTaskRefSchema,
} from "@outer/gate/contracts/record-refs"
import { Schema } from "effect"

export const ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION =
  "invocation-resource-grant.v1" as const

export const MAX_ATTEMPT_RESOURCE_GRANT_REFS = 256
export const MAX_ATTEMPT_RESOURCE_RECONCILIATION_ENTRIES = 16

const NonEmptyString = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096),
)
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
const PositiveInteger = NonNegativeInteger.check(
  Schema.isGreaterThanOrEqualTo(1),
)
const Timestamp = NonEmptyString.check(
  Schema.makeFilter((value) =>
    Number.isNaN(Date.parse(value))
      ? "Expected an ISO-compatible resource-grant timestamp."
      : undefined,
  ),
)
const AttemptResourceGrantIdSchema = NonEmptyString
const AttemptResourceSubleaseIdSchema = NonEmptyString
const AttemptResourceAuthorityRefSchema = NonEmptyString
const AttemptResourceCancellationRefSchema = NonEmptyString
const AttemptResourceReservationRefSchema = NonEmptyString
const AttemptResourceDebitRefSchema = NonEmptyString
const AttemptResourceTaskIdSchema = NonEmptyString
const AttemptResourceAttemptIdSchema = NonEmptyString
const AttemptResourceGrantSubjectIdSchema = NonEmptyString
const AttemptResourceExhaustionIdSchema = NonEmptyString
const AttemptResourceReconciliationIdSchema = NonEmptyString

export const AttemptResourceDimensionSchema = Schema.Literals([
  "model_tokens",
  "model_turns",
  "model_provider_attempts",
  "tool_calls",
  "wall_clock_ms",
  "concurrent_attempts",
  "structural_changes",
])
export type AttemptResourceDimension = Schema.Schema.Type<
  typeof AttemptResourceDimensionSchema
>

export const AttemptResourceCeilingsSchema = Schema.Struct({
  modelTokens: Schema.optional(NonNegativeInteger),
  modelTurns: Schema.optional(NonNegativeInteger),
  modelProviderAttempts: Schema.optional(NonNegativeInteger),
  toolCalls: Schema.optional(NonNegativeInteger),
  wallClockMs: Schema.optional(NonNegativeInteger),
  concurrentAttempts: Schema.optional(NonNegativeInteger),
  structuralChanges: Schema.optional(NonNegativeInteger),
})
export type AttemptResourceCeilings = Schema.Schema.Type<
  typeof AttemptResourceCeilingsSchema
>

export const InvocationRuntimeTimingPolicySchema = Schema.Struct({
  idleTimeoutMs: PositiveInteger,
  heartbeatIntervalMs: PositiveInteger,
}).check(
  Schema.makeFilter((policy) =>
    policy.heartbeatIntervalMs > policy.idleTimeoutMs
      ? {
          path: ["heartbeatIntervalMs"],
          issue: "Heartbeat interval cannot exceed the idle timeout.",
        }
      : undefined,
  ),
)
export type InvocationRuntimeTimingPolicy = Schema.Schema.Type<
  typeof InvocationRuntimeTimingPolicySchema
>

export const AttemptResourceOwnerScopeSchema = Schema.Struct({
  personId: ContextIdentityIdSchema,
  spaceId: NonEmptyString,
})
export type AttemptResourceOwnerScope = Schema.Schema.Type<
  typeof AttemptResourceOwnerScopeSchema
>

export const AttemptTaskResourceRootSchema = Schema.Struct({
  kind: Schema.Literal("task_resource_root"),
  rootRef: TaskRefSchema,
  taskRef: RecordTaskRefSchema,
  owner: AttemptResourceOwnerScopeSchema,
})
export type AttemptTaskResourceRoot = Schema.Schema.Type<
  typeof AttemptTaskResourceRootSchema
>

export const AttemptResourceGrantRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt_resource_grant"),
  grantId: AttemptResourceGrantIdSchema,
  subleaseId: AttemptResourceSubleaseIdSchema,
  taskRef: RecordTaskRefSchema,
  attemptRef: RecordAttemptRefSchema,
}).check(
  Schema.makeFilter((ref) =>
    ref.taskRef.taskId === ref.attemptRef.taskId
      ? undefined
      : "Invocation resource grant refs must resolve to one Task.",
  ),
)
export type AttemptResourceGrantRef = Schema.Schema.Type<
  typeof AttemptResourceGrantRefSchema
>

const AttemptResourceGrantFields = {
  schemaVersion: Schema.Literal(ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION),
  grantId: AttemptResourceGrantIdSchema,
  subleaseId: AttemptResourceSubleaseIdSchema,
  parentGrantRef: Schema.optional(AttemptResourceGrantRefSchema),
  taskResourceRoot: AttemptTaskResourceRootSchema,
  attemptRef: RecordAttemptRefSchema,
  authorityRefs: Schema.Array(AttemptResourceAuthorityRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  ceilings: AttemptResourceCeilingsSchema,
  capabilityCeiling: Schema.Array(NonEmptyString).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  timing: InvocationRuntimeTimingPolicySchema,
  issuedAt: Timestamp,
  deadlineAt: Schema.NullOr(Timestamp),
  deadlineFromTaskTimeLimit: Schema.optional(Schema.Literal(true)),
  cancellationRef: AttemptResourceCancellationRefSchema,
  parentCancellationRef: Schema.optional(AttemptResourceCancellationRefSchema),
  reservationRefs: Schema.Array(AttemptResourceReservationRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  debitRefs: Schema.Array(AttemptResourceDebitRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
} as const

function duplicate(values: ReadonlyArray<string>): string | undefined {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) return value
    seen.add(value)
  }
  return undefined
}

export const AttemptResourceGrantSchema = Schema.Struct(
  AttemptResourceGrantFields,
).check(
  Schema.makeFilter((grant) => {
    if (grant.attemptRef.taskId !== grant.taskResourceRoot.taskRef.taskId) {
      return {
        path: ["attemptRef", "taskId"],
        issue: "Invocation resource grants must debit their bound Task root.",
      }
    }
    if (
      grant.deadlineAt !== null &&
      Date.parse(grant.deadlineAt) < Date.parse(grant.issuedAt)
    ) {
      return {
        path: ["deadlineAt"],
        issue: "Invocation resource grant deadline cannot precede issuance.",
      }
    }
    if (
      grant.ceilings.wallClockMs !== undefined &&
      grant.ceilings.wallClockMs > 0 &&
      grant.timing.idleTimeoutMs > grant.ceilings.wallClockMs
    ) {
      return {
        path: ["timing", "idleTimeoutMs"],
        issue: "Idle timeout cannot exceed the wall-clock ceiling.",
      }
    }
    const duplicateAuthority = duplicate(grant.authorityRefs)
    if (duplicateAuthority) {
      return {
        path: ["authorityRefs"],
        issue: `Authority ref "${duplicateAuthority}" is duplicated.`,
      }
    }
    const duplicateCapability = duplicate(grant.capabilityCeiling)
    if (duplicateCapability) {
      return {
        path: ["capabilityCeiling"],
        issue: `Capability "${duplicateCapability}" is duplicated.`,
      }
    }
    if (!grant.parentGrantRef && grant.parentCancellationRef) {
      return {
        path: ["parentCancellationRef"],
        issue: "A root Invocation grant cannot claim parent cancellation.",
      }
    }
    return grant.parentGrantRef && !grant.parentCancellationRef
      ? {
          path: ["parentCancellationRef"],
          issue:
            "A resource sublease must remain bound to parent cancellation.",
        }
      : undefined
  }),
)
export type AttemptResourceGrant = Schema.Schema.Type<
  typeof AttemptResourceGrantSchema
>

export const AttemptResourceDebitSubjectSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  taskId: AttemptResourceTaskIdSchema,
  attemptId: AttemptResourceAttemptIdSchema,
  resourceGrantId: AttemptResourceGrantSubjectIdSchema,
})
export type AttemptResourceDebitSubject = Schema.Schema.Type<
  typeof AttemptResourceDebitSubjectSchema
>

export function attemptResourceGrantBindingIssue(input: {
  readonly grant: AttemptResourceGrant
  readonly rootRef: { readonly taskId: string }
  readonly taskRef: { readonly taskId: string }
  readonly attemptRef: {
    readonly taskId: string
    readonly attemptId: string
  }
  readonly authorityRefs: ReadonlyArray<string>
}): string | undefined {
  const root = input.grant.taskResourceRoot
  if (root.rootRef.taskId !== input.rootRef.taskId) {
    return "Resource grant root Task binding does not match the execution root Task."
  }
  if (
    root.taskRef.taskId !== input.taskRef.taskId ||
    input.grant.attemptRef.attemptId !== input.attemptRef.attemptId ||
    input.grant.attemptRef.taskId !== input.attemptRef.taskId
  ) {
    return "Resource grant Task/Invocation binding does not match execution."
  }
  return input.grant.authorityRefs.length !== input.authorityRefs.length ||
    input.grant.authorityRefs.some(
      (ref, index) => ref !== input.authorityRefs[index],
    )
    ? "Resource grant authority binding does not match execution authority."
    : undefined
}

const AttemptResourceGrantBindingSchema = Schema.Struct({
  grant: AttemptResourceGrantSchema,
  rootRef: TaskRefSchema,
  taskRef: RecordTaskRefSchema,
  attemptRef: RecordAttemptRefSchema,
  authorityRefs: Schema.Array(AttemptResourceAuthorityRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
}).check(Schema.makeFilter(attemptResourceGrantBindingIssue))

const ceilingValues = (
  ceilings: AttemptResourceCeilings,
): ReadonlyArray<readonly [AttemptResourceDimension, number | undefined]> => [
  ["model_tokens", ceilings.modelTokens],
  ["model_turns", ceilings.modelTurns],
  ["model_provider_attempts", ceilings.modelProviderAttempts],
  ["tool_calls", ceilings.toolCalls],
  ["wall_clock_ms", ceilings.wallClockMs],
  ["concurrent_attempts", ceilings.concurrentAttempts],
  ["structural_changes", ceilings.structuralChanges],
]

export function attemptResourceCeilingFor(
  ceilings: AttemptResourceCeilings,
  dimension: AttemptResourceDimension,
): number | undefined {
  switch (dimension) {
    case "model_tokens":
      return ceilings.modelTokens
    case "model_turns":
      return ceilings.modelTurns
    case "model_provider_attempts":
      return ceilings.modelProviderAttempts
    case "tool_calls":
      return ceilings.toolCalls
    case "wall_clock_ms":
      return ceilings.wallClockMs
    case "concurrent_attempts":
      return ceilings.concurrentAttempts
    case "structural_changes":
      return ceilings.structuralChanges
  }
  return dimension satisfies never
}

export function attemptResourceGrantExpansionIssue(input: {
  readonly parent: AttemptResourceGrant
  readonly child: AttemptResourceGrant
}): string | undefined {
  const { parent, child } = input
  const parentRef = child.parentGrantRef
  if (
    !parentRef ||
    parentRef.grantId !== parent.grantId ||
    parentRef.subleaseId !== parent.subleaseId ||
    parentRef.taskRef.taskId !== parent.taskResourceRoot.taskRef.taskId ||
    parentRef.attemptRef.taskId !== parent.attemptRef.taskId ||
    parentRef.attemptRef.attemptId !== parent.attemptRef.attemptId
  ) {
    return "Child Invocation resource grant does not cite its exact parent grant."
  }
  if (
    child.grantId === parent.grantId ||
    child.subleaseId === parent.subleaseId ||
    child.attemptRef.attemptId === parent.attemptRef.attemptId
  ) {
    return "A resource sublease requires distinct child grant, sublease, and Invocation identity."
  }
  if (
    child.taskResourceRoot.rootRef.taskId !==
      parent.taskResourceRoot.rootRef.taskId ||
    child.taskResourceRoot.taskRef.taskId !==
      parent.taskResourceRoot.taskRef.taskId ||
    child.taskResourceRoot.owner.personId !==
      parent.taskResourceRoot.owner.personId ||
    child.taskResourceRoot.owner.spaceId !==
      parent.taskResourceRoot.owner.spaceId
  ) {
    return "A resource sublease cannot change its root Task, Task, author or Space root."
  }
  for (const [dimension, childValue] of ceilingValues(child.ceilings)) {
    const parentValue = attemptResourceCeilingFor(parent.ceilings, dimension)
    if (
      parentValue !== undefined &&
      (childValue === undefined || childValue > parentValue)
    ) {
      return `Child Invocation resource grant expands ${dimension}.`
    }
  }
  if (child.timing.idleTimeoutMs > parent.timing.idleTimeoutMs) {
    return "Child Invocation resource grant expands idle timeout."
  }
  if (child.timing.heartbeatIntervalMs > parent.timing.heartbeatIntervalMs) {
    return "Child Invocation resource grant expands heartbeat interval."
  }
  if (
    parent.deadlineAt !== null &&
    (child.deadlineAt === null ||
      Date.parse(child.deadlineAt) > Date.parse(parent.deadlineAt))
  ) {
    return "Child Invocation resource grant expands its deadline."
  }
  if (child.parentCancellationRef !== parent.cancellationRef) {
    return "Child Invocation resource grant is detached from parent cancellation."
  }
  // Authority refs are canonical Task grant IDs. A child may acquire a new
  // exact grant after its parent Attempt starts, but only the host can map that
  // grant to a capability already present in the immutable parent ceiling.
  // The schema therefore enforces the capability ceiling here; the host
  // narrowing service resolves and validates every expanded grant ID.
  const parentCapabilities = new Set(parent.capabilityCeiling)
  return child.capabilityCeiling.some((ref) => !parentCapabilities.has(ref))
    ? "Child Invocation resource grant expands capabilities."
    : undefined
}

export const AttemptResourceGrantNarrowingSchema = Schema.Struct({
  parent: AttemptResourceGrantSchema,
  child: AttemptResourceGrantSchema,
}).check(
  Schema.makeFilter((input) => attemptResourceGrantExpansionIssue(input)),
)

export const AttemptResourceExhaustionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION),
  kind: Schema.Literal("attempt_resource_exhaustion"),
  exhaustionId: AttemptResourceExhaustionIdSchema,
  grantRef: AttemptResourceGrantRefSchema,
  subject: AttemptResourceDebitSubjectSchema,
  dimension: AttemptResourceDimensionSchema,
  limit: NonNegativeInteger,
  observed: NonNegativeInteger,
  requested: PositiveInteger,
  reservationRefs: Schema.Array(AttemptResourceReservationRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  debitRefs: Schema.Array(AttemptResourceDebitRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  evidenceRefs: Schema.Array(RecordEvidenceRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  occurredAt: Timestamp,
}).check(
  Schema.makeFilter((record) =>
    record.subject.taskId !== record.grantRef.taskRef.taskId ||
    record.subject.attemptId !== record.grantRef.attemptRef.attemptId ||
    record.subject.resourceGrantId !== record.grantRef.grantId
      ? "Resource exhaustion subject must resolve to its grant's Task and Invocation."
      : undefined,
  ),
)
export type AttemptResourceExhaustion = Schema.Schema.Type<
  typeof AttemptResourceExhaustionSchema
>

function grantRefMatches(input: {
  readonly grant: AttemptResourceGrant
  readonly ref: AttemptResourceGrantRef
}): boolean {
  return (
    input.ref.grantId === input.grant.grantId &&
    input.ref.subleaseId === input.grant.subleaseId &&
    input.ref.taskRef.taskId === input.grant.taskResourceRoot.taskRef.taskId &&
    input.ref.attemptRef.taskId === input.grant.attemptRef.taskId &&
    input.ref.attemptRef.attemptId === input.grant.attemptRef.attemptId
  )
}

export const AttemptResourceExhaustionBindingSchema = Schema.Struct({
  grant: AttemptResourceGrantSchema,
  record: AttemptResourceExhaustionSchema,
}).check(
  Schema.makeFilter((input) => {
    if (!grantRefMatches({ grant: input.grant, ref: input.record.grantRef })) {
      return "Resource exhaustion does not cite its exact issued grant."
    }
    if (
      input.record.limit !==
      attemptResourceCeilingFor(input.grant.ceilings, input.record.dimension)
    ) {
      return "Resource exhaustion limit does not match its issued grant ceiling."
    }
    return input.record.observed + input.record.requested <= input.record.limit
      ? "Resource exhaustion must cross its issued grant ceiling."
      : undefined
  }),
)

export const AttemptResourceReconciliationEntrySchema = Schema.Struct({
  dimension: AttemptResourceDimensionSchema,
  reserved: NonNegativeInteger,
  debited: NonNegativeInteger,
  released: NonNegativeInteger,
  observed: NonNegativeInteger,
}).check(
  Schema.makeFilter((entry) =>
    entry.released + entry.debited > entry.reserved
      ? "Released and debited usage cannot exceed the reservation."
      : undefined,
  ),
)

export const AttemptResourceReconciliationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION),
  kind: Schema.Literal("attempt_resource_reconciliation"),
  reconciliationId: AttemptResourceReconciliationIdSchema,
  grantRef: AttemptResourceGrantRefSchema,
  subject: AttemptResourceDebitSubjectSchema,
  status: Schema.Literals([
    "balanced",
    "reservation_outstanding",
    "debit_mismatch",
  ]),
  entries: Schema.Array(AttemptResourceReconciliationEntrySchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_RECONCILIATION_ENTRIES),
  ),
  reservationRefs: Schema.Array(AttemptResourceReservationRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  debitRefs: Schema.Array(AttemptResourceDebitRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  evidenceRefs: Schema.Array(RecordEvidenceRefSchema).check(
    Schema.isMaxLength(MAX_ATTEMPT_RESOURCE_GRANT_REFS),
  ),
  reconciledAt: Timestamp,
}).check(
  Schema.makeFilter((record) => {
    if (
      record.subject.taskId !== record.grantRef.taskRef.taskId ||
      record.subject.attemptId !== record.grantRef.attemptRef.attemptId ||
      record.subject.resourceGrantId !== record.grantRef.grantId
    ) {
      return "Resource reconciliation subject must resolve to its grant's Task and Invocation."
    }
    const dimensions = new Set<AttemptResourceDimension>()
    for (const entry of record.entries) {
      if (dimensions.has(entry.dimension)) {
        return `Resource reconciliation repeats ${entry.dimension}.`
      }
      dimensions.add(entry.dimension)
    }
    const hasMismatch = record.entries.some(
      (entry) => entry.observed !== entry.debited,
    )
    const hasOutstanding = record.entries.some(
      (entry) => entry.reserved - entry.released - entry.debited > 0,
    )
    const expected = hasMismatch
      ? "debit_mismatch"
      : hasOutstanding
        ? "reservation_outstanding"
        : "balanced"
    return record.status !== expected
      ? `Resource reconciliation status must be ${expected}.`
      : undefined
  }),
)
export type AttemptResourceReconciliation = Schema.Schema.Type<
  typeof AttemptResourceReconciliationSchema
>

export const AttemptResourceReconciliationBindingSchema = Schema.Struct({
  grant: AttemptResourceGrantSchema,
  record: AttemptResourceReconciliationSchema,
}).check(
  Schema.makeFilter((input) =>
    grantRefMatches({ grant: input.grant, ref: input.record.grantRef })
      ? undefined
      : "Resource reconciliation does not cite its exact issued grant.",
  ),
)

export const decodeAttemptResourceGrant = decodeUnknownSyncWithVersionGuard({
  schemaName: "AttemptResourceGrant",
  supportedVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
  schema: AttemptResourceGrantSchema,
})
export const decodeAttemptResourceGrantBinding = Schema.decodeUnknownSync(
  AttemptResourceGrantBindingSchema,
)
export const decodeAttemptResourceGrantNarrowing = Schema.decodeUnknownSync(
  AttemptResourceGrantNarrowingSchema,
)
export const decodeAttemptResourceExhaustion =
  decodeUnknownSyncWithVersionGuard({
    schemaName: "AttemptResourceExhaustion",
    supportedVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
    schema: AttemptResourceExhaustionSchema,
  })
export const decodeAttemptResourceExhaustionBinding = Schema.decodeUnknownSync(
  AttemptResourceExhaustionBindingSchema,
)
export const decodeAttemptResourceReconciliation =
  decodeUnknownSyncWithVersionGuard({
    schemaName: "AttemptResourceReconciliation",
    supportedVersion: ATTEMPT_RESOURCE_GRANT_SCHEMA_VERSION,
    schema: AttemptResourceReconciliationSchema,
  })
export const decodeAttemptResourceReconciliationBinding =
  Schema.decodeUnknownSync(AttemptResourceReconciliationBindingSchema)

export function attemptResourceGrantRef(
  grant: AttemptResourceGrant,
): AttemptResourceGrantRef {
  const { grantId, subleaseId, attemptRef } = grant
  const { taskRef } = grant.taskResourceRoot
  return {
    kind: "attempt_resource_grant",
    grantId,
    subleaseId,
    taskRef,
    attemptRef,
  }
}

export function attemptResourceDebitSubject(
  grant: AttemptResourceGrant,
): AttemptResourceDebitSubject {
  const { grantId: resourceGrantId, attemptRef } = grant
  const { taskId } = grant.taskResourceRoot.taskRef
  const { attemptId } = attemptRef
  return {
    kind: "attempt",
    taskId,
    attemptId,
    resourceGrantId,
  }
}
