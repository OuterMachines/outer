import { Schema } from "effect"
import { companionClientError } from "#errors"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const CompanionEffectOnceIdentitySchema = Schema.Struct({
  ingressId: NonEmptyStringSchema,
  idempotencyKey: NonEmptyStringSchema,
})
export type CompanionEffectOnceIdentity = Schema.Schema.Type<
  typeof CompanionEffectOnceIdentitySchema
>

export const CompanionOutboxOperationKindSchema = Schema.Literals([
  "new_task_intent",
  "task_continuation",
  "idempotent_upload",
])
export type CompanionOutboxOperationKind = Schema.Schema.Type<
  typeof CompanionOutboxOperationKindSchema
>

export const CompanionOutboxStateNameSchema = Schema.Literals([
  "draft",
  "ready",
  "sending",
  "accepted",
  "reconciled",
  "unknown_outcome",
  "retrying",
  "invalidated",
  "canceled_by_user",
])
export type CompanionOutboxStateName = Schema.Schema.Type<
  typeof CompanionOutboxStateNameSchema
>

type OutboxBase = {
  readonly operationId: string
  readonly operationKind: CompanionOutboxOperationKind
  readonly payloadFingerprint: string
}

type IdentifiedOutboxBase = OutboxBase & {
  readonly identity: CompanionEffectOnceIdentity
}

export const CompanionOutboxInvalidationReasonSchema = Schema.Literals([
  "scope_changed",
  "space_removed",
  "task_changed",
  "credential_revoked",
  "conflict",
])
export type CompanionOutboxInvalidationReason = Schema.Schema.Type<
  typeof CompanionOutboxInvalidationReasonSchema
>

export type CompanionOutboxState =
  | (OutboxBase & { readonly state: "draft" })
  | (IdentifiedOutboxBase & { readonly state: "ready" })
  | (IdentifiedOutboxBase & { readonly state: "sending" })
  | (IdentifiedOutboxBase & {
      readonly state: "accepted"
      readonly canonicalRootId: string
      readonly canonicalTaskId?: string
    })
  | (IdentifiedOutboxBase & {
      readonly state: "reconciled"
      readonly canonicalRootId: string
      readonly canonicalTaskId?: string
    })
  | (IdentifiedOutboxBase & { readonly state: "unknown_outcome" })
  | (IdentifiedOutboxBase & { readonly state: "retrying" })
  | (OutboxBase & {
      readonly state: "invalidated"
      readonly identity?: CompanionEffectOnceIdentity
      readonly reason: CompanionOutboxInvalidationReason
    })
  | (OutboxBase & {
      readonly state: "canceled_by_user"
      readonly identity?: CompanionEffectOnceIdentity
    })

export type CompanionOutboxEvent =
  | { readonly kind: "send" }
  | { readonly kind: "unknown_outcome" }
  | { readonly kind: "retry" }
  | {
      readonly kind: "accepted"
      readonly canonicalRootId: string
      readonly canonicalTaskId?: string
    }
  | { readonly kind: "reconciled" }
  | {
      readonly kind: "invalidated"
      readonly reason: CompanionOutboxInvalidationReason
    }
  | { readonly kind: "cancel_by_user" }

function assertNonEmpty(value: string) {
  if (!value.trim()) throw companionClientError("invalid_input")
  return value.trim()
}

export function makeCompanionOutboxDraft(input: {
  readonly operationId: string
  readonly operationKind: CompanionOutboxOperationKind
  readonly payloadFingerprint: string
}): Extract<CompanionOutboxState, { readonly state: "draft" }> {
  return {
    state: "draft",
    operationId: assertNonEmpty(input.operationId),
    operationKind: input.operationKind,
    payloadFingerprint: assertNonEmpty(input.payloadFingerprint),
  }
}

export function prepareCompanionOutbox(
  draft: Extract<CompanionOutboxState, { readonly state: "draft" }>,
  identity: CompanionEffectOnceIdentity,
): Extract<CompanionOutboxState, { readonly state: "ready" }> {
  return {
    ...draft,
    state: "ready",
    identity: {
      ingressId: assertNonEmpty(identity.ingressId),
      idempotencyKey: assertNonEmpty(identity.idempotencyKey),
    },
  }
}

function illegalTransition(): never {
  throw companionClientError("conflict_or_stale_precondition")
}

export function transitionCompanionOutbox(
  state: CompanionOutboxState,
  event: CompanionOutboxEvent,
): CompanionOutboxState {
  if (event.kind === "invalidated") {
    if (
      state.state === "accepted" ||
      state.state === "invalidated" ||
      state.state === "reconciled" ||
      state.state === "canceled_by_user"
    ) {
      return illegalTransition()
    }
    return {
      state: "invalidated",
      operationId: state.operationId,
      operationKind: state.operationKind,
      payloadFingerprint: state.payloadFingerprint,
      ...("identity" in state ? { identity: state.identity } : {}),
      reason: event.reason,
    }
  }

  switch (event.kind) {
    case "send":
      return state.state === "ready" || state.state === "retrying"
        ? { ...state, state: "sending" }
        : illegalTransition()
    case "unknown_outcome":
      return state.state === "sending"
        ? { ...state, state: "unknown_outcome" }
        : illegalTransition()
    case "retry":
      return state.state === "unknown_outcome"
        ? { ...state, state: "retrying" }
        : illegalTransition()
    case "accepted":
      return state.state === "sending"
        ? {
            ...state,
            state: "accepted",
            canonicalRootId: assertNonEmpty(event.canonicalRootId),
            ...(event.canonicalTaskId
              ? { canonicalTaskId: assertNonEmpty(event.canonicalTaskId) }
              : {}),
          }
        : illegalTransition()
    case "reconciled":
      return state.state === "accepted"
        ? { ...state, state: "reconciled" }
        : illegalTransition()
    case "cancel_by_user":
      return state.state === "draft" || state.state === "ready"
        ? { ...state, state: "canceled_by_user" }
        : illegalTransition()
  }
  return event satisfies never
}

export const CompanionOfflineOperationSchema = Schema.Literals([
  "new_task_intent",
  "task_continuation",
  "upload",
  "interaction_reply",
  "task_cancel",
  "task_archive",
  "task_rename",
  "pairing",
  "space_create",
  "mark_viewed",
])
export type CompanionOfflineOperation = Schema.Schema.Type<
  typeof CompanionOfflineOperationSchema
>

export const CompanionViewedOfflinePolicySchema = Schema.Literals([
  "coalesce_to_activity_position",
  "online_only",
])
export type CompanionViewedOfflinePolicy = Schema.Schema.Type<
  typeof CompanionViewedOfflinePolicySchema
>

export type CompanionOfflineAdmissionPolicy = {
  readonly viewed: CompanionViewedOfflinePolicy
}

export type CompanionOfflineAdmissionRequest = {
  readonly operation: CompanionOfflineOperation
  readonly contractProvenIdempotent?: boolean
  readonly activityPosition?: string
}

export type CompanionOfflineAdmissionDecision =
  | {
      readonly admitted: true
      readonly mode: "queue_effect_once" | "coalesce_viewed"
      readonly coalescingKey?: string
    }
  | {
      readonly admitted: false
      readonly mode: "revalidate_online"
      readonly reason: "not_idempotent" | "online_authority_required"
    }

export const COMPANION_OFFLINE_POLICY_DIFFERENCES = {
  mobile: {
    viewed: "coalesce_to_activity_position",
    reason:
      "Mobile may coalesce viewed intent to a proven visible activity position.",
  },
} as const satisfies Record<
  "mobile",
  CompanionOfflineAdmissionPolicy & { readonly reason: string }
>

export function decideCompanionOfflineAdmission(
  policy: CompanionOfflineAdmissionPolicy,
  request: CompanionOfflineAdmissionRequest,
): CompanionOfflineAdmissionDecision {
  if (
    request.operation === "new_task_intent" ||
    request.operation === "task_continuation"
  ) {
    return { admitted: true, mode: "queue_effect_once" }
  }
  if (request.operation === "upload") {
    return request.contractProvenIdempotent
      ? { admitted: true, mode: "queue_effect_once" }
      : {
          admitted: false,
          mode: "revalidate_online",
          reason: "not_idempotent",
        }
  }
  if (
    request.operation === "mark_viewed" &&
    policy.viewed === "coalesce_to_activity_position" &&
    request.activityPosition?.trim()
  ) {
    return {
      admitted: true,
      mode: "coalesce_viewed",
      coalescingKey: `viewed:${request.activityPosition.trim()}`,
    }
  }
  return {
    admitted: false,
    mode: "revalidate_online",
    reason: "online_authority_required",
  }
}

export const CompanionOutboxStateSchema = Schema.Struct({
  state: CompanionOutboxStateNameSchema,
  operationId: NonEmptyStringSchema,
  operationKind: CompanionOutboxOperationKindSchema,
  payloadFingerprint: NonEmptyStringSchema,
  identity: Schema.optional(CompanionEffectOnceIdentitySchema),
  canonicalRootId: Schema.optional(NonEmptyStringSchema),
  canonicalTaskId: Schema.optional(NonEmptyStringSchema),
  reason: Schema.optional(CompanionOutboxInvalidationReasonSchema),
})
