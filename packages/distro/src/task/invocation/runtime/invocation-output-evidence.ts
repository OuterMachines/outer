import { MODEL_SCHEMA_VERSION } from "@outer/gate/contracts/model"
import { Effect } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { attemptOutputFromFinalMessage } from "#outer/task/invocation/output-stream"
import {
  type ContinuedAttempt,
  continuedAttemptOf,
} from "#outer/task/invocation/scheduler-internal/model-turn"

export function finalModelCallOf(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly attempt: ContinuedAttempt
  readonly attempts: ReadonlyArray<ContinuedAttempt>
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    if (!(yield* conversations.modelCallRecorded({ taskId: input.taskId })))
      return undefined
    const items = yield* conversations.taskConversation({
      taskId: input.taskId,
      reader: { kind: "task", taskId: input.taskId },
    })
    const answeringAttemptId =
      continuedAttemptOf({
        attempt: input.attempt,
        attempts: input.attempts,
        items,
      }) ?? input.attemptId
    const candidates = items.flatMap((item) => {
      if (
        item.kind !== "model_call" ||
        item.response === null ||
        item.value.attemptId !== answeringAttemptId
      )
        return []
      const output = attemptOutputFromFinalMessage({
        schemaVersion: MODEL_SCHEMA_VERSION,
        content: item.response.content,
        toolCalls: item.response.toolCalls,
        stopReason: item.response.stopReason,
        usage: item.value.usage,
      })
      return output === undefined
        ? []
        : [
            {
              entryId: item.entry.entryId,
              turnIndex: item.value.turnIndex,
              body: output.body,
            },
          ]
    })
    const latest = candidates.reduce<(typeof candidates)[number] | undefined>(
      (best, candidate) =>
        best === undefined || candidate.turnIndex > best.turnIndex
          ? candidate
          : best,
      undefined,
    )
    if (latest === undefined) return undefined
    if (
      candidates.some(
        (candidate) =>
          candidate.turnIndex === latest.turnIndex &&
          candidate.body !== latest.body,
      )
    )
      return yield* Effect.fail(
        new Error(
          `Attempt ${input.attemptId} Attempt ${input.attemptId} has conflicting model calls at turn ${latest.turnIndex}.`,
        ),
      )
    return { entryId: latest.entryId, body: latest.body }
  })
}
