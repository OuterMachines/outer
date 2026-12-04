import { Predicate, Schema } from "effect"
import { AppSocketChannelReceiveOutcomeSchema } from "@outer/gate/contracts/app-socket-rpc"
import { OUTER_TOOL_ADDRESS_PREFIX } from "@outer/gate/contracts/callable-admission"
import { alwaysOnTaskMetadata } from "@outer/gate/contracts/space-places"
import type { TaskRecord } from "@outer/gate/contracts/task"

export const TASK_RECEIVES_CHANNEL_KEY = "receivesChannel"

export const RECEIVE_MESSAGES_TOOL = "receive_messages"

export const RECEIVE_MESSAGES_TOOL_ADDRESS = `${OUTER_TOOL_ADDRESS_PREFIX}${RECEIVE_MESSAGES_TOOL}`

export const CHANNEL_RECEIVE_WINDOW_MS = 25 * 60_000

export const CHANNEL_RECEIVE_WINDOWS_PER_ATTEMPT = 12

export const CHANNEL_RECEIVE_RUN_LIMIT_MS =
  CHANNEL_RECEIVE_WINDOW_MS * CHANNEL_RECEIVE_WINDOWS_PER_ATTEMPT + 10 * 60_000

export function taskReceivesChannel(
  task: Pick<TaskRecord, "metadata">,
): string | undefined {
  const channel = task.metadata?.[TASK_RECEIVES_CHANNEL_KEY]
  return Predicate.isString(channel) && channel.trim().length > 0
    ? channel
    : undefined
}

export function receiverTaskMetadata(
  metadata: TaskRecord["metadata"],
  channelId: string,
) {
  return alwaysOnTaskMetadata({
    ...metadata,
    [TASK_RECEIVES_CHANNEL_KEY]: channelId,
  })
}

export const ReceiveMessagesInputSchema = Schema.Struct({}).annotate({
  identifier: "ReceiveMessagesInput",
})

export const ReceiveMessagesOutcomeSchema = Schema.Union([
  AppSocketChannelReceiveOutcomeSchema,
  Schema.Literals(["moved", "unavailable"]),
])
export type ReceiveMessagesOutcome = Schema.Schema.Type<
  typeof ReceiveMessagesOutcomeSchema
>

export const ReceiveMessagesResultSchema = Schema.Struct({
  outcome: ReceiveMessagesOutcomeSchema,
  received: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  summary: Schema.String,
}).annotate({ identifier: "ReceiveMessagesResult" })
export type ReceiveMessagesResult = Schema.Schema.Type<
  typeof ReceiveMessagesResultSchema
>

export function receiveWindowEndsAttempt(outcome: ReceiveMessagesOutcome) {
  return outcome !== "elapsed"
}
