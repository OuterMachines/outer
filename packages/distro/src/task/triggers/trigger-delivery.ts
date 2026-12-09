import { NO_DUE_TIME, roundsOnTableWrites } from "#outer/database/table-writes"
import { repairSetAsideSourceEvents } from "#outer/task/triggers/set-aside-event-forward"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { reconcileTaskWebhooks } from "#outer/webhooks/task-subscriptions"
import {
  outerSpaceFolderHeads,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerTaskTriggerSources } from "#outer/database/task-schema"
import { liftedSchedule } from "#outer/spaces/schedule-own-roots"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { openHostArrivalHub } from "#outer/ingress/host-sources"
import {
  deliverPublishedArrival,
  recoverUndeliveredSourceArrivals,
} from "#outer/ingress/source-intake"
import { NativeManagedProviderRefSchema } from "#outer/folders/native-managed-folder-provider"
import {
  openFolderHeadHub,
  type FolderHeadChange,
} from "#outer/folders/folder-head-changes"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { isPrewarmTask } from "#outer/folders/folder-bases"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  isDoneTask,
  isStoppedTask,
  latestOwnAttempt,
} from "#outer/task/core/progress"
import {
  deliverTaskTriggerEvent,
  recordedTriggerEvents,
  taskSeatedHere,
} from "#outer/task/triggers/task-triggers"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import type { TaskTriggerEvent } from "@outer/gate/contracts/task-trigger"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { survivingARound } from "#outer/effect/surviving-round"
import { and, eq, gte, inArray, or, sql } from "drizzle-orm"
import { Cause, Clock, Effect, Option, Schema, Semaphore, Stream } from "effect"

const TRIGGER_RECOVERY_SPACING_MILLIS = 15_000
const TRIGGER_RECOVERY_RETRY_LAST_MILLIS = 300_000
const TRIGGER_RECOVERY_TABLES = [
  "outer_task_webhook_subscriptions",
  "outer_task_trigger_sources",
  "outer_ingress_arrivals",
  "outer_task_source_event_repairs",
  "outer_tasks",
]

const decodeManagedProviderRef = Schema.decodeUnknownOption(
  Schema.fromJsonString(NativeManagedProviderRefSchema),
)
const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

function taskStateEvent(
  task: TaskView,
  record: TaskRecord,
): Option.Option<TaskTriggerEvent> {
  const settlement = task.settlement
  if (settlement?.lifecycle === "terminal") {
    const outcome = settlement.terminalOutcome?.kind
    return outcome === undefined || settlement.entryRef === undefined
      ? Option.none()
      : Option.some({
          kind: "task_settled",
          taskId: task.taskId,
          outcome,
          settlementRef: settlement.entryRef,
        })
  }
  const state =
    task.status === "done" || task.status === "stopped"
      ? task.status
      : undefined
  const attemptId =
    state === "done"
      ? record.currentRevision?.attemptId
      : state === "stopped"
        ? latestOwnAttempt(record)?.attemptId
        : undefined
  return state === undefined || attemptId === undefined
    ? Option.none()
    : Option.some({
        kind: "task_settled",
        taskId: task.taskId,
        outcome: state,
        settlementRef: attemptId,
      })
}

function mayHaveWatchedState(record: TaskRecord) {
  return (
    record.settlement?.lifecycle === "terminal" ||
    isDoneTask(record) ||
    isStoppedTask(record)
  )
}

const manifestAddress = (versionId: string) =>
  Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({ providerRefJson: outerSpaceFolderVersions.providerRefJson })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.versionId, versionId))
      .get()
    return row === undefined
      ? Option.none<string>()
      : Option.map(
          decodeManagedProviderRef(row.providerRefJson),
          (ref) => ref.manifestAddress,
        )
  })

type HeadAdvance = Pick<
  FolderHeadChange,
  "folderId" | "spaceId" | "versionId" | "parentVersionId"
>

const folderHasListener = (folderId: string) =>
  Effect.gen(function* () {
    const listener = yield* (yield* SqliteGatewayDatabase).db
      .select({ taskId: outerTaskTriggerSources.taskId })
      .from(outerTaskTriggerSources)
      .where(
        and(
          eq(outerTaskTriggerSources.sourceKind, "folder_changed"),
          eq(outerTaskTriggerSources.sourceRef, folderId),
        ),
      )
      .limit(1)
      .get()
    return listener !== undefined
  })

const changedPaths = (change: HeadAdvance) =>
  Effect.gen(function* () {
    if (change.parentVersionId === null) return []
    const folderId = yield* decodeFolderId(change.folderId)
    const runtime = yield* SpaceFolderRuntimeService
    const before = yield* manifestAddress(change.parentVersionId)
    const after = yield* manifestAddress(change.versionId)
    if (Option.isSome(before) && Option.isSome(after))
      return yield* runtime.manifestChangedPaths(
        folderId,
        before.value,
        after.value,
      )
    return Option.getOrElse(
      yield* runtime.versionChangedPaths(
        folderId,
        yield* decodeVersionId(change.parentVersionId),
        yield* decodeVersionId(change.versionId),
      ),
      (): ReadonlyArray<string> => [],
    )
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "A Folder change's paths are unreadable, so every path-filtered trigger on it hears it.",
        { folderId: change.folderId, versionId: change.versionId, cause },
      ).pipe(Effect.as([])),
    ),
  )

const deliverFolderChange = (change: HeadAdvance) =>
  Effect.gen(function* () {
    if (!(yield* folderHasListener(change.folderId))) return yield* Effect.void
    return yield* deliverTaskTriggerEvent({
      event: {
        kind: "folder_changed",
        folderId: change.folderId,
        versionId: change.versionId,
        paths: yield* changedPaths(change),
      },
      spaceId: change.spaceId,
      personId: null,
    })
  })

const deliverTaskState = (record: TaskRecord) =>
  Effect.gen(function* () {
    if (!mayHaveWatchedState(record)) return
    const shown = yield* (yield* TaskQueryService).getTask(record.taskId)
    if (Option.isNone(shown)) return
    const task = shown.value
    const event = taskStateEvent(task, record)
    if (Option.isNone(event)) return
    if (
      yield* liftedSchedule({
        database: yield* SqliteGatewayDatabase,
        taskId: task.taskId,
      })
    )
      return
    yield* deliverTaskTriggerEvent({
      event: event.value,
      spaceId: task.spaceRef.spaceId,
      personId: null,
      settledAuthorPersonId: task.identity.personId,
    })
  })

const deliverTaskStateOf = (taskId: string) =>
  Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService).getTaskRecord(taskId)
    if (Option.isSome(found)) yield* deliverTaskState(found.value)
  })

const NEW_SUBSCRIPTION_SPACING_MILLIS = 1_000

function namedTaskSubscriptionKey(
  row: typeof outerTaskTriggerSources.$inferSelect,
) {
  return row.sourceKind === "task_settled" && row.sourceRef !== "*"
    ? [JSON.stringify([row.taskId, row.triggerKey, row.sourceRef])]
    : []
}

const keptListeners = tableReadFamily<boolean>(1024)

const committedTaskHasListeners = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const held = yield* cachedTaskRow(database, taskId)
    if (held === undefined) return false
    const spaceId = held.row.spaceId
    return yield* keptListeners(database).read(
      JSON.stringify([taskId, spaceId]),
      "",
      database.db
        .select({ taskId: outerTaskTriggerSources.taskId })
        .from(outerTaskTriggerSources)
        .where(
          or(
            eq(outerTaskTriggerSources.taskId, taskId),
            and(
              eq(outerTaskTriggerSources.sourceKind, "task_settled"),
              or(
                eq(outerTaskTriggerSources.sourceRef, taskId),
                and(
                  eq(outerTaskTriggerSources.sourceRef, "*"),
                  eq(outerTaskTriggerSources.spaceId, spaceId),
                ),
              ),
            ),
          ),
        )
        .limit(1)
        .get()
        .pipe(Effect.map((listener) => listener !== undefined)),
    )
  })

const observeCommittedTask = (taskId: string) =>
  Effect.gen(function* () {
    if (!(yield* committedTaskHasListeners(taskId))) return yield* Effect.void
    if (!(yield* taskSeatedHere(taskId))) return yield* Effect.void
    return yield* deliverTaskStateOf(taskId)
  })

const listenerCheckpoint = (listener: TaskView, trigger: string) =>
  recordedTriggerEvents(listener).pipe(
    Effect.map(
      (events) =>
        events
          .filter((event) => event.trigger.key === trigger)
          .map((event) => event.authoredAt)
          .toSorted()
          .at(-1) ?? listener.createdAt,
    ),
  )

const folderHeadOf = (folderId: string) =>
  SqliteGatewayDatabase.use((database) =>
    database.db
      .select({
        versionId: outerSpaceFolderHeads.versionId,
        parentVersionId: outerSpaceFolderVersions.parentVersionId,
        createdAt: outerSpaceFolderVersions.createdAt,
      })
      .from(outerSpaceFolderHeads)
      .innerJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .where(eq(outerSpaceFolderHeads.folderId, folderId))
      .get(),
  )

const firstPrewarmRun = (row: typeof outerTaskTriggerSources.$inferSelect) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    if (!(yield* isPrewarmTask(database, row.taskId))) return
    const listener = yield* (yield* TaskQueryService).getTask(row.taskId)
    if (Option.isNone(listener) || listener.value.attempts.length > 0) return
    const heard = (yield* recordedTriggerEvents(listener.value)).some(
      (event) => event.trigger.key === row.triggerKey,
    )
    if (heard) return
    const head = yield* folderHeadOf(row.sourceRef)
    if (head === undefined) return
    yield* deliverTaskTriggerEvent({
      event: {
        kind: "folder_changed",
        folderId: row.sourceRef,
        versionId: head.versionId,
        paths: [],
      },
      spaceId: row.spaceId,
      personId: null,
      toTaskId: row.taskId,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(
            "A Folder's new prewarm Task could not start its first run; it runs when the Folder next changes.",
            {
              code: "folder_prewarm_first_run_failed",
              taskId: row.taskId,
              cause: Cause.pretty(cause),
            },
          ),
    ),
  )

const recoverListener = (row: typeof outerTaskTriggerSources.$inferSelect) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queries = yield* TaskQueryService
    const listener = yield* queries.getTask(row.taskId)
    if (Option.isNone(listener)) return yield* Effect.void
    if (row.sourceKind === "task_settled") {
      const since = yield* listenerCheckpoint(listener.value, row.triggerKey)
      const settled =
        row.sourceRef === "*"
          ? yield* database.db
              .select({ taskId: taskRows.taskId })
              .from(taskRows)
              .where(
                and(
                  eq(taskRows.spaceId, row.spaceId),
                  gte(taskRows.updatedAt, since),
                  or(
                    inArray(taskRows.status, ["done", "stopped", "crashed"]),
                    sql`json_extract(${taskRows.settlementJson}, '$.lifecycle') = 'terminal'`,
                  ),
                ),
              )
              .all()
          : [{ taskId: row.sourceRef }]
      for (const { taskId } of settled) yield* deliverTaskStateOf(taskId)
      return yield* Effect.void
    }
    if (row.sourceKind === "folder_changed") {
      const head = yield* folderHeadOf(row.sourceRef)
      if (head === undefined || head.createdAt < listener.value.createdAt)
        return yield* Effect.void
      const heard = (yield* recordedTriggerEvents(listener.value)).some(
        (event) =>
          event.event.kind === "folder_changed" &&
          event.event.versionId === head.versionId,
      )
      if (!heard)
        yield* deliverFolderChange({
          folderId: row.sourceRef,
          spaceId: row.spaceId,
          versionId: head.versionId,
          parentVersionId: head.parentVersionId,
        })
      return yield* Effect.void
    }
    return yield* Effect.void
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("A trigger could not recover its missed events.", {
            taskId: row.taskId,
            trigger: row.triggerKey,
            cause: Cause.pretty(cause),
          }),
    ),
  )

export const startTaskTriggerDelivery = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const tasks = yield* OuterTaskRepository
  const heads = yield* openFolderHeadHub(database)
  const advancing = yield* Semaphore.make(1)
  yield* tasks.committed.pipe(
    Stream.runForEach((taskId) =>
      advancing
        .withPermit(observeCommittedTask(taskId))
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "A committed Task's triggers will hear it on recovery.",
                  { taskId, cause: Cause.pretty(cause) },
                ),
          ),
        ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(heads).pipe(
    Stream.runForEach((change) =>
      deliverFolderChange(change).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "A Folder change's triggers will hear it on recovery.",
                { folderId: change.folderId, cause: Cause.pretty(cause) },
              ),
        ),
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(yield* openHostArrivalHub(database)).pipe(
    Stream.runForEach((arrivalId) =>
      advancing
        .withPermit(deliverPublishedArrival(arrivalId))
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "A host event's triggers will hear it on recovery.",
                  { arrivalId, cause: Cause.pretty(cause) },
                ),
          ),
        ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  let recoveryFailures = 0
  yield* roundsOnTableWrites({
    database,
    tables: TRIGGER_RECOVERY_TABLES,
    round: Effect.gen(function* () {
      const reconciled = yield* reconcileTaskWebhooks.pipe(
        Effect.catch(() =>
          Effect.logWarning("Task webhook reconciliation will retry.").pipe(
            Effect.as({ retry: true }),
          ),
        ),
        survivingARound(
          "task_webhook_reconciliation_died",
          "Task webhook reconciliation died; it runs again after a wait that doubles.",
        ),
      )
      const undelivered = yield* recoverUndeliveredSourceArrivals.pipe(
        survivingARound(
          "source_arrival_recovery_died",
          "Recovering undelivered source arrivals died; it runs again after a wait that doubles.",
        ),
      )
      const repairs = yield* repairSetAsideSourceEvents.pipe(
        survivingARound(
          "set_aside_event_recovery_died",
          "Recovering a channel event after a takeover failed and will retry.",
        ),
      )
      const retry =
        reconciled?.retry !== false || undelivered !== 0 || repairs !== 0
      recoveryFailures = retry ? recoveryFailures + 1 : 0
      if (!retry) return NO_DUE_TIME
      return (
        (yield* Clock.currentTimeMillis) +
        Math.min(
          TRIGGER_RECOVERY_SPACING_MILLIS *
            2 ** Math.min(recoveryFailures - 1, 8),
          TRIGGER_RECOVERY_RETRY_LAST_MILLIS,
        )
      )
    }),
    spacingMillis: TRIGGER_RECOVERY_SPACING_MILLIS,
  }).pipe(Effect.interruptible, Effect.forkScoped)
  yield* recoverUndeliveredSourceArrivals
  const listeners = yield* database.db
    .select()
    .from(outerTaskTriggerSources)
    .where(
      inArray(outerTaskTriggerSources.sourceKind, [
        "task_settled",
        "folder_changed",
      ]),
    )
    .orderBy(sql`${outerTaskTriggerSources}.rowid`)
    .all()
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("The trigger subscriptions are unreadable.", {
          cause,
        }).pipe(Effect.as([])),
      ),
    )
  for (const row of listeners) yield* advancing.withPermit(recoverListener(row))
  const heardSubscriptions = new Set(
    listeners.flatMap(namedTaskSubscriptionKey),
  )
  const lookedForFirstRuns = new Set<string>()
  yield* roundsOnTableWrites({
    database,
    tables: ["outer_tasks", "outer_task_trigger_sources"],
    round: Effect.gen(function* () {
      const rows = yield* database.db
        .select()
        .from(outerTaskTriggerSources)
        .where(eq(outerTaskTriggerSources.sourceKind, "task_settled"))
        .all()
      const current = new Set<string>()
      for (const row of rows) {
        const key = namedTaskSubscriptionKey(row).at(0)
        if (key === undefined) continue
        current.add(key)
        if (heardSubscriptions.has(key)) continue
        yield* advancing.withPermit(deliverTaskStateOf(row.sourceRef))
        heardSubscriptions.add(key)
      }
      for (const key of heardSubscriptions)
        if (!current.has(key)) heardSubscriptions.delete(key)
      const folderListeners = yield* database.db
        .select()
        .from(outerTaskTriggerSources)
        .where(eq(outerTaskTriggerSources.sourceKind, "folder_changed"))
        .all()
      const listening = new Set<string>()
      for (const row of folderListeners) {
        const key = JSON.stringify([row.taskId, row.triggerKey])
        listening.add(key)
        if (lookedForFirstRuns.has(key)) continue
        lookedForFirstRuns.add(key)
        yield* advancing.withPermit(firstPrewarmRun(row))
      }
      for (const key of lookedForFirstRuns)
        if (!listening.has(key)) lookedForFirstRuns.delete(key)
      return NO_DUE_TIME
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "A new trigger on a Task's state will hear it when that Task next changes.",
              { cause: Cause.pretty(cause) },
            ).pipe(Effect.as(NO_DUE_TIME)),
      ),
    ),
    spacingMillis: NEW_SUBSCRIPTION_SPACING_MILLIS,
  }).pipe(Effect.interruptible, Effect.forkScoped)
})
