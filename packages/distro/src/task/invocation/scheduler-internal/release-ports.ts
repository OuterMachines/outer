import {
  TaskDependencyInputSchema,
  TaskRecordSchema,
  type TaskAttemptMetrics,
  type TaskAttemptRef,
  type TaskRecord,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { dependencyResultFields } from "@outer/invocation-kernel/scheduler/internal/attempt-input"
import { eq } from "drizzle-orm"
import { Clock, Effect, Schema, Struct, type Types } from "effect"
import { planAttempt, UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  ExecutionCoreTaskError,
  type AttemptRow,
  type ConsumedInput,
  type HeldUnder,
  type OwnStep,
  type ReleasedStart,
  type ReleaseView,
  type TurnAdmission,
} from "#outer/execution-core/ports"
import { attemptResourceGrantOf } from "#outer/task/resources/attempt-resource-grant"
import {
  programLanguageOf,
  TASK_EXECUTOR_DECLARATIONS,
} from "@outer/gate/contracts/task-execution"
import type { TaskRowStatus } from "#outer/execution-core/task-row-schema"
import { executionDependencies } from "#outer/execution-core/schema"
import { asksToRunAgainOutside } from "#outer/database/sqlite-transaction"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  journalHeldElsewhereIn,
  journalSeatRefusedIn,
} from "#outer/journal/commit-refusal"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import {
  awaitedSources,
  coreGates,
  gatesWaiting,
  ownWakePending,
  pendingResults,
  startGatesOf,
} from "#outer/task/core/dependency-gates"
import { untriedOutboxSources } from "#outer/journal/command-outbox"
import {
  hostGateRefusal,
  latestOwnAttempt,
  type TaskProgressDecision,
  wakesOnEach,
} from "#outer/task/core/progress"
import { latestAttemptOf, queuedInputsOf } from "#outer/execution-core/rows"
import {
  filterAuthoritativeQueuedInputs,
  settleRequestOf,
  turnEndRequestOf,
} from "#outer/execution-core/turn-end-requests"
import { spaceArchived } from "#outer/spaces/space-archive"
import type { TaskCommandServiceApi } from "#outer/task/commands/service"
import { attemptExecutionOf } from "#outer/task/invocation/scheduler-internal/attempt-input"
import type * as Crypto from "@outer/utils/crypto"

export const RELEASED_DISPLAY_GROUP = "released"

const ExecutorKindSchema = Schema.NullOr(
  Schema.Literals(["agent", "program", "person"]),
)

const ReleasedDefinitionRow = Schema.Struct({
  goalRevision: Schema.String,
  definition: Schema.fromJsonString(
    TaskRecordSchema.mapFields(
      Struct.pick(["executor", "executionSelection", "lineage"]),
    ),
  ),
})
const decodeReleasedDefinition = Schema.decodeUnknownEffect(
  ReleasedDefinitionRow,
)

const ReleaseRow = Schema.Struct({
  definition: Schema.fromJsonString(
    TaskRecordSchema.mapFields(
      Struct.pick([
        "executor",
        "external",
        "declaration",
        "lineage",
        "wake",
        "metadata",
      ]),
    ),
  ),
})
const decodeReleaseRow = Schema.decodeUnknownEffect(ReleaseRow)

const StartedTaskRow = Schema.Struct({
  taskId: Schema.String,
  rootId: Schema.String,
  personId: Schema.String,
  spaceId: Schema.String,
  definition: Schema.fromJsonString(
    TaskRecordSchema.mapFields(
      Struct.pick([
        "executor",
        "executionSelection",
        "budgets",
        "lineage",
        "authority",
      ]),
    ),
  ),
  held: Schema.fromJsonString(
    TaskRecordSchema.mapFields(Struct.pick(["resources", "goalRef"])),
  ),
})
const decodeStartedTaskRow = Schema.decodeUnknownEffect(StartedTaskRow)

const decodeAdmittedDefinition = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      executor: Schema.optional(
        Schema.NullOr(Schema.Struct({ kind: Schema.optional(Schema.Unknown) })),
      ),
    }),
  ),
)

const EMPTY_ATTEMPTS = "[]"

const dependencyRowsHeld = tableReadFamily<boolean>(1024)

type StartedTask = Pick<
  TaskRecord,
  | "taskId"
  | "rootRef"
  | "identity"
  | "goalRef"
  | "executor"
  | "executionSelection"
  | "budgets"
  | "resources"
  | "authority"
  | "lineage"
>

function closedAsOf(status: TaskRowStatus) {
  return status === "succeeded" || status === "failed" || status === "canceled"
    ? status
    : null
}

function failure(message: string) {
  return (cause: unknown) => new ExecutionCoreTaskError({ message, cause })
}

export function awaitsFirstStart(
  sqlite: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return cachedTaskRow(sqlite, taskId).pipe(
    Effect.map(
      (held) =>
        held !== undefined &&
        held.attempts === EMPTY_ATTEMPTS &&
        held.row.status !== "stopped" &&
        closedAsOf(held.row.status) === null,
    ),
  )
}

export function makeReleasePorts(deps: {
  readonly sqlite: SqliteGatewayDatabaseService
  readonly kernel: Pick<
    TaskCommandServiceApi,
    "advanceTask" | "recordStart" | "settleTask"
  >
  readonly runsElsewhere: (
    taskId: string,
  ) => Effect.Effect<boolean, ExecutionCoreTaskError>
  readonly random: Crypto.Crypto
  readonly emptyMetrics: (input: {
    readonly startedAt: string
  }) => Effect.Effect<TaskAttemptMetrics>
  readonly heldBy: (
    taskId: string,
  ) => Effect.Effect<HeldUnder | null, ExecutionCoreTaskError>
  readonly firstStartRefused: (
    taskId: string,
  ) => Effect.Effect<string | null, ExecutionCoreTaskError>
}) {
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )
  const releaseRowOf = (taskId: string) =>
    Effect.gen(function* () {
      const held = yield* cachedTaskRow(deps.sqlite, taskId)
      if (held === undefined) return null
      const { row } = held
      const read = yield* decodeReleaseRow({ definition: row.definitionJson })
      return {
        ...read.definition,
        taskId,
        parentId: row.parentId,
        status: row.status,
        attempted: held.attempts !== EMPTY_ATTEMPTS,
      }
    })
  const refusedAsFirst = (task: {
    readonly taskId: string
    readonly attempted: boolean
    readonly metadata?: TaskRecord["metadata"]
  }) =>
    task.attempted ||
    task.metadata === undefined ||
    !("delegatedAuthority" in task.metadata)
      ? Effect.succeed(null)
      : deps.firstStartRefused(task.taskId)

  const startingAgain = (task: {
    readonly taskId: string
    readonly status: TaskRowStatus
  }) =>
    task.status !== "running"
      ? Effect.succeed(false)
      : latestAttemptOf(task.taskId).pipe(
          Effect.map((latest) => latest?.outcome === "crashed"),
          Effect.provideService(SqliteGatewayDatabase, deps.sqlite),
        )

  const view = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* releaseRowOf(taskId)
      if (task === null) return null
      const { gates, upstream } = yield* startGatesOf({
        database: deps.sqlite,
        task,
        at: yield* now,
        open: true,
      })
      const closedAs = closedAsOf(task.status)
      const refused = hostGateRefusal({
        task: { dependsOn: gates.map((gate) => gate.dependency) },
        upstream,
      })
      const under = closedAs === null ? yield* deps.heldBy(taskId) : null
      const held =
        closedAs === null &&
        (task.status === "stopped" ||
          task.status === "crashed" ||
          (yield* startingAgain(task)) ||
          (under !== null && (under.budget !== true || refused === undefined)))
      const hostHolds = gates.some((gate) => {
        const source = upstream.get(gate.dependency.taskId)
        return (
          source?.settlement === null &&
          (source.hostWait === true ||
            (source.hostRaised === true && !task.attempted))
        )
      })
      const released: ReleaseView = {
        taskId,
        closedAs,
        held,
        wakesEach: wakesOnEach(task),
        attempted: task.attempted,
        parentTaskId: task.parentId,
        startsFromGates:
          task.external === undefined &&
          !hostHolds &&
          (closedAs !== null || (yield* refusedAsFirst(task)) === null) &&
          refused === undefined,
        gates: coreGates(
          gates,
          yield* untriedOutboxSources(deps.sqlite, {
            kind: "task.return",
            target: taskId,
            sources: closedAs === null ? awaitedSources(gates) : [],
          }),
        ),
      }
      return released
    }).pipe(
      Effect.mapError(failure(`Task ${taskId}'s release could not be read.`)),
    )

  const stepOf = (decision: TaskProgressDecision) =>
    Effect.gen(function* () {
      switch (decision.kind) {
        case "settle":
          return { kind: "closed" } satisfies OwnStep
        case "finishing":
          return decision.outcome === "succeeded" ||
            decision.cancel.length === 0
            ? ({ kind: "none" } satisfies OwnStep)
            : ({
                kind: "cancel-children",
                reason: `Its parent Task ${decision.outcome === "failed" ? "failed" : "was canceled"}.`,
              } satisfies OwnStep)
        case "start":
        case "open":
          return { kind: "none" } satisfies OwnStep
      }
      return decision satisfies never
    })

  const holdsUnreadTurn = (task: TaskView) =>
    Effect.gen(function* () {
      if (task.external !== undefined) return false
      const relevant = (yield* queuedInputsOf(task.taskId)).filter(
        (entry) => entry.kind === "turn" || entry.kind === "event",
      )
      if (relevant.length === 0) return false
      const latest = latestOwnAttempt(task)
      const settlesOnOwn =
        latest?.settlement?.terminalOutcome?.kind === "succeeded" &&
        !(task.standing === true && task.declaration !== undefined) &&
        ((yield* turnEndRequestOf(latest.attemptId))?.settle === true ||
          (yield* settleRequestOf(task.taskId)) !== null)
      if (
        settlesOnOwn &&
        filterAuthoritativeQueuedInputs(relevant, task.content.turns).length ===
          0
      )
        return false
      const released = yield* view(task.taskId)
      return (
        released !== null &&
        released.startsFromGates &&
        !released.held &&
        (latest !== undefined ||
          !released.gates.some((gate) => gate.result === null))
      )
    })

  const unreadStart = (task: TaskView, turns: ReadonlyArray<ConsumedInput>) =>
    Effect.gen(function* () {
      if (
        (yield* spaceArchived(task.spaceRef.spaceId)) ||
        (yield* deps.runsElsewhere(task.taskId))
      )
        return { kind: "none" } satisfies OwnStep
      return {
        kind: "start",
        inputs: turns,
      } satisfies OwnStep
    })

  const goalStart = (task: TaskView) =>
    Effect.gen(function* () {
      const released = yield* view(task.taskId)
      return released === null ||
        released.closedAs !== null ||
        released.held ||
        !released.startsFromGates ||
        released.gates.some(
          (gate) => gate.result === null && !gate.commandChild,
        )
        ? ({ kind: "none" } satisfies OwnStep)
        : yield* unreadStart(task, [])
    })

  const decide = (taskId: string) =>
    Effect.gen(function* () {
      const { task, decision } = yield* deps.kernel.advanceTask({ taskId })
      const refusal =
        task.settlement === null
          ? yield* refusedAsFirst({
              taskId,
              attempted: task.attempts.length > 0,
              metadata: task.metadata,
            })
          : null
      if (refusal !== null) {
        yield* deps.kernel.settleTask({
          taskId,
          outcome: "failed",
          summary: refusal,
        })
        return { kind: "closed" } satisfies OwnStep
      }
      if (decision.kind === "open" && (yield* holdsUnreadTurn(task)))
        return yield* unreadStart(task, [])
      if (decision.kind === "start") return yield* goalStart(task)
      return yield* stepOf(decision)
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.sqlite),
      Effect.catch((cause) =>
        !asksToRunAgainOutside(cause) &&
        (journalHeldElsewhereIn(cause) || journalSeatRefusedIn(cause))
          ? Effect.succeed<OwnStep>({ kind: "none" })
          : Effect.fail(
              failure(`Task ${taskId}'s own next step could not be decided.`)(
                cause,
              ),
            ),
      ),
    )

  const released = (taskId: string, at: string) =>
    Effect.gen(function* () {
      const found = yield* cachedTaskRow(deps.sqlite, taskId)
      if (found === undefined)
        return yield* new ExecutionCoreTaskError({
          message: `Task ${taskId} is not held here, so nothing is released to it.`,
        })
      const row = yield* decodeReleasedDefinition({
        goalRevision: found.row.goalRevisionId,
        definition: found.row.definitionJson,
      })
      const results: ReadonlyArray<ConsumedInput> = (yield* dependsOnRows(
        taskId,
      ))
        ? pendingResults(
            (yield* startGatesOf({
              database: deps.sqlite,
              task: { taskId, lineage: row.definition.lineage },
              at,
              open: true,
            })).gates,
          ).map(
            (result): ConsumedInput => ({
              kind: "result",
              ref: result.releaseRef,
            }),
          )
        : []
      const selection = row.definition.executionSelection.selection
      const attemptId = `attempt:${yield* deps.random.randomUUIDv4}`
      const grantId = `invocation-resource-grant:${yield* deps.random.randomUUIDv4}`
      const plan = planAttempt({
        grantId,
        executor: {
          executorId:
            selection?.processorId ?? row.definition.executor?.kind ?? "agent",
          modelId: selection?.modelRouteRef.routeId ?? null,
          selection: selection ?? null,
        },
        goalRevision: row.goalRevision,
        account: null,
        promptRef: null,
        tools: [],
        folders: [],
        budgets: [],
        authorityRefs: [],
      })
      const start: ReleasedStart = {
        attemptId,
        plan: {
          ...plan,
          placeId: UNPLACED_PLACE,
          grant: { ...plan.grant, modelRoute: null },
        },
        results,
      }
      return start
    }).pipe(
      Effect.mapError(
        failure(`Task ${taskId}'s released Attempt could not be planned.`),
      ),
    )

  const releasedView = (input: {
    readonly task: StartedTask
    readonly attempt: AttemptRow
    readonly executorId: string
    readonly grantId: string
    readonly inputs: ReadonlyArray<ConsumedInput>
  }) =>
    Effect.gen(function* () {
      const refs = input.inputs.flatMap((entry) =>
        entry.kind === "result" ? [entry.ref] : [],
      )
      const results =
        refs.length === 0
          ? []
          : (yield* startGatesOf({
              database: deps.sqlite,
              task: input.task,
              at: input.attempt.startedAt,
              open: true,
            })).gates.flatMap((gate) =>
              gate.result !== null && refs.includes(gate.result.releaseRef)
                ? [gate.result]
                : [],
            )
      const attemptGrant = yield* attemptResourceGrantOf({
        task: input.task,
        grantId: input.grantId,
        attemptId: input.attempt.attemptId,
        authorityRefs: [],
        capabilityCeiling: [],
        requestedDeadlineAt: null,
        cancellationRef: `cancellation:${input.attempt.attemptId}`,
        issuedAt: input.attempt.startedAt,
      }).pipe(Effect.provideService(SqliteGatewayDatabase, deps.sqlite))
      const execution = attemptExecutionOf(
        {
          taskId: input.task.taskId,
          idempotencyKey: `released:${input.attempt.attemptId}`,
          evidenceRefs: [],
        },
        { ...input.task, attempts: [] },
        attemptGrant,
      )
      const selection = input.task.executionSelection.selection
      const projected = dependencyResultFields({ results })
      const language = programLanguageOf(input.task.executor)
      const view: Types.Mutable<TaskAttemptRef> = {
        attemptId: input.attempt.attemptId,
        taskId: input.task.taskId,
        goalRef: input.task.goalRef,
        execution,
        executor:
          input.task.executor?.kind === "program"
            ? {
                kind: "program",
                ...(language === undefined ? {} : { language }),
              }
            : {
                kind: "agent",
                harness: selection?.processorId ?? input.executorId,
                model:
                  selection?.modelRouteRef.routeId ??
                  input.attempt.modelId ??
                  input.executorId,
                thinking:
                  selection?.reasoning.kind === "set"
                    ? selection.reasoning.value
                    : "default",
                speed:
                  selection === undefined || selection.speed.kind === "standard"
                    ? "standard"
                    : selection.speed.serviceTierId,
              },
        display: {
          label: input.executorId,
          groupId: RELEASED_DISPLAY_GROUP,
          groupLabel: "Released",
          detail: input.executorId,
          source: "host",
        },
        metrics: yield* deps.emptyMetrics({
          startedAt: input.attempt.startedAt,
        }),
        status: "running",
        sequence: 0,
        settlement: null,
        staleDispositionDiagnostics: [],
        evidenceRefs: [],
      }
      if (results.length > 0)
        view.dependencyResults = yield* Schema.decodeUnknownEffect(
          Schema.Array(TaskDependencyInputSchema),
          { onExcessProperty: "ignore" },
        )(projected["dependencyResults"])
      return view
    })

  const recordStarted = (input: {
    readonly attempt: AttemptRow
    readonly executorId: string
    readonly grantId: string
    readonly inputs: ReadonlyArray<ConsumedInput>
  }) =>
    Effect.gen(function* () {
      const found = yield* cachedTaskRow(deps.sqlite, input.attempt.taskId)
      if (found === undefined)
        return yield* new ExecutionCoreTaskError({
          message: `Task ${input.attempt.taskId} is not held here.`,
        })
      const row = yield* decodeStartedTaskRow({
        taskId: found.row.taskId,
        rootId: found.row.rootId,
        personId: found.row.personId,
        spaceId: found.row.spaceId,
        definition: found.row.definitionJson,
        held: `{"resources":${found.row.resourcesJson},"goalRef":${JSON.stringify(
          {
            rootId: found.row.rootId,
            taskId: found.row.taskId,
            revisionId: found.row.goalRevisionId,
          },
        )}}`,
      })
      const task: StartedTask = {
        ...row.definition,
        ...row.held,
        taskId: row.taskId,
        rootRef: { kind: "task", taskId: row.rootId },
        identity: { personId: row.personId, spaceId: row.spaceId },
      }
      return yield* deps.kernel.recordStart(
        yield* releasedView({ ...input, task }),
      )
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof ExecutionCoreTaskError
          ? cause
          : failure(
              `Released Attempt ${input.attempt.attemptId} could not be shown on its Task.`,
            )(cause),
      ),
    )

  const admitted = (taskId: string) =>
    Effect.gen(function* () {
      const found = yield* cachedTaskRow(deps.sqlite, taskId)
      if (found === undefined) return undefined
      const definition = yield* decodeAdmittedDefinition(
        found.row.definitionJson,
      )
      return {
        spaceId: found.row.spaceId,
        status: found.row.status,
        executor: definition.executor?.kind ?? null,
        gated: yield* dependsOnRows(taskId),
      }
    })

  const dependsOnRows = (taskId: string) =>
    dependencyRowsHeld(deps.sqlite).read(
      taskId,
      "",
      deps.sqlite.db
        .select({ taskId: executionDependencies.dependentTaskId })
        .from(executionDependencies)
        .where(eq(executionDependencies.dependentTaskId, taskId))
        .limit(1)
        .get()
        .pipe(Effect.map((row) => row !== undefined)),
    )

  const gatesOf = (taskId: string) =>
    Effect.gen(function* () {
      const found = yield* releaseRowOf(taskId)
      if (found === null) return { gatesWait: false, askRefused: false }
      const { gates, upstream } = yield* startGatesOf({
        database: deps.sqlite,
        task: found,
        at: yield* now,
        open: true,
      })
      return {
        gatesWait:
          gatesWaiting(gates) && !wakesOnEach(found) && !ownWakePending(gates),
        askRefused:
          hostGateRefusal({
            task: { dependsOn: gates.map((gate) => gate.dependency) },
            upstream,
          }) !== undefined,
      }
    })

  const admits = (taskId: string) =>
    Effect.gen(function* () {
      const row = yield* admitted(taskId)
      if (row === undefined) return null
      const executor = yield* Schema.decodeUnknownEffect(ExecutorKindSchema)(
        row.executor,
      )
      const admission: TurnAdmission = {
        spaceId: row.spaceId,
        closed: closedAsOf(row.status) !== null,
        archived: yield* spaceArchived(row.spaceId),
        takesSteers:
          TASK_EXECUTOR_DECLARATIONS[executor ?? "agent"].takesSteers,
        gates: !row.gated
          ? Effect.succeed({ gatesWait: false, askRefused: false })
          : gatesOf(taskId).pipe(
              Effect.provideService(SqliteGatewayDatabase, deps.sqlite),
              Effect.mapError(
                failure(
                  `Whether Task ${taskId}'s gates hold a turn could not be read.`,
                ),
              ),
            ),
      }
      return admission
    }).pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.sqlite),
      Effect.mapError(
        failure(`Whether Task ${taskId} takes a turn could not be read.`),
      ),
    )

  return { view, decide, released, recordStarted, admits }
}
