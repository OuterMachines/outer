import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
} from "@outer/gate/contracts/admit-submission"
import { SPACE_WIDE_TASK_FOLDER_SCOPE } from "@outer/gate/contracts/space-folders"
import type { TaskView } from "@outer/gate/contracts/task"
import type { TaskForkedTurns } from "@outer/gate/contracts/task-execution"
import { and, eq, isNotNull, isNull } from "drizzle-orm"
import {
  Cause,
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  type Types,
} from "effect"
import { carryTaskBranches } from "#outer/folders/branches/ended"
import { folderUses } from "#outer/folders/copy-on-edit/schema"
import { setAsideFromTaskFolder } from "#outer/folders/copy-on-edit/task-folder"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import { outerScheduleRootLifts } from "#outer/database/schedule-root-lift-schema"
import { executionDependencies } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import type { ConversationReaderApi } from "#outer/conversation/conversation-reader"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { settledConversation } from "#outer/task/composition/forked-turns"
import type { AdmitSubmissionCommandServiceApi } from "#outer/roots/admit-submission-command"
import type { TaskCommandServiceApi } from "#outer/task/commands/service"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import type { TaskQueryApi } from "#outer/task/queries/service"
import type * as Crypto from "@outer/utils/crypto"

const SCHEDULE_OWN_ROOT_SOURCE = "schedule.own-root"

type ScheduleOwnRootDependencies = {
  readonly database: SqliteGatewayDatabaseService
  readonly admissions: Pick<AdmitSubmissionCommandServiceApi, "accept">
  readonly commands: Pick<
    TaskCommandServiceApi,
    "addDependencies" | "dropDependency" | "followSettledTask" | "settleTask"
  >
  readonly queries: Pick<TaskQueryApi, "getTask">
  readonly conversations: Pick<ConversationReaderApi, "threadConversation">
  readonly folders: Option.Option<
    Pick<SpaceFolderRuntimeServiceApi, "taskFolder">
  >
  readonly fileSystem: FileSystem.FileSystem
  readonly path: Path.Path
}

function carryEditCopies(input: {
  readonly deps: ScheduleOwnRootDependencies
  readonly from: string
  readonly to: string
}) {
  return Effect.gen(function* () {
    const { deps } = input
    if (Option.isNone(deps.folders)) return
    yield* carryTaskBranches({ from: input.from, to: input.to }).pipe(
      Effect.provideService(SqliteGatewayDatabase, deps.database),
    )
    const copies = yield* deps.database.db
      .select({ copyId: folderUses.copyId, path: folderUses.path })
      .from(folderUses)
      .where(
        and(
          eq(folderUses.taskId, input.from),
          eq(folderUses.scope, "task"),
          isNull(folderUses.retiredAt),
        ),
      )
      .all()
    if (copies.length === 0) return
    const target = yield* deps.folders.value.taskFolder(input.to)
    yield* deps.fileSystem.makeDirectory(target.folder, { recursive: true })
    for (const copy of copies) {
      if (!(yield* deps.fileSystem.exists(copy.path))) continue
      const moved = target.link(deps.path.basename(copy.path))
      yield* setAsideFromTaskFolder({
        entry: moved,
        privateFolder: target.privateFolder,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, deps.fileSystem),
        Effect.provideService(Path.Path, deps.path),
      )
      yield* deps.fileSystem.rename(copy.path, moved)
      yield* deps.database.db
        .update(folderUses)
        .set({ taskId: input.to, path: moved })
        .where(eq(folderUses.copyId, copy.copyId))
        .run()
    }
  })
}

export function liftedSchedule(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return input.database.db
    .select({ liftedTo: outerScheduleRootLifts.liftedTo })
    .from(outerScheduleRootLifts)
    .where(
      and(
        eq(outerScheduleRootLifts.taskId, input.taskId),
        isNotNull(outerScheduleRootLifts.liftedTo),
      ),
    )
    .get()
    .pipe(Effect.map((row) => row !== undefined))
}

function keptScheduleUnderAParent(task: TaskView) {
  return (
    task.settlement === null &&
    task.declaration === undefined &&
    task.detached === true &&
    task.standing === true &&
    (task.triggers?.length ?? 0) > 0 &&
    task.rootRef.taskId !== task.taskId &&
    parentTaskIdOf(task) !== undefined
  )
}

function ownRootPlan(input: {
  readonly task: TaskView
  readonly creatorId: string
  readonly at: string
  readonly carried: TaskForkedTurns | undefined
}): AdmitSubmissionCommand["task"] {
  const { task } = input
  const plan: Types.Mutable<AdmitSubmissionCommand["task"]> = {
    goal: task.goalContent,
    standing: true,
    lineage: [
      {
        relation: "started_from",
        rootRef: task.rootRef,
        taskRef: { kind: "task", taskId: input.creatorId },
        evidenceRefs: [],
        createdAt: input.at,
      },
    ],
    returnTo: { taskId: input.creatorId, rootRef: task.rootRef },
    triggers: (task.triggers ?? []).map((trigger) => ({
      key: trigger.key,
      source: trigger.source,
      ...(trigger.instructions === undefined
        ? {}
        : { instructions: trigger.instructions }),
    })),
  }
  if (task.title !== undefined) plan.title = task.title
  if (task.statusLine !== undefined) plan.statusLine = task.statusLine
  if (task.instructions !== undefined) plan.instructions = task.instructions
  if (task.budgets !== undefined) plan.budgets = task.budgets
  if (task.wake !== undefined) plan.wake = task.wake
  if (task.tools !== undefined) plan.tools = task.tools
  if (task.executor !== undefined) plan.executor = task.executor
  if (task.startFolderId !== undefined) plan.startFolderId = task.startFolderId
  if (task.cwd !== undefined) plan.cwd = task.cwd
  if (task.replyOnly !== undefined) plan.replyOnly = task.replyOnly
  if (task.place !== undefined) plan.place = task.place
  if (input.carried !== undefined) plan.forkTurns = input.carried
  if (task.consequenceClass !== undefined)
    plan.consequenceClass = task.consequenceClass
  const selection = task.executionSelection
  if (selection.source !== "default_fallback")
    plan.executionSelection = {
      source: selection.source,
      ...(selection.selection === undefined
        ? {}
        : { selection: selection.selection }),
    }
  return plan
}

function withRunResults(
  task: TaskView,
  carried: TaskForkedTurns | undefined,
): TaskForkedTurns | undefined {
  const copied = [...(carried?.copied ?? [])]
  const said = new Set(copied.map((turn) => turn.text))
  for (const attempt of task.attempts) {
    const summary = attempt.settlement?.terminalOutcome?.summary?.trim()
    if (summary === undefined || summary.length === 0 || said.has(summary))
      continue
    said.add(summary)
    copied.push({ speaker: "task", text: summary })
  }
  return copied.length === 0
    ? undefined
    : { fromTaskId: task.taskId, turns: "all", copied }
}

function liftOne(deps: ScheduleOwnRootDependencies, task: TaskView) {
  return Effect.gen(function* () {
    const creatorId = parentTaskIdOf(task)
    if (creatorId === undefined) return Option.none<string>()
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const spaceId = task.identity.spaceId
    const personId = task.identity.personId
    const idempotencyKey = `${SCHEDULE_OWN_ROOT_SOURCE}:${task.taskId}`
    const carried = yield* settledConversation({
      conversations: deps.conversations,
      settled: task,
      reader: { kind: "person", personId },
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A schedule's earlier turns could not be read to carry them to its own root.",
          { taskId: task.taskId, cause },
        ).pipe(Effect.as(undefined)),
      ),
    )
    const command: AdmitSubmissionCommand = {
      schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
      idempotencyKey,
      identity: { personId, spaceId },
      target: {
        kind: "create_task",
        ...(task.title === undefined ? {} : { title: task.title }),
        metadata: { targetSpaceId: spaceId },
      },
      sender: { kind: "outer", reason: SCHEDULE_OWN_ROOT_SOURCE },
      origin: {
        kind: "system",
        personId,
        spaceId,
        source: SCHEDULE_OWN_ROOT_SOURCE,
        occurredAt: at,
        metadata: { idempotencyKey, keptFrom: task.taskId },
      },
      submission: {
        kind: "system",
        parts: [{ kind: "text", text: task.goalContent.statement }],
      },
      resourceScope: SPACE_WIDE_TASK_FOLDER_SCOPE,
      task: ownRootPlan({
        task,
        creatorId,
        at,
        carried: withRunResults(task, carried),
      }),
      originEvidence: {
        kind: "fact",
        source: { kind: "system", label: "schedule kept as its own root" },
        summary: `Schedule ${task.taskId} runs as a root Task of its own, so a cancel of ${creatorId} no longer ends it.`,
        visibility: "task",
        metadata: { idempotencyKey },
      },
      requestedAt: at,
    }
    const accepted = yield* deps.admissions.accept(command)
    const rootId = accepted.taskRef.taskId
    const dependents = yield* deps.database.db
      .select({ taskId: executionDependencies.dependentTaskId })
      .from(executionDependencies)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, executionDependencies.dependentTaskId),
      )
      .where(
        and(
          eq(executionDependencies.sourceTaskId, task.taskId),
          isNull(taskRows.settlementJson),
        ),
      )
      .all()
    yield* Effect.forEach(
      dependents,
      (dependent) =>
        deps.commands
          .addDependencies({
            taskId: dependent.taskId,
            dependsOn: [{ taskId: rootId }],
            reason: `Task ${dependent.taskId} is woken by the results of schedule ${rootId}, which carries on from ${task.taskId}.`,
          })
          .pipe(
            Effect.andThen(
              deps.commands.dropDependency({
                taskId: dependent.taskId,
                dependencyTaskId: task.taskId,
              }),
            ),
          ),
      { discard: true },
    )
    const listeners = yield* deps.database.db
      .selectDistinct({ taskId: outerTaskTriggerSources.taskId })
      .from(outerTaskTriggerSources)
      .where(
        and(
          eq(outerTaskTriggerSources.sourceKind, "task_settled"),
          eq(outerTaskTriggerSources.sourceRef, task.taskId),
        ),
      )
      .all()
    yield* Effect.forEach(
      listeners,
      (listener) =>
        deps.commands.followSettledTask({
          taskId: listener.taskId,
          from: task.taskId,
          to: rootId,
        }),
      { discard: true },
    )
    yield* carryEditCopies({ deps, from: task.taskId, to: rootId })
    yield* deps.database.db
      .update(outerScheduleRootLifts)
      .set({ liftedTo: rootId })
      .where(eq(outerScheduleRootLifts.taskId, task.taskId))
      .run()
    yield* deps.commands.settleTask({
      taskId: task.taskId,
      outcome: "succeeded",
      summary: `This schedule now runs as root Task ${rootId}, which still reports to Task ${creatorId}.`,
      endsStanding: true,
    })
    return Option.some(rootId)
  })
}

export function liftSchedulesToOwnRoots(
  deps: ScheduleOwnRootDependencies,
  spaceId: string,
): Effect.Effect<ReadonlyArray<string>, never, Crypto.Crypto> {
  return Effect.gen(function* () {
    const rows = yield* deps.database.db
      .select({ taskId: outerScheduleRootLifts.taskId })
      .from(outerScheduleRootLifts)
      .where(
        and(
          eq(outerScheduleRootLifts.spaceId, spaceId),
          isNull(outerScheduleRootLifts.liftedTo),
        ),
      )
      .all()
    const lifted: Array<string> = []
    for (const row of rows) {
      const outcome = yield* Effect.gen(function* () {
        const task = yield* deps.queries.getTask(row.taskId)
        if (Option.isSome(task) && keptScheduleUnderAParent(task.value))
          return yield* liftOne(deps, task.value)
        yield* deps.database.db
          .delete(outerScheduleRootLifts)
          .where(eq(outerScheduleRootLifts.taskId, row.taskId))
          .run()
        return Option.none<string>()
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A schedule stored under a parent could not be made a root of its own here; the next convergence tries again.",
                { spaceId, taskId: row.taskId, cause },
              ).pipe(Effect.as(Option.none<string>())),
        ),
      )
      if (Option.isSome(outcome)) lifted.push(outcome.value)
    }
    return lifted
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
}
