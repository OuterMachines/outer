import {
  SqliteGatewayDatabase,
  SqliteReadSnapshot,
} from "@outer/gate-adapters/sqlite"
import {
  TASK_INSPECTION_VERSION,
  type TaskInspection,
} from "@outer/gate/contracts/task-inspection"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { and, desc, eq, isNull, type SQL } from "drizzle-orm"
import { personRef } from "@outer/gate/contracts/context-identity"
import { JournalReader } from "#outer/journal/read"
import { journalSpaceScope } from "#outer/journal/entry"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import {
  directProgressReads,
  isDoneTask,
  mergingAtTurnEnd,
} from "#outer/task/core/progress"
import {
  readRestrictionDisclosure,
  readTaskReadRestriction,
} from "#outer/task/core/read-restriction-record"
import {
  ExecutionCoreComputer,
  InstanceProcessSchema,
} from "#outer/execution-core/ports"
import {
  executionAttempts,
  executionInstances,
} from "#outer/execution-core/schema"
import { AuthorizedModelEgressService } from "#outer/model-egress/service"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"
import { SpaceFolderRuntimeService } from "#outer/folders/service"

export class InspectionRefused extends Data.TaggedError("InspectionRefused")<{
  readonly code: "not_found" | "invalid_query" | "unavailable"
  readonly message: string
}> {}

export const inspectionNotFound = () =>
  new InspectionRefused({
    code: "not_found",
    message:
      "The requested Task or observation is not available to this reader.",
  })

export const inspectionTime = Clock.currentTimeMillis.pipe(
  Effect.map((at) => new Date(at).toISOString()),
)

export function readInspectionTask(input: {
  readonly personId: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const task = yield* (yield* OuterTaskRepository).getTask(input.taskId)
    if (Option.isNone(task)) return yield* inspectionNotFound()
    const database = yield* SqliteGatewayDatabase
    const journal = yield* JournalReader
    const access = yield* TaskSpaceAccess
    yield* access.requireTask({
      rootId: task.value.rootRef.taskId,
      taskId: input.taskId,
      viewerPrincipal: personRef(input.personId),
      approvedSpaceIds: null,
    })
    yield* journal.requireRead({
      reader: { kind: "person", personId: input.personId },
      scope: journalSpaceScope(task.value.identity.spaceId),
      group: "conversation",
      subject: input.taskId,
      disclosure: readRestrictionDisclosure(
        yield* readTaskReadRestriction(database, input.taskId),
      ),
    })
    return task.value
  }).pipe(
    Effect.catchTags({
      JournalReadRefused: () => Effect.fail(inspectionNotFound()),
      RootSpaceAccessError: (error) =>
        Effect.fail(
          error.code === "unavailable"
            ? new InspectionRefused({
                code: "unavailable",
                message: "Task access is unavailable.",
              })
            : inspectionNotFound(),
        ),
    }),
    Effect.provideService(SqliteReadSnapshot, true),
  )
}

export function inspectTask(input: {
  readonly personId: string
  readonly taskId: string
  readonly attemptId?: string
}) {
  return Effect.gen(function* () {
    const task = yield* readInspectionTask(input)
    const database = yield* SqliteGatewayDatabase
    const selected = yield* database.db
      .select({
        attemptId: executionAttempts.attemptId,
        number: executionAttempts.number,
        executorId: executionAttempts.executorId,
        modelId: executionAttempts.modelId,
        placeId: executionAttempts.placeId,
        computerId: executionAttempts.computerId,
        startedAt: executionAttempts.startedAt,
        endedAt: executionAttempts.endedAt,
        outcome: executionAttempts.outcome,
      })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, input.taskId),
          input.attemptId === undefined
            ? undefined
            : eq(executionAttempts.attemptId, input.attemptId),
        ),
      )
      .orderBy(
        desc(isNull(executionAttempts.outcome)),
        desc(executionAttempts.number),
      )
      .limit(1)
      .get()
    if (input.attemptId !== undefined && selected === undefined)
      return yield* inspectionNotFound()
    const computer = yield* Effect.serviceOption(ExecutionCoreComputer)
    const local =
      selected !== undefined &&
      Option.isSome(computer) &&
      selected.computerId === computer.value.computerId
    const recorded =
      selected === undefined || local
        ? undefined
        : task.attempts.find(
            (attempt) => attempt.attemptId === selected.attemptId,
          )?.place
    const shown =
      selected === undefined || recorded === undefined
        ? selected
        : {
            ...selected,
            placeId: recorded.placeId,
            computerId: recorded.host?.computerId ?? selected.computerId,
          }
    const waiting =
      local && Option.isSome(computer)
        ? computer.value.waiting.get(selected.attemptId)
        : undefined
    const modelOwner = yield* Effect.serviceOption(AuthorizedModelEgressService)
    const modelCalls: TaskInspection["modelCalls"] =
      selected === undefined || !local
        ? {
            status: "unavailable",
            reason:
              selected === undefined ? "not_observed" : "remote_unavailable",
          }
        : Option.isNone(modelOwner)
          ? { status: "unavailable", reason: "not_observed" }
          : {
              status: "available",
              ...(yield* modelOwner.value.inspect({
                taskId: input.taskId,
                attemptId: selected.attemptId,
                limit: 100,
              })),
            }
    const instanceRows = (held: SQL | undefined) =>
      database.db
        .select({
          instanceId: executionInstances.instanceId,
          harness: executionInstances.harness,
          lastUsedAt: executionInstances.lastUsedAt,
          processesJson: executionInstances.processesJson,
        })
        .from(executionInstances)
        .where(held)
        .limit(2)
        .all()
    const heldByAttempt =
      selected === undefined
        ? []
        : yield* instanceRows(
            eq(executionInstances.liveAttemptId, selected.attemptId),
          )
    const instances =
      heldByAttempt.length > 0
        ? heldByAttempt
        : yield* instanceRows(
            and(
              isNull(executionInstances.liveAttemptId),
              eq(executionInstances.keptForTaskId, input.taskId),
            ),
          )
    let processTruncated = false
    const place = yield* Effect.forEach(instances.slice(0, 1), (instance) =>
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Array(InstanceProcessSchema)),
      )(instance.processesJson).pipe(
        Effect.map((processes) => {
          if (processes.length > 100) processTruncated = true
          return {
            instanceId: instance.instanceId,
            harness: instance.harness,
            lastUsedAt: instance.lastUsedAt,
            processes: processes.slice(0, 100),
          }
        }),
      ),
    )
    const dependencyIds: string[] = []
    for (const dependency of task.dependsOn.slice(0, 100)) {
      const visible = yield* readInspectionTask({
        personId: input.personId,
        taskId: dependency.taskId,
      }).pipe(
        Effect.as(true),
        Effect.catchTag("InspectionRefused", (error) =>
          error.code === "not_found"
            ? Effect.succeed(false)
            : Effect.fail(error),
        ),
      )
      if (visible) dependencyIds.push(dependency.taskId)
    }
    const merging = yield* mergingAtTurnEnd(
      task,
      directProgressReads(database),
    ).pipe(Effect.orElseSucceed(() => false))
    const snapshot: TaskInspection = {
      schemaVersion: TASK_INSPECTION_VERSION,
      observedAt: yield* inspectionTime,
      recordingExclusions: [
        ...Object.values(yield* resolveOuterRuntimeRoots),
        database.path,
        `${database.path}-wal`,
        `${database.path}-shm`,
        `${database.path}-journal`,
      ],
      task: {
        taskId: task.taskId,
        rootTaskId: task.rootRef.taskId,
        spaceId: task.identity.spaceId,
        lifecycle:
          task.settlement?.lifecycle ??
          (isDoneTask(task) && !merging ? "done" : "open"),
        outcome: task.settlement?.terminalOutcome?.kind ?? null,
        updatedAt: task.updatedAt,
      },
      attempt: shown ?? null,
      placement: local
        ? {
            status: "available",
            waiting:
              waiting === undefined
                ? null
                : { reason: waiting.reason, acceptedAt: waiting.acceptedAt },
          }
        : {
            status: "unavailable",
            reason:
              selected === undefined ? "not_observed" : "remote_unavailable",
          },
      dependencies: {
        taskIds: dependencyIds,
        truncated: task.dependsOn.length > 100,
      },
      modelCalls,
      place: {
        folder: (yield* (yield* SpaceFolderRuntimeService).taskFolder(
          input.taskId,
        )).folder,
        instances: place,
        truncated: instances.length > 1 || processTruncated,
        liveness: { status: "unavailable", reason: "not_observed" },
      },
      coverage: {
        consistency: "independent_reads",
        operationTimings: { status: "unavailable", reason: "not_observed" },
        exactModelRequest: { status: "unavailable", reason: "not_retained" },
        toolLiveness: { status: "unavailable", reason: "not_observed" },
        history: "on_demand",
      },
    }
    return snapshot
  }).pipe(Effect.provideService(SqliteReadSnapshot, true))
}
