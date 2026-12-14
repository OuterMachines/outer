import {
  type ProgramReplayCall,
  ProgramReplayOutcome,
  type ProgramReplayResult,
  ProgramReplaySnapshot,
} from "@outer/services/execution-surface"
import { RunnerRpcRequestPayloadSchemaByMethod } from "@outer/services/sandbox"
import { programToolCallId } from "@outer/services/tool"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, isNull } from "drizzle-orm"
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import {
  outerProgramReplayCalls,
  outerProgramReplays,
} from "#outer/database/tool-program-lifecycle-tables"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"

const decodeReadings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Finite)),
)
const decodeOutcome = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ProgramReplayOutcome),
)
const decodeValues = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)
const decodeSnapshotOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProgramReplaySnapshot),
)

const notRecording: ProgramReplayResult = {
  operation: "open",
  recording: false,
}

type ReplayAuthority = {
  readonly taskId: string
  readonly attemptId: string
  readonly database: SqliteGatewayDatabaseService
}

function authorityOf(
  context: DistributionRunnerRpcHandlerContext,
  controllerToolCallId: string,
): ReplayAuthority | undefined {
  const live = context.live
  const database = context.sqliteGatewayDatabase
  if (live === undefined || database === undefined) return undefined
  if (controllerToolCallId !== programToolCallId(live.attempt.attemptId))
    return undefined
  return {
    taskId: live.attempt.taskId,
    attemptId: live.attempt.attemptId,
    database,
  }
}

function recordedCalls(authority: ReplayAuthority) {
  return Effect.gen(function* () {
    const rows = yield* authority.database.db
      .select()
      .from(outerProgramReplayCalls)
      .where(eq(outerProgramReplayCalls.taskId, authority.taskId))
      .orderBy(asc(outerProgramReplayCalls.callIndex))
      .all()
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const call: ProgramReplayCall = {
          index: row.callIndex,
          path: row.path,
          inputDigest: row.inputDigest,
          readings: yield* decodeReadings(row.readingsJson),
          ...(row.outcomeJson === null
            ? {}
            : { outcome: yield* decodeOutcome(row.outcomeJson) }),
        }
        return call
      }),
    )
  })
}

function valuesNow(
  context: DistributionRunnerRpcHandlerContext,
  taskId: string,
) {
  return Effect.gen(function* () {
    const values = context.spaceFolderRuntime?.taskValues
    if (values === undefined) return {}
    const kept: Record<string, Schema.Json> = {}
    for (const key of yield* values.keys(taskId)) {
      const loaded = yield* values.load({ taskId, key })
      if (loaded.found) kept[key] = loaded.value ?? null
    }
    return kept
  })
}

function open(
  context: DistributionRunnerRpcHandlerContext,
  authority: ReplayAuthority,
) {
  return Effect.gen(function* () {
    const held = yield* authority.database.db
      .select({ attemptId: outerProgramReplays.attemptId })
      .from(outerProgramReplays)
      .where(eq(outerProgramReplays.taskId, authority.taskId))
      .get()
    const crashed = yield* context.crashedRun ?? Effect.succeed(null)
    const replays =
      held !== undefined &&
      (held.attemptId === authority.attemptId ||
        held.attemptId === crashed?.attemptId)
    if (replays) {
      yield* authority.database.db
        .update(outerProgramReplays)
        .set({ attemptId: authority.attemptId })
        .where(eq(outerProgramReplays.taskId, authority.taskId))
        .run()
      const replay = yield* authority.database.db
        .select({
          valuesJson: outerProgramReplays.valuesJson,
          snapshotJson: outerProgramReplays.snapshotJson,
        })
        .from(outerProgramReplays)
        .where(eq(outerProgramReplays.taskId, authority.taskId))
        .get()
      const decodedSnapshot =
        replay?.snapshotJson === null || replay?.snapshotJson === undefined
          ? Option.none()
          : decodeSnapshotOption(replay.snapshotJson)
      if (replay?.snapshotJson != null && Option.isNone(decodedSnapshot))
        return yield* Effect.fail(
          new Error(
            "This program snapshot needs review before it can be resumed.",
          ),
        )
      const opened: ProgramReplayResult = {
        operation: "open",
        recording: true,
        calls: yield* recordedCalls(authority),
        values: yield* decodeValues(replay?.valuesJson ?? "{}"),
        ...(Option.isSome(decodedSnapshot)
          ? { snapshot: decodedSnapshot.value }
          : {}),
      }
      return opened
    }
    const values = yield* valuesNow(context, authority.taskId)
    const openedAt = DateTime.formatIso(
      DateTime.makeUnsafe(yield* Clock.currentTimeMillis),
    )
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* authority.database.db
          .delete(outerProgramReplayCalls)
          .where(eq(outerProgramReplayCalls.taskId, authority.taskId))
          .run()
        yield* authority.database.db
          .delete(outerProgramReplays)
          .where(eq(outerProgramReplays.taskId, authority.taskId))
          .run()
        yield* authority.database.db
          .insert(outerProgramReplays)
          .values({
            taskId: authority.taskId,
            attemptId: authority.attemptId,
            valuesJson: JSON.stringify(values),
            openedAt,
          })
          .run()
      }),
      authority.database,
    )
    const fresh: ProgramReplayResult = {
      operation: "open",
      recording: true,
      calls: [],
    }
    return fresh
  })
}

function heldBy(authority: ReplayAuthority) {
  return Effect.gen(function* () {
    const held = yield* authority.database.db
      .select({ attemptId: outerProgramReplays.attemptId })
      .from(outerProgramReplays)
      .where(eq(outerProgramReplays.taskId, authority.taskId))
      .get()
    return yield* held?.attemptId === authority.attemptId
      ? Effect.void
      : Effect.fail(
          new Error("This program's record belongs to another Attempt."),
        )
  })
}

export function handleRunnerProgramReplayRpc(
  context: DistributionRunnerRpcHandlerContext,
  payload: Schema.Codec.Encoded<typeof Schema.Unknown>,
): Effect.Effect<ProgramReplayResult, Error> {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      RunnerRpcRequestPayloadSchemaByMethod["host.program_replay.invoke"],
      { onExcessProperty: "error" },
    )(payload)
    const authority = authorityOf(context, request.controllerToolCallId)
    switch (request.operation) {
      case "open":
        return authority === undefined
          ? notRecording
          : yield* open(context, authority)
      case "intend": {
        if (authority === undefined)
          return yield* Effect.fail(
            new Error("Only a program Task's own run is recorded."),
          )
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            yield* heldBy(authority)
            const inserted = yield* authority.database.db
              .insert(outerProgramReplayCalls)
              .values({
                taskId: authority.taskId,
                callIndex: request.call.index,
                path: request.call.path,
                inputDigest: request.call.inputDigest,
                readingsJson: JSON.stringify(request.call.readings),
                outcomeJson: null,
              })
              .onConflictDoNothing()
              .returning({ index: outerProgramReplayCalls.callIndex })
              .get()
            if (!inserted)
              return yield* Effect.fail(
                new Error("This program operation has already been admitted."),
              )
            return yield* Effect.void
          }),
          authority.database,
        )
        const intended: ProgramReplayResult = { operation: "intend" }
        return intended
      }
      case "settle": {
        if (authority === undefined)
          return yield* Effect.fail(
            new Error("Only a program Task's own run is recorded."),
          )
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            yield* heldBy(authority)
            const updated = yield* authority.database.db
              .update(outerProgramReplayCalls)
              .set({ outcomeJson: JSON.stringify(request.outcome) })
              .where(
                and(
                  eq(outerProgramReplayCalls.taskId, authority.taskId),
                  eq(outerProgramReplayCalls.callIndex, request.index),
                  isNull(outerProgramReplayCalls.outcomeJson),
                ),
              )
              .returning({ index: outerProgramReplayCalls.callIndex })
              .get()
            if (!updated)
              return yield* Effect.fail(
                new Error(
                  "This program operation is missing or already settled.",
                ),
              )
            return yield* Effect.void
          }),
          authority.database,
        )
        const settled: ProgramReplayResult = { operation: "settle" }
        return settled
      }
      case "checkpoint": {
        if (authority === undefined)
          return yield* Effect.fail(
            new Error("Only a program Task's own run is recorded."),
          )
        const saved = yield* authority.database.db
          .update(outerProgramReplays)
          .set({ snapshotJson: JSON.stringify(request.snapshot) })
          .where(
            and(
              eq(outerProgramReplays.taskId, authority.taskId),
              eq(outerProgramReplays.attemptId, authority.attemptId),
            ),
          )
          .returning({ attempt: outerProgramReplays.attemptId })
          .get()
        if (!saved)
          return yield* Effect.fail(
            new Error("Only the current Attempt can save a program snapshot."),
          )
        const checkpointed: ProgramReplayResult = { operation: "checkpoint" }
        return checkpointed
      }
    }
    return request satisfies never
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error("This program's record could not be kept.", { cause }),
    ),
  )
}
