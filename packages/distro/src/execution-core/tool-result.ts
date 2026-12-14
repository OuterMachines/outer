import { ModelJsonObjectSchema } from "@outer/gate/contracts/model"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Context, Effect, Option, Schema } from "effect"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { sha256Hex } from "#outer/crypto/hash"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import {
  TaskCallableInvocationOutputSchema,
  type TaskCallableInvocationOutput,
} from "#outer/task/invocation/scheduler-contracts"
import * as Crypto from "@outer/utils/crypto"

export class OuterToolResultCommit extends Context.Service<
  OuterToolResultCommit,
  {
    readonly begin: Effect.Effect<void, Error>
    readonly complete: (
      output: TaskCallableInvocationOutput,
    ) => Effect.Effect<TaskCallableInvocationOutput, Error>
    readonly replay: Effect.Effect<
      TaskCallableInvocationOutput | undefined,
      Error
    >
    readonly commit: (
      taskIds: ReadonlyArray<string>,
      body: Effect.Effect<TaskCallableInvocationOutput, Error>,
    ) => Effect.Effect<TaskCallableInvocationOutput, Error>
  }
>()("@outer/distro/OuterToolResultCommit") {}

export function outerToolResultCommit(
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const conversation = yield* ConversationJournal
    const reader = yield* ConversationReader
    const commits = yield* Effect.serviceOption(ExecutionCoreCommit)
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const toolCallId = invocation.caller.toolCallId
    if (toolCallId === undefined)
      return yield* Effect.fail(
        new Error("An atomic tool result requires its native tool call id."),
      )
    const startedAtMs = yield* Clock.currentTimeMillis
    const startedAt = new Date(startedAtMs).toISOString()
    const key = {
      taskId: invocation.task.taskId,
      attemptId: invocation.caller.attemptId,
      toolCallId,
    }
    const replay = reader.toolCall(key).pipe(
      Effect.flatMap((recorded) =>
        recorded?.value.consequenceGate.source !== "outer_database_tool" ||
        recorded.outputs?.result === undefined ||
        recorded.outputs.result === null
          ? Effect.succeed(undefined)
          : Schema.decodeUnknownEffect(TaskCallableInvocationOutputSchema)(
              recorded.outputs.result,
            ),
      ),
      Effect.mapError(
        (cause) =>
          new Error(
            `The committed tool result is unreadable: ${String(cause)}`,
          ),
      ),
    )
    const begin = conversation
      .beginDatabaseToolCall({ ...key, toolName: invocation.callable.name })
      .pipe(
        Effect.mapError(
          (cause) =>
            new Error(`The database tool could not begin: ${String(cause)}`),
        ),
      )
    const complete = (output: TaskCallableInvocationOutput) =>
      Effect.gen(function* () {
        const previous = yield* replay
        if (previous !== undefined) return previous
        const result = canonicalJson(output)
        const now = yield* Clock.currentTimeMillis
        yield* conversation.commitToolCall({
          inputs: yield* Schema.decodeUnknownEffect(ModelJsonObjectSchema)(
            invocation.arguments,
          ),
          outputs: {
            summary: output.summary,
            result: yield* Schema.decodeUnknownEffect(Schema.Json)(output),
          },
          value: {
            ...key,
            turnIndex: 0,
            name: invocation.callable.name,
            address: invocation.callable.address,
            declarationSource: "published_callable",
            consequenceClass: "unspecified",
            declaredEffects: "unspecified",
            status: "completed",
            disposition: "succeeded",
            startedAt,
            durationMs: Math.max(0, Math.round(now - startedAtMs)),
            result: {
              digest: `sha256:${yield* sha256Hex([result])}`,
              byteLength: new TextEncoder().encode(result).byteLength,
              lineCount: result.split("\n").length,
              recordedByteLength: new TextEncoder().encode(result).byteLength,
              recordedLineCount: result.split("\n").length,
              truncated: false,
              recorded: true,
            },
            hostCrossing: "sync_kernel",
            consequenceGate: { source: "outer_database_tool" },
            evidenceRefs: [...(output.evidenceRefs ?? [])],
          },
        })
        return output
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError(
          (cause) =>
            new Error(`The tool result could not commit: ${String(cause)}`, {
              cause,
            }),
        ),
      )
    return OuterToolResultCommit.of({
      begin,
      replay,
      complete,
      commit: (taskIds, body) => {
        const recorded = Effect.flatMap(replay, (previous) =>
          previous === undefined
            ? Effect.flatMap(body, complete)
            : Effect.succeed(previous),
        )
        return Effect.andThen(
          begin,
          Option.isSome(commits)
            ? commits.value.commit(
                [...new Set([key.taskId, ...taskIds])],
                recorded,
              )
            : withSqliteTransaction(recorded, database),
        ).pipe(
          Effect.mapError((cause) =>
            cause instanceof Error
              ? cause
              : new Error(String(cause), { cause }),
          ),
        )
      },
    })
  })
}

export function completeDatabaseTool(output: TaskCallableInvocationOutput) {
  return Effect.flatMap(Effect.serviceOption(OuterToolResultCommit), (commit) =>
    Option.isNone(commit)
      ? Effect.succeed(output)
      : commit.value.complete(output),
  )
}

export const beginDatabaseTool = Effect.flatMap(
  Effect.serviceOption(OuterToolResultCommit),
  (commit) => (Option.isNone(commit) ? Effect.void : commit.value.begin),
)

export function commitDatabaseTool(
  taskIds: ReadonlyArray<string>,
  body: Effect.Effect<TaskCallableInvocationOutput, Error>,
) {
  return Effect.flatMap(Effect.serviceOption(OuterToolResultCommit), (commit) =>
    Option.isNone(commit) ? body : commit.value.commit(taskIds, body),
  )
}

class OuterToolDecisionResult extends Context.Service<
  OuterToolDecisionResult,
  {
    readonly taskId: string
    readonly complete: Effect.Effect<void, Error>
  }
>()("@outer/distro/OuterToolDecisionResult") {}

export function withDatabaseToolDecision<A, E, R>(input: {
  readonly taskId: string
  readonly output: Effect.Effect<TaskCallableInvocationOutput, Error>
  readonly operation: Effect.Effect<A, E, R>
}) {
  return Effect.flatMap(Effect.serviceOption(OuterToolResultCommit), (commit) =>
    Option.isNone(commit)
      ? input.operation
      : Effect.andThen(commit.value.begin, input.operation).pipe(
          Effect.provideService(OuterToolDecisionResult, {
            taskId: input.taskId,
            complete: input.output.pipe(
              Effect.flatMap(commit.value.complete),
              Effect.asVoid,
            ),
          }),
        ),
  )
}

export function completeTaskDatabaseTool(taskId: string) {
  return Effect.flatMap(
    Effect.serviceOption(OuterToolDecisionResult),
    (decision) =>
      Option.isSome(decision) && decision.value.taskId === taskId
        ? decision.value.complete
        : Effect.void,
  )
}
