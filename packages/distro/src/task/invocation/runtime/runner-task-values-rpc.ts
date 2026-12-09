import { RunnerRpcRequestPayloadSchemaByMethod } from "@outer/services/sandbox"
import type { TaskValueResult } from "@outer/services/execution-surface"
import { Effect, Schema } from "effect"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"

function exactValueAuthority(context: DistributionRunnerRpcHandlerContext) {
  const live = context.live
  const folders = context.spaceFolderRuntime
  if (!live || !folders)
    return Effect.fail(
      new Error(
        "Stored values need one live Task Attempt and the computer's Folder store.",
      ),
    )
  return Effect.succeed({
    taskId: live.attempt.taskId,
    attemptId: live.attempt.attemptId,
    values: folders.taskValues,
  })
}

export function handleRunnerTaskValuesRpc(
  context: DistributionRunnerRpcHandlerContext,
  payload: Schema.Codec.Encoded<typeof Schema.Unknown>,
): Effect.Effect<TaskValueResult, Error> {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      RunnerRpcRequestPayloadSchemaByMethod["host.task_values.invoke"],
      { onExcessProperty: "error" },
    )(payload)
    const authority = yield* exactValueAuthority(context)
    switch (request.operation) {
      case "keys":
        return {
          operation: "keys" as const,
          keys: yield* authority.values.keys(authority.taskId),
        }
      case "load": {
        const loaded = yield* authority.values.load({
          taskId: authority.taskId,
          key: request.key,
        })
        return loaded.found
          ? {
              operation: "load" as const,
              key: request.key,
              found: true,
              value: loaded.value,
            }
          : { operation: "load" as const, key: request.key, found: false }
      }
      case "store":
        yield* authority.values.store({
          taskId: authority.taskId,
          attemptId: authority.attemptId,
          key: request.key,
          value: request.value,
        })
        return { operation: "store" as const, key: request.key }
    }
    return request satisfies never
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error("The Task's stored values could not be reached.", {
            cause,
          }),
    ),
  )
}
