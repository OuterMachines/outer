import { type Question, QuestionSchema } from "@outer/gate/contracts/question"
import { Predicate, Schema } from "effect"
import { InteractionDelivery } from "../interaction/types.js"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const OptionalNonEmptyTrimmedString = Schema.optional(NonEmptyTrimmedString)
const UnknownRecord = Schema.Record(Schema.String, Schema.Unknown)
export type McpElicitationBoundaryValue = Schema.Schema.Type<
  typeof Schema.Unknown
>
export type McpElicitationBoundaryRecord = Schema.Schema.Type<
  typeof UnknownRecord
>

export const McpElicitationDecision = Schema.Literals([
  "submit",
  "decline",
  "cancel",
])
export type McpElicitationDecision = Schema.Schema.Type<
  typeof McpElicitationDecision
>

export const McpElicitationRequest = Schema.Struct({
  id: NonEmptyTrimmedString,
  personId: NonEmptyTrimmedString,
  serverId: NonEmptyTrimmedString,
  serverName: OptionalNonEmptyTrimmedString,
  message: Schema.String,
  question: QuestionSchema,
  meta: Schema.optional(Schema.Unknown),
  delivery: InteractionDelivery,
  createdAt: NonEmptyTrimmedString,
})
export type McpElicitationRequest = Schema.Schema.Type<
  typeof McpElicitationRequest
>

export const McpElicitationReply = Schema.Struct({
  decision: McpElicitationDecision,
  content: Schema.optional(UnknownRecord),
  meta: Schema.optional(Schema.Unknown),
})
export type McpElicitationReply = Schema.Schema.Type<typeof McpElicitationReply>

export interface McpElicitationRequestInput {
  personId: string
  serverId: string
  serverName?: string
  message: string
  question: Question
  meta?: McpElicitationBoundaryValue
  delivery: InteractionDelivery
  runId?: string
  threadId?: string
  sessionId?: never
  chatJid?: string
  requestId?: string
  source?: string
}

export interface McpElicitationReplyInput {
  personId?: string
  requestId: string
  decision: McpElicitationDecision
  content?: McpElicitationBoundaryRecord
  meta?: McpElicitationBoundaryValue
  channelId?: string
  chatJid?: string
  source?: string
}

export class DuplicateRequestError extends Error {
  constructor(requestId: string) {
    super(
      `MCP elicitation request ${requestId} is already pending. Request ids must be unique while pending.`,
    )
    this.name = "McpElicitationDuplicateRequestError"
  }
}

export function isMcpElicitationError(
  err: McpElicitationBoundaryValue,
): boolean {
  const errorName = Predicate.isError(err) ? err.name : undefined
  return (
    err instanceof DuplicateRequestError ||
    errorName === "McpElicitationDuplicateRequestError"
  )
}
