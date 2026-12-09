import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import {
  SpaceSubtreeAddTaskInputSchema,
  SpaceSubtreeCreateRootInputSchema,
} from "@outer/gate/contracts/space-subtree-command"
import { Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"

export const SPACE_SUBTREE_DISCLOSURE_APPROVAL_SCHEMA_VERSION =
  "space-subtree-disclosure-approval.v1" as const

export const SUBTREE_DISCLOSURE_APPROVAL_REQUESTER = "space-subtree-disclosure"

const DisclosureApprovalFields = {
  schemaVersion: Schema.Literal(
    SPACE_SUBTREE_DISCLOSURE_APPROVAL_SCHEMA_VERSION,
  ),
  kind: Schema.Literal("space_subtree_disclosure_approval"),
  commandId: Schema.NonEmptyString,
  sourceTaskRef: Schema.Struct({
    kind: Schema.Literal("task"),
    taskId: Schema.NonEmptyString,
  }),
  attemptId: Schema.NonEmptyString,
  toolCallId: Schema.NullOr(Schema.NonEmptyString),
  requestedAt: Schema.NonEmptyString,
  author: ContextIdentityOwnerPrincipalRefSchema,
  targetSpaceRef: Schema.Struct({ spaceId: Schema.NonEmptyString }),
  audience: Schema.Array(Schema.NonEmptyString),
  targetReaders: Schema.NullOr(Schema.Array(Schema.NonEmptyString)),
}

export const SubtreeDisclosureApprovalSchema = Schema.Union([
  Schema.Struct({
    ...DisclosureApprovalFields,
    command: Schema.Literal("create_task"),
    request: SpaceSubtreeCreateRootInputSchema,
  }),
  Schema.Struct({
    ...DisclosureApprovalFields,
    command: Schema.Literal("add_task"),
    request: SpaceSubtreeAddTaskInputSchema,
  }),
])

export function subtreeDisclosureApprovalFromInteraction(
  interaction: Pick<RuntimeInteractionRecord, "payload">,
) {
  return Schema.decodeUnknownOption(SubtreeDisclosureApprovalSchema)(
    interaction.payload.subtreeDisclosureApproval,
    { onExcessProperty: "error" },
  )
}

export function subtreeDisclosureApprovalRequestId(commandId: string) {
  return durableIdentityDigest("outer.space-subtree-disclosure-approval.v1", [
    commandId,
  ]).pipe(Effect.map((digest) => `space-disclosure-approval:sha256:${digest}`))
}

export function wouldWidenAudience(input: {
  readonly audience: ReadonlySet<string> | null
  readonly targetReaders: ReadonlySet<string> | null
}) {
  const audience = input.audience
  return (
    audience === null ||
    input.targetReaders === null ||
    [...input.targetReaders].some((person) => !audience.has(person))
  )
}

export function approvedDisclosure(
  interaction: Pick<RuntimeInteractionRecord, "status" | "response">,
) {
  const answer = Schema.decodeUnknownOption(
    Schema.Struct({ optionId: Schema.Literals(["approve", "deny"]) }),
  )(interaction.response, { onExcessProperty: "error" })
  return (
    interaction.status === "resolved" &&
    Option.isSome(answer) &&
    answer.value.optionId === "approve"
  )
}
