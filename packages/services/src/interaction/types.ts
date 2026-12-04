import type { Stream } from "effect"
import { QuestionSchema } from "@outer/gate/contracts/question"
import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const OptionalNonEmptyTrimmedString = Schema.optional(NonEmptyTrimmedString)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
export type InteractionBoundaryRecord = Schema.Schema.Type<typeof UnknownRecord>
const StringArray = Schema.mutable(Schema.Array(Schema.String))

export const InteractionResponseOwner = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("app"),
  }),
  Schema.Struct({
    kind: Schema.Literal("channel"),
    channelId: NonEmptyTrimmedString,
    chatJid: NonEmptyTrimmedString,
  }),
])
export type InteractionResponseOwner = Schema.Schema.Type<
  typeof InteractionResponseOwner
>

export const InteractionDelivery = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("app"),
    taskId: OptionalNonEmptyTrimmedString,
    attemptId: OptionalNonEmptyTrimmedString,
    runId: OptionalNonEmptyTrimmedString,
    threadId: OptionalNonEmptyTrimmedString,
    sessionId: Schema.optional(Schema.Never),
  }),
  Schema.Struct({
    kind: Schema.Literal("channel"),
    channelId: NonEmptyTrimmedString,
    chatJid: NonEmptyTrimmedString,
    taskId: OptionalNonEmptyTrimmedString,
    attemptId: OptionalNonEmptyTrimmedString,
    runId: OptionalNonEmptyTrimmedString,
    threadId: OptionalNonEmptyTrimmedString,
    sessionId: Schema.optional(Schema.Never),
  }),
])
export type InteractionDelivery = Schema.Schema.Type<typeof InteractionDelivery>

export const InteractionKind = Schema.Literals(["permission", "elicitation"])
export type InteractionKind = Schema.Schema.Type<typeof InteractionKind>

export const InteractionOptionStyle = Schema.Literals([
  "primary",
  "secondary",
  "danger",
])
export type InteractionOptionStyle = Schema.Schema.Type<
  typeof InteractionOptionStyle
>

export const InteractionPresentationOption = Schema.Struct({
  id: NonEmptyTrimmedString,
  label: NonEmptyTrimmedString,
  description: Schema.optional(Schema.String),
  style: Schema.optional(InteractionOptionStyle),
})
export type InteractionPresentationOption = Schema.Schema.Type<
  typeof InteractionPresentationOption
>

export const InteractionPresentation = Schema.Struct({
  title: Schema.optional(Schema.String),
  message: Schema.String,
  options: Schema.optional(
    Schema.mutable(Schema.Array(InteractionPresentationOption)),
  ),
})
export type InteractionPresentation = Schema.Schema.Type<
  typeof InteractionPresentation
>

export const PermissionInteractionPayload = Schema.Struct({
  permission: NonEmptyTrimmedString,
  patterns: StringArray,
  metadata: UnknownRecord,
  scope: OptionalNonEmptyTrimmedString,
})
export type PermissionInteractionPayload = Schema.Schema.Type<
  typeof PermissionInteractionPayload
>

export const PermissionInteractionRequest = Schema.Struct({
  id: NonEmptyTrimmedString,
  kind: Schema.Literal("permission"),
  personId: NonEmptyTrimmedString,
  delivery: InteractionDelivery,
  createdAt: NonEmptyTrimmedString,
  presentation: InteractionPresentation,
  payload: PermissionInteractionPayload,
})
export type PermissionInteractionRequest = Schema.Schema.Type<
  typeof PermissionInteractionRequest
>

export const ElicitationInteractionPayload = Schema.Struct({
  serverId: NonEmptyTrimmedString,
  serverName: OptionalNonEmptyTrimmedString,
  question: QuestionSchema,
  meta: Schema.optional(Schema.Unknown),
})
export type ElicitationInteractionPayload = Schema.Schema.Type<
  typeof ElicitationInteractionPayload
>

export const ElicitationInteractionRequest = Schema.Struct({
  id: NonEmptyTrimmedString,
  kind: Schema.Literal("elicitation"),
  personId: NonEmptyTrimmedString,
  delivery: InteractionDelivery,
  createdAt: NonEmptyTrimmedString,
  presentation: InteractionPresentation,
  payload: ElicitationInteractionPayload,
})
export type ElicitationInteractionRequest = Schema.Schema.Type<
  typeof ElicitationInteractionRequest
>

export const InteractionRequest = Schema.Union([
  PermissionInteractionRequest,
  ElicitationInteractionRequest,
])
export type InteractionRequest = Schema.Schema.Type<typeof InteractionRequest>

export const PermissionInteractionReply = Schema.Struct({
  kind: Schema.Literal("permission"),
  optionId: NonEmptyTrimmedString,
  message: Schema.optional(Schema.String),
})
export type PermissionInteractionReply = Schema.Schema.Type<
  typeof PermissionInteractionReply
>

export const ElicitationInteractionReply = Schema.Struct({
  kind: Schema.Literal("elicitation"),
  decision: Schema.Literals(["submit", "decline", "cancel"]),
  content: Schema.optional(UnknownRecord),
  meta: Schema.optional(Schema.Unknown),
})
export type ElicitationInteractionReply = Schema.Schema.Type<
  typeof ElicitationInteractionReply
>

export const InteractionReply = Schema.Union([
  PermissionInteractionReply,
  ElicitationInteractionReply,
])
export type InteractionReply = Schema.Schema.Type<typeof InteractionReply>

export type PermissionInteractionRequestInput = Omit<
  PermissionInteractionRequest,
  "createdAt" | "id"
> & {
  id?: string
}

export type ElicitationInteractionRequestInput = Omit<
  ElicitationInteractionRequest,
  "createdAt" | "id"
> & {
  id?: string
}

export type InteractionRequestInput =
  | PermissionInteractionRequestInput
  | ElicitationInteractionRequestInput

export interface InteractionReplyScopeInput {
  personId?: string
  requestId: string
  source?: string
  channelId?: string
  chatJid?: string
}

export type PermissionInteractionReplyInput = InteractionReplyScopeInput & {
  kind: "permission"
  optionId: string
  message?: string
}

export type ElicitationInteractionReplyInput = InteractionReplyScopeInput & {
  kind: "elicitation"
  decision: "submit" | "decline" | "cancel"
  content?: InteractionBoundaryRecord
  meta?: unknown
}

export type InteractionReplyInput =
  | PermissionInteractionReplyInput
  | ElicitationInteractionReplyInput

export type InteractionRequestedEvent = {
  type: "interaction_request"
  request: InteractionRequest
}

export type InteractionResolvedEvent = {
  type: "interaction_resolved"
  request: InteractionRequest
  reply: InteractionReply
}

export type InteractionEvent =
  | InteractionRequestedEvent
  | InteractionResolvedEvent

export type InteractionEventStream = Stream.Stream<InteractionEvent>

export class DuplicateInteractionRequestError extends Error {
  constructor(requestId: string) {
    super(
      `Interaction request ${requestId} is already pending. Request ids must be unique while pending.`,
    )
    this.name = "InteractionDuplicateRequestError"
  }
}
