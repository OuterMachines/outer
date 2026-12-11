import type {
  ContextIdentityOwnerPrincipalRef,
  OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
  SpaceSubtreeDelegationApprovalAnswerSchema,
  SpaceSubtreeDelegationProposalSchema,
  type SpaceSubtreeDelegationDecision,
  type SpaceSubtreeDelegationOutcome,
} from "@outer/gate/contracts/space-subtree-command"
import type { TaskRecord } from "@outer/gate/contracts/task"
import type { RequestRefusal } from "@outer/gate/contracts/task-external"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Data, Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { spaceStanders, spaceStanding } from "#outer/spaces/space-standing"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { journalEntryEvidenceRef } from "#outer/conversation/conversation-reader"
import { requestPersonOf } from "#outer/task/persistence/request-task-projection"

export const SUBTREE_DELEGATION_APPROVAL_REQUESTER = "space-subtree-delegation"
export const SUBTREE_DELEGATION_APPROVAL_WINDOW_MS = 86_400_000

export class SubtreeDelegationApprovalError extends Data.TaggedError(
  "SubtreeDelegationApprovalError",
)<{
  readonly code: "refused" | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

export class SpaceSubtreeDelegationApprovalSettlement extends Context.Service<
  SpaceSubtreeDelegationApprovalSettlement,
  {
    readonly settle: (input: {
      readonly interaction: RuntimeInteractionRecord
      readonly requestTaskId?: string
    }) => Effect.Effect<
      SpaceSubtreeDelegationOutcome,
      SubtreeDelegationApprovalError
    >
    readonly settleDisclosure: (input: {
      readonly interaction: RuntimeInteractionRecord
    }) => Effect.Effect<void, SubtreeDelegationApprovalError>
  }
>()("@outer/distro/SpaceSubtreeDelegationApprovalSettlement") {}

export function subtreeDelegationUnapplied(
  outcome: SpaceSubtreeDelegationOutcome,
): RequestRefusal | null {
  if (outcome.kind !== "delegation_refused") return null
  if (outcome.reason === "approver_not_member")
    return { code: "not_authorized", message: outcome.message }
  if (outcome.reason === "target_refused")
    return {
      code: "failed",
      message:
        outcome.code === null
          ? outcome.message
          : `${outcome.code}: ${outcome.message}`,
    }
  return null
}

export function subtreeDelegationRefusalApplied(
  refusal: RequestRefusal,
): Pick<
  Extract<SpaceSubtreeDelegationOutcome, { kind: "delegation_refused" }>,
  "reason" | "code" | "message"
> {
  return {
    reason:
      refusal.code === "not_authorized"
        ? "approver_not_member"
        : "target_refused",
    code: null,
    message: refusal.message,
  }
}

export function subtreeDelegationProposalFromInteraction(
  interaction: Pick<RuntimeInteractionRecord, "payload">,
) {
  return Schema.decodeUnknownOption(SpaceSubtreeDelegationProposalSchema)(
    interaction.payload.subtreeDelegationApproval,
    { onExcessProperty: "error" },
  )
}

export function subtreeDelegationAnswerFromResponse(response: unknown) {
  return Schema.decodeUnknownOption(
    Schema.Union([
      Schema.Struct({ optionId: SpaceSubtreeDelegationApprovalAnswerSchema }),
      Schema.Struct({ outcome: Schema.Literal("skipped") }),
    ]),
  )(response, { onExcessProperty: "error" }).pipe(
    Option.map((response) =>
      "optionId" in response ? response.optionId : ("deny" as const),
    ),
  )
}

export function subtreeDelegationApprovalRequestId(commandId: string) {
  return durableIdentityDigest("outer.space-subtree-delegation-approval.v1", [
    commandId,
  ]).pipe(Effect.map((digest) => `space-delegation-approval:sha256:${digest}`))
}

export function isCurrentTargetApprover(input: {
  readonly spaceId: string
  readonly principal: ContextIdentityOwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    return (
      (yield* spaceStanding(yield* SqliteGatewayDatabase, {
        spaceId: input.spaceId,
        contextIdentityId: input.principal.contextIdentityId,
      })) !== null
    )
  })
}

export function listCurrentTargetApprovers(spaceId: string) {
  return Effect.gen(function* () {
    return (yield* spaceStanders(yield* SqliteGatewayDatabase, spaceId)).map(
      (reader): ContextIdentityOwnerPrincipalRef => reader,
    )
  })
}

function refusedDecision(message: string) {
  return new SubtreeDelegationApprovalError({ code: "refused", message })
}

export function checkSubtreeDelegationDecider(input: {
  readonly interaction: RuntimeInteractionRecord
  readonly replier: OwnerPrincipalRef
  readonly reviewedBy: NonNullable<
    SpaceSubtreeDelegationDecision["reviewedBy"]
  > | null
}) {
  return Effect.gen(function* () {
    const proposal = subtreeDelegationProposalFromInteraction(input.interaction)
    const answer = subtreeDelegationAnswerFromResponse(
      input.interaction.response,
    )
    if (
      Option.isNone(proposal) ||
      Option.isNone(answer) ||
      input.interaction.status !== "resolved" ||
      proposal.value.sourceTaskRef.taskId !== input.interaction.taskId
    )
      return yield* Effect.fail(
        refusedDecision(
          "A delegation approval is answered only with Approve or Don't approve for its own proposal.",
        ),
      )
    const replier = input.replier
    if (
      replier.kind !== "context_identity" ||
      (replier.contextIdentityId !== proposal.value.author.contextIdentityId &&
        !(yield* isCurrentTargetApprover({
          spaceId: proposal.value.targetSpaceRef.spaceId,
          principal: replier,
        })))
    )
      return yield* Effect.fail(
        refusedDecision(
          "Only the delegation's author or an active member of the target Space decides a delegation it must approve.",
        ),
      )
    return {
      replier,
      proposal: proposal.value,
      answer: answer.value,
    }
  })
}

export function subtreeDelegationDecisionOf(input: {
  readonly interaction: RuntimeInteractionRecord
  readonly request: TaskRecord
}) {
  return Effect.gen(function* () {
    const person = requestPersonOf(input.request)
    const entryId = input.request.settlement?.entryRef
    const result = input.request.settlement?.externalResult
    if (
      Option.isNone(person) ||
      entryId === undefined ||
      result?.kind !== "request"
    )
      return yield* new SubtreeDelegationApprovalError({
        code: "unavailable",
        message: `Delegation approval ${input.interaction.id} has no settled answer to decide by.`,
      })
    const reviewedBy =
      result.answeredBy?.kind === "reviewer"
        ? {
            taskId: result.answeredBy.taskId,
            attemptId: result.answeredBy.attemptId,
          }
        : null
    const checked = yield* checkSubtreeDelegationDecider({
      interaction: input.interaction,
      replier: person.value,
      reviewedBy,
    })
    const decision: SpaceSubtreeDelegationDecision = {
      schemaVersion: SPACE_SUBTREE_DELEGATION_APPROVAL_SCHEMA_VERSION,
      interactionId: input.interaction.id,
      commandId: checked.proposal.commandId,
      answer: checked.answer,
      approver: checked.replier,
      ...(reviewedBy === null ? {} : { reviewedBy }),
      answerRef: journalEntryEvidenceRef({
        taskId: input.request.taskId,
        entryId,
      }),
      decidedAt: input.interaction.updatedAt,
    }
    return decision
  })
}
