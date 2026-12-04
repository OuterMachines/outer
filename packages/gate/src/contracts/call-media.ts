import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"

const SessionDescriptionSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256 * 1024),
)

export const CallMediaOfferSchema = Schema.Struct({
  sdp: SessionDescriptionSchema,
}).annotate({
  identifier: "CallMediaOffer",
  description:
    "The device's WebRTC session description offer for a running call Attempt. The device then streams audio straight to the provider.",
})
export type CallMediaOffer = Schema.Schema.Type<typeof CallMediaOfferSchema>

export const CallMediaAnswerSchema = Schema.Struct({
  sdp: SessionDescriptionSchema,
  record: Schema.Boolean.annotate({
    description:
      "Whether the device keeps the call's audio. It is true only when the Space turns recording on, and then the device uploads the recording as a file into the call's root Task with the ordinary upload path.",
  }),
}).annotate({
  identifier: "CallMediaAnswer",
  description:
    "The provider's WebRTC session description answer, for the call the gateway placed with the person's login.",
})
export type CallMediaAnswer = Schema.Schema.Type<typeof CallMediaAnswerSchema>

export const CALL_MEDIA_LIVE_WAIT_SECONDS = 120
export const CALL_MEDIA_ANSWER_WAIT_SECONDS = 60
export const CALL_MEDIA_DEVICE_WAIT_SECONDS =
  CALL_MEDIA_LIVE_WAIT_SECONDS + CALL_MEDIA_ANSWER_WAIT_SECONDS + 15

export function callMediaPath(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return `/gateway/v1/internal/tasks/${encodeURIComponent(input.taskId)}/attempts/${encodeURIComponent(input.attemptId)}/media`
}

export const COMPUTER_CALL_MEDIA_PEER_PATH = "/gateway/v1/computers/call-media"
export const COMPUTER_CALL_MEDIA_SCHEMA_VERSION = "computer-call-media.v1"

const CallMediaText = Schema.Trim.check(Schema.isMinLength(1))

export const ComputerCallMediaPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_CALL_MEDIA_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  taskId: CallMediaText,
  attemptId: CallMediaText,
  sdp: SessionDescriptionSchema,
}).annotate({
  identifier: "ComputerCallMediaPeerRequest",
  description:
    "A device's offer for a call whose Attempt runs on another computer of the same person, passed by the computer the device is connected to.",
})
export type ComputerCallMediaPeerRequest = Schema.Schema.Type<
  typeof ComputerCallMediaPeerRequestSchema
>

export const ComputerCallMediaPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("answered"),
    sdp: SessionDescriptionSchema,
    record: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: Schema.Literals([
      "not_found",
      "not_live",
      "already_offered",
      "unanswered",
    ]),
    message: CallMediaText,
  }),
]).annotate({
  identifier: "ComputerCallMediaPeerReply",
  description:
    "The provider's answer from the computer running the call's Attempt, or why that computer could not give one.",
})
export type ComputerCallMediaPeerReply = Schema.Schema.Type<
  typeof ComputerCallMediaPeerReplySchema
>
