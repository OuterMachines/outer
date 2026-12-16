import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  storedTaskOfRow,
  storedTasksOfRows,
  type TaskRow,
} from "#outer/execution-core/task-rows"
import { dependenciesOf } from "#outer/execution-core/dependencies"
import {
  readSummaryAttempts,
  readTaskAttempts,
  type StoredTask,
  type TaskAttempts,
  withTaskAttempts,
} from "#outer/task/persistence/task-attempts"
import { TaskGoalRefSchema } from "@outer/gate/contracts/root-goal"
import {
  derivedStatusForTask,
  openChildrenAmong,
} from "#outer/task/core/progress"
import { startGatesOf, treeGateReads } from "#outer/task/core/dependency-gates"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  type TaskClosure,
  TaskViewerStateSchema,
  TASK_VIEWER_STATE_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-authority"
import {
  TaskSnapshotSchema,
  type TaskSnapshot,
  type TaskSnapshotQuery,
  TASK_SNAPSHOT_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-commands"
import { TaskFolderScopeRevisionSchema } from "@outer/gate/contracts/space-folders"
import {
  TaskEvidenceRefSchema,
  taskLabel,
  type TaskIdentityContext,
  type TaskEvidenceRef,
  type TaskRecord,
} from "@outer/gate/contracts/task"
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  ne,
  notExists,
  or,
} from "drizzle-orm"
import { readTaskControls } from "#outer/roots/task-controls"
import { runningAttemptPhase } from "#outer/execution-core/attempt-phases"
import { ExecutionCoreComputer } from "#outer/execution-core/ports"
import {
  isRootRow,
  rootRowWhere,
  subtreeOf,
  subtreeTaskIds,
} from "#outer/roots/root-space"
import { readTaskTitle } from "#outer/roots/task-title-fold"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { outerRootViewerStates } from "#outer/database/task-authority-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"
import { outerRootFolderScopeRevisions } from "#outer/database/space-folder-schema"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { consistentRead } from "#outer/database/table-read-cache"
import { readStreamBirthAuthors } from "#outer/journal/record-reads"
import { journalSpaceScope } from "#outer/journal/entry"
import { taskRecordEvidenceRefs } from "#outer/task/projections/evidence-refs"
import {
  readTaskGoal,
  readTaskGoals,
  taskGoalAwaitsItsTurn,
} from "#outer/task/persistence/task-goals"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import {
  makeTaskShortIds,
  spacesOnce,
  type SpacesOnce,
} from "#outer/task/short-id"
import {
  taskClosureOfRoot,
  TaskAuthorityRepository,
} from "#outer/roots/authority-repository"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import * as NodeCrypto from "@outer/utils/node-crypto"

export type RootUsageMetadata = {
  readonly rootId: string
  readonly rootTitle: string
  readonly rootStatus:
    | "canceled"
    | "failed"
    | "completed"
    | "running"
    | "blocked"
    | "waiting"
    | "open"
}

export class TaskAuthorityQueryError extends Data.TaggedError(
  "TaskAuthorityQueryError",
)<{
  readonly rootId: string
  readonly message: string
}> {}

const decodeScope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TaskFolderScopeRevisionSchema),
  { onExcessProperty: "error" },
)
const boundary = <A, E, R>(rootId: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskAuthorityQueryError
        ? cause
        : new TaskAuthorityQueryError({
            rootId,
            message: String(cause),
          }),
    ),
  )
const uniqueEvidence = (refs: ReadonlyArray<TaskEvidenceRef>) => [
  ...new Map(refs.map((ref) => [canonicalJson(ref), ref])).values(),
]

function personalTenancyOf(input: {
  readonly personId: string
  readonly sameUser: boolean
}) {
  return and(
    eq(outerUserSpaces.id, taskRows.spaceId),
    eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
    input.sameUser
      ? eq(outerUserSpaces.ownerPrincipalId, input.personId)
      : ne(outerUserSpaces.ownerPrincipalId, input.personId),
  )
}

function taskTenancyScope(
  identity: TaskIdentityContext,
  database: SqliteGatewayDatabaseService["db"],
) {
  const tenancy = (sameUser: boolean) =>
    database
      .select({ spaceId: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(personalTenancyOf({ personId: identity.personId, sameUser }))
  return and(
    isRootRow,
    eq(taskRows.spaceId, identity.spaceId),
    or(
      and(eq(taskRows.personId, identity.personId), notExists(tenancy(false))),
      exists(tenancy(true)),
    ),
  )
}

export const makeTaskAuthorityQuery = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const authority = yield* TaskAuthorityRepository
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  const coreComputer = yield* Effect.serviceOption(ExecutionCoreComputer)
  const shortIds = yield* makeTaskShortIds.pipe(
    Effect.provide(NodeCrypto.layer),
  )
  const db = database.db
  const peerBornTaskIds = (spaceId: string, taskIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (taskIds.length === 0 || Option.isNone(localComputer))
        return new Set<string>()
      const computer = yield* localComputer.value.current()
      const authors = yield* readStreamBirthAuthors({
        database,
        scope: journalSpaceScope(spaceId),
        subjects: taskIds,
      })
      return new Set(
        taskIds.filter((taskId) => {
          const author = authors.get(taskId)
          return author !== undefined && author !== computer.computerId
        }),
      )
    })
  const load = (
    rootId: string,
    viewerPrincipalId: string | null,
    amongSpaces: SpacesOnce = spacesOnce(shortIds),
    subjectId: string = rootId,
  ) =>
    boundary(
      rootId,
      consistentRead(
        Effect.gen(function* () {
          const found = yield* authority.getRoot(rootId)
          if (Option.isNone(found)) return Option.none()
          const root = found.value
          const among = yield* amongSpaces(root.spaceRef.spaceId)
          const graph = yield* authority.getGraph(rootId)
          const goal =
            root.kind === "ordinary"
              ? yield* authority.getGoal(rootId, root.goalHead.revisionId)
              : Option.none()
          if (
            root.kind === "ordinary" &&
            Option.isNone(goal) &&
            (yield* taskGoalAwaitsItsTurn({
              database,
              ref: { ...root.goalHead, taskId: rootId },
            }))
          )
            return Option.none()
          if (root.kind === "ordinary" && Option.isNone(goal))
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: "The exact root Task Goal head is absent.",
              }),
            )
          const treeRows = yield* db
            .select()
            .from(taskRows)
            .where(eq(taskRows.rootId, rootId))
            .orderBy(asc(taskRows.createdAt), asc(taskRows.taskId))
            .all()
          const retainedTasks = yield* withTaskAttempts({
            database,
            tasks: yield* storedTasksOfRows(database, treeRows),
          })
          if (retainedTasks.some((task) => task.rootRef.taskId !== rootId))
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: "A Task row names another root Task.",
              }),
            )
          const taskGoals = (yield* Effect.forEach(retainedTasks, (task) =>
            readTaskGoal({ database, ref: task.goalRef }),
          )).flatMap(Option.toArray)
          const goalless = retainedTasks
            .map((task) => task.taskId)
            .filter(
              (taskId) => !taskGoals.some((goal) => goal.ref.taskId === taskId),
            )
          const materialization = yield* Effect.serviceOption(
            TaskGraphMaterialization,
          )
          const transaction = yield* SqliteTransactionContext
          const stagedTaskIds =
            Option.isSome(transaction) &&
            transaction.value.database === db &&
            !transaction.value.readOnly &&
            Option.isSome(materialization) &&
            materialization.value.rootId === rootId &&
            root.kind === "ordinary" &&
            materialization.value.rootGoalRevisionId ===
              root.goalHead.revisionId
              ? materialization.value.taskIds
              : []
          const replicatingTaskIds = yield* peerBornTaskIds(
            root.spaceRef.spaceId,
            goalless.filter((taskId) => !stagedTaskIds.includes(taskId)),
          )
          const tasks = retainedTasks.filter(
            (task) =>
              !goalless.includes(task.taskId) ||
              (!stagedTaskIds.includes(task.taskId) &&
                !replicatingTaskIds.has(task.taskId)),
          )
          const subtree = subtreeOf(treeRows, { rootId, taskId: subjectId })
          const subjectTask = tasks.find((task) => task.taskId === subjectId)
          if (subjectTask === undefined) return Option.none()
          const subtreeTasks = tasks.filter((task) => subtree.has(task.taskId))
          const subjectGoal =
            subjectId === rootId
              ? Option.getOrNull(goal)
              : (taskGoals.find((entry) => entry.ref.taskId === subjectId) ??
                null)
          const subjectTitle =
            root.kind !== "ordinary"
              ? null
              : subjectId === rootId
                ? { title: root.title, titleRevision: root.titleRevision }
                : yield* readTaskTitle({ database, taskId: subjectId })
          if (subjectTitle === null) return Option.none()
          const at = new Date(yield* Clock.currentTimeMillis).toISOString()
          const spaceOfRow = new Map(
            treeRows.map((row) => [row.taskId, row.spaceId] as const),
          )
          const gateReads = yield* treeGateReads({
            database,
            tasks: retainedTasks.map((task) => ({
              spaceId: spaceOfRow.get(task.taskId) ?? task.identity.spaceId,
              task,
            })),
          })
          const derivedStatus = new Map(
            yield* Effect.forEach(tasks, (task) =>
              Effect.gen(function* () {
                const { gates } = yield* startGatesOf({
                  database,
                  task,
                  at,
                  reads: gateReads,
                })
                return [
                  task.taskId,
                  derivedStatusForTask({
                    task,
                    gates,
                    openChildren: openChildrenAmong(task, tasks),
                  }),
                ] as const
              }),
            ),
          )
          if (
            taskGoals.length !== tasks.length ||
            taskGoals.some(
              (taskGoal) =>
                !tasks.some(
                  (task) =>
                    task.taskId === taskGoal.ref.taskId &&
                    task.goalRef.rootId === taskGoal.ref.rootId &&
                    task.goalRef.revisionId === taskGoal.ref.revisionId,
                ),
            )
          )
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: `Task rows and immutable Goal heads disagree: ${tasks.map((task) => task.taskId).join(",")} versus ${taskGoals.map((goal) => goal.ref.taskId).join(",")}.`,
              }),
            )
          const scopeRow = yield* db
            .select()
            .from(outerRootFolderScopeRevisions)
            .where(eq(outerRootFolderScopeRevisions.rootId, rootId))
            .orderBy(desc(outerRootFolderScopeRevisions.sequence))
            .get()
          if (!scopeRow)
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: "The root Task folder-scope revision is absent.",
              }),
            )
          const scope = yield* decodeScope(scopeRow.revisionJson)
          const controls = yield* readTaskControls({ database, rootId })
          if (
            root.kind === "ordinary" &&
            Object.values(root.controlHeads).some(
              (head) =>
                head !== null &&
                !controls.some((control) => control.revisionId === head),
            )
          )
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message:
                  "A consequential root Task head has no exact control receipt.",
              }),
            )
          const viewerRow =
            viewerPrincipalId === null
              ? undefined
              : yield* db
                  .select()
                  .from(outerRootViewerStates)
                  .where(
                    and(
                      eq(outerRootViewerStates.rootId, rootId),
                      eq(
                        outerRootViewerStates.viewerPrincipalId,
                        viewerPrincipalId,
                      ),
                    ),
                  )
                  .get()
          const viewer = viewerRow
            ? yield* Schema.decodeUnknownEffect(TaskViewerStateSchema)({
                schemaVersion: TASK_VIEWER_STATE_SCHEMA_VERSION,
                rootId,
                viewerPrincipalId: viewerRow.viewerPrincipalId,
                revision: viewerRow.revision,
                unread: viewerRow.unread,
                selectedTaskGoalRef:
                  viewerRow.selectedTaskGoalRefJson === null
                    ? null
                    : yield* Schema.decodeUnknownEffect(
                        Schema.fromJsonString(TaskGoalRefSchema),
                      )(viewerRow.selectedTaskGoalRefJson),
                viewedThroughEvidenceRef:
                  viewerRow.viewedThroughEvidenceRefJson === null
                    ? null
                    : yield* Schema.decodeUnknownEffect(
                        Schema.fromJsonString(TaskEvidenceRefSchema),
                      )(viewerRow.viewedThroughEvidenceRefJson),
                inboxSettled: viewerRow.inboxSettled,
                pinned: viewerRow.pinned,
                snoozedUntil: viewerRow.snoozedUntil,
                archived: viewerRow.archived,
                hidden: viewerRow.hidden,
                updatedAt: viewerRow.updatedAt,
              })
            : null
          const resultControl =
            root.kind === "ordinary"
              ? controls.find(
                  (entry) => entry.revisionId === root.controlHeads.result,
                )
              : undefined
          if (resultControl && resultControl.command.kind !== "select_result")
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: "The result head does not select exact Task Evidence.",
              }),
            )
          const result =
            resultControl?.command.kind === "select_result" &&
            subtree.has(resultControl.command.taskId)
              ? {
                  controlRevisionId: resultControl.revisionId,
                  taskId: resultControl.command.taskId,
                  evidenceRef: resultControl.command.resultEvidenceRef,
                }
              : null
          const evidenceRefs = uniqueEvidence([
            root.originEvidenceRef,
            ...graph.map((entry) => entry.originEvidenceRef),
            ...controls
              .filter((entry) => entry.command.kind !== "update_viewer")
              .map((entry) => entry.effectEvidenceRef),
            ...subtreeTasks.flatMap(taskRecordEvidenceRefs),
          ])
          const frontier = [
            { at: root.createdAt, ref: root.originEvidenceRef },
            ...graph.map((entry) => ({
              at: entry.committedAt,
              ref: entry.originEvidenceRef,
            })),
            ...controls
              .filter((entry) => entry.command.kind !== "update_viewer")
              .map((entry) => ({
                at: entry.committedAt,
                ref: entry.effectEvidenceRef,
              })),
            ...subtreeTasks.flatMap((task) =>
              taskRecordEvidenceRefs(task).map((ref) => ({
                at: task.updatedAt,
                ref,
              })),
            ),
          ]
            .sort((left, right) => left.at.localeCompare(right.at))
            .at(-1)!
          const frontierRef = frontier.ref
          const interactions = yield* db
            .select()
            .from(outerRequestTaskProjection)
            .where(
              and(
                eq(outerRequestTaskProjection.rootId, rootId),
                eq(outerRequestTaskProjection.status, "pending"),
              ),
            )
            .all()
          const upstreamRootIds = subjectTask.dependsOn
            .map((dependency) => dependency.taskId)
            .filter((taskId) => !subtree.has(taskId))
          const upstreamRows =
            upstreamRootIds.length === 0
              ? []
              : yield* db
                  .select()
                  .from(taskRows)
                  .where(inArray(taskRows.taskId, upstreamRootIds))
                  .all()
          const upstreamErased =
            upstreamRootIds.length === 0
              ? []
              : yield* db
                  .select({ taskId: outerTaskErasures.taskId })
                  .from(outerTaskErasures)
                  .where(inArray(outerTaskErasures.taskId, upstreamRootIds))
                  .all()
          const upstreamOpen = new Set(upstreamRootIds)
          for (const erased of upstreamErased)
            upstreamOpen.delete(erased.taskId)
          for (const row of upstreamRows) {
            const upstream = yield* storedTaskOfRow(database, row)
            if (upstream.settlement?.lifecycle === "terminal")
              upstreamOpen.delete(upstream.taskId)
          }
          const blockers: TaskSnapshot["blockers"][number][] = [
            ...upstreamOpen,
          ].map(() => ({
            kind: "dependency",
            taskId: null,
            evidenceRef: root.originEvidenceRef,
          }))
          for (const interaction of interactions) {
            const task = tasks.find(
              (entry) => entry.taskId === interaction.taskId,
            )
            if (!task)
              return yield* Effect.fail(
                new TaskAuthorityQueryError({
                  rootId,
                  message: "Pending interaction has no owned admitted Task.",
                }),
              )
            if (!subtree.has(task.taskId)) continue
            blockers.push({
              kind: interaction.kind === "permission" ? "approval" : "question",
              taskId: task.taskId,
              evidenceRef:
                taskRecordEvidenceRefs(task).at(-1) ?? root.originEvidenceRef,
            })
          }
          for (const task of subtreeTasks.filter(
            (entry) => derivedStatus.get(entry.taskId)?.status === "running",
          ))
            blockers.push({
              kind: "execution",
              taskId: task.taskId,
              evidenceRef:
                taskRecordEvidenceRefs(task).at(-1) ?? root.originEvidenceRef,
            })
          const snapshot = yield* Schema.decodeUnknownEffect(
            TaskSnapshotSchema,
            { onExcessProperty: "error" },
          )({
            schemaVersion: TASK_SNAPSHOT_SCHEMA_VERSION,
            root,
            subject: {
              taskId: subjectId,
              title: subjectTitle.title,
              titleRevision: subjectTitle.titleRevision,
            },
            goal: subjectGoal,
            graph,
            controls: controls.filter(
              (entry) => entry.command.kind !== "update_viewer",
            ),
            context:
              root.kind === "ordinary"
                ? {
                    rootId,
                    folderScopeRevisionId: scope.revisionId,
                  }
                : null,
            tasks: yield* Effect.forEach(
              taskGoals.filter((taskGoal) => subtree.has(taskGoal.ref.taskId)),
              (taskGoal) =>
                Effect.gen(function* () {
                  const task = tasks.find(
                    (candidate) => candidate.taskId === taskGoal.ref.taskId,
                  )!
                  const derived = derivedStatus.get(task.taskId)!
                  const name = yield* shortIds.nameOf({
                    task,
                    spaceId: root.spaceRef.spaceId,
                    among,
                  })
                  const summary = {
                    taskId: taskGoal.ref.taskId,
                    shortId: name.shortId,
                    ...(name.title === undefined ? {} : { title: name.title }),
                    updatedAt: task.updatedAt,
                    goal: taskGoal,
                    goalContent: taskGoal.goal,
                    status: derived.status,
                  }
                  const phase =
                    derived.status === "running" && Option.isSome(coreComputer)
                      ? runningAttemptPhase(task, coreComputer.value.phases)
                      : undefined
                  if (phase) Object.assign(summary, { phase })
                  return summary
                }),
            ),
            viewer:
              viewer !== null && interactions.length > 0
                ? {
                    ...viewer,
                    archived: false,
                    hidden: false,
                    inboxSettled: false,
                    snoozedUntil: null,
                  }
                : viewer,
            result,
            blockers,
            evidenceSummary: { count: evidenceRefs.length, frontierRef },
          })
          return Option.some({
            snapshot,
            scope,
            controls,
            tasks,
            evidenceRefs,
            frontierAt: frontier.at,
          })
        }),
        database,
      ),
    )

  const snapshot = (query: TaskSnapshotQuery) =>
    load(
      query.rootId,
      query.viewerPrincipalId,
      spacesOnce(shortIds),
      query.taskId,
    ).pipe(
      Effect.flatMap((found) => {
        if (Option.isNone(found))
          return Effect.succeed(Option.none<TaskSnapshot>())
        const value = found.value.snapshot
        if (
          query.minimumGraphHeadRevisionId !== null &&
          !value.graph.some(
            (entry) => entry.revisionId === query.minimumGraphHeadRevisionId,
          )
        )
          return Effect.fail(
            new TaskAuthorityQueryError({
              rootId: query.rootId,
              message: "The requested graph frontier is unavailable.",
            }),
          )
        return Effect.succeed(Option.some(value))
      }),
    )

  const getRoot = (
    rootId: string,
    viewerPrincipalId: string | null = null,
    amongSpaces?: SpacesOnce,
  ) =>
    load(rootId, viewerPrincipalId, amongSpaces).pipe(
      Effect.map((found) => Option.map(found, (value) => value.snapshot)),
    )

  const getAdmittingRoot = (rootId: string) =>
    boundary(
      rootId,
      consistentRead(
        Effect.gen(function* () {
          const found = yield* authority.getRoot(rootId)
          if (Option.isNone(found))
            return Option.none<{ readonly closed: TaskClosure | null }>()
          const root = found.value
          if (root.kind !== "ordinary") return Option.some({ closed: null })
          if (
            Option.isNone(
              yield* authority.getGoal(rootId, root.goalHead.revisionId),
            )
          ) {
            if (
              yield* taskGoalAwaitsItsTurn({
                database,
                ref: { ...root.goalHead, taskId: rootId },
              })
            )
              return Option.none<{ readonly closed: TaskClosure | null }>()
            return yield* Effect.fail(
              new TaskAuthorityQueryError({
                rootId,
                message: "The exact root Task Goal head is absent.",
              }),
            )
          }
          return Option.some({ closed: root.closed })
        }),
        database,
      ),
    )

  const getSubtree = (input: {
    readonly rootId: string
    readonly taskId: string
    readonly viewerPrincipalId: string | null
  }) =>
    load(
      input.rootId,
      input.viewerPrincipalId,
      spacesOnce(shortIds),
      input.taskId,
    ).pipe(Effect.map((found) => Option.map(found, (value) => value.snapshot)))

  const getRootClosure = (rootId: string) =>
    boundary(
      rootId,
      Effect.gen(function* () {
        const held = yield* cachedTaskRow(database, rootId)
        if (held === undefined || held.row.rootId !== rootId)
          return Option.none<{ readonly closed: TaskClosure | null }>()
        const root = yield* storedTaskOfRow(database, held.row)
        return Option.some({ closed: taskClosureOfRoot(root) })
      }),
    )

  const getTaskIdentity = (rootId: string) =>
    boundary(
      rootId,
      db
        .select({
          personId: taskRows.personId,
          spaceId: taskRows.spaceId,
        })
        .from(taskRows)
        .where(rootRowWhere(rootId))
        .get()
        .pipe(Effect.map(Option.fromNullishOr)),
    )

  const listRoots = (identity: TaskIdentityContext | null = null) =>
    boundary(
      "root:list",
      Effect.gen(function* () {
        const rows = yield* db
          .select({ rootId: taskRows.rootId })
          .from(taskRows)
          .where(identity === null ? isRootRow : taskTenancyScope(identity, db))
          .orderBy(desc(taskRows.updatedAt), asc(taskRows.rootId))
          .all()
        const amongSpaces = spacesOnce(shortIds)
        const values = yield* Effect.forEach(rows, (row) =>
          getRoot(row.rootId, null, amongSpaces),
        )
        return values.flatMap(Option.toArray)
      }),
    )
  const getRootForIdentity = (input: {
    readonly rootId: string
    readonly identity: TaskIdentityContext
  }) =>
    Effect.gen(function* () {
      const identity = yield* getTaskIdentity(input.rootId)
      if (Option.isNone(identity)) return Option.none<TaskSnapshot>()
      const authored =
        identity.value.personId === input.identity.personId &&
        identity.value.spaceId === input.identity.spaceId
      const listed =
        authored ||
        (yield* boundary(
          input.rootId,
          db
            .select({ rootId: taskRows.rootId })
            .from(taskRows)
            .where(
              and(
                rootRowWhere(input.rootId),
                taskTenancyScope(input.identity, db),
              ),
            )
            .get(),
        )) !== undefined
      if (!listed) return Option.none<TaskSnapshot>()
      return yield* getRoot(input.rootId)
    })
  const listGoalRevisions = (rootId: string, taskId: string = rootId) =>
    boundary(
      rootId,
      Effect.gen(function* () {
        const root = yield* authority.getRoot(rootId)
        if (Option.isNone(root) || root.value.kind !== "ordinary") return []
        if (
          taskId !== rootId &&
          !(yield* subtreeTaskIds({ database, rootId, taskId })).has(taskId)
        )
          return []
        return yield* readTaskGoals({
          database,
          taskId:
            taskId === rootId ? root.value.originEvidenceRef.taskId : taskId,
        })
      }),
    )
  const listRootUsageMetadata = (rootIds: ReadonlyArray<string>) =>
    boundary(
      "root:usage-metadata",
      Effect.gen(function* () {
        const unique = [...new Set(rootIds)]
        if (unique.length === 0) return []
        return yield* consistentRead(
          Effect.gen(function* () {
            const rootRows: Array<TaskRow> = []
            for (let at = 0; at < unique.length; at += 256) {
              const batch = yield* db
                .select()
                .from(taskRows)
                .where(
                  and(
                    isRootRow,
                    inArray(taskRows.rootId, unique.slice(at, at + 256)),
                  ),
                )
                .all()
              rootRows.push(...batch)
            }
            if (rootRows.length === 0) return []
            const amongSpaces = spacesOnce(shortIds)
            const resolved: Array<RootUsageMetadata> = []
            const openRoots: Array<{
              readonly rootId: string
              readonly rootTitle: string
              readonly rootTask: StoredTask
            }> = []
            for (const row of rootRows) {
              const rootTask = yield* storedTaskOfRow(database, row)
              const among = yield* amongSpaces(row.spaceId)
              const name = yield* shortIds.nameOf({
                task: rootTask,
                spaceId: row.spaceId,
                among,
              })
              const rootTitle = taskLabel({
                title: rootTask.title ?? null,
                shortId: name.shortId,
              })
              const closed = taskClosureOfRoot(rootTask)
              if (closed?.outcome === "canceled") {
                resolved.push({
                  rootId: row.rootId,
                  rootTitle,
                  rootStatus: "canceled",
                })
                continue
              }
              if (closed?.outcome === "failed") {
                resolved.push({
                  rootId: row.rootId,
                  rootTitle,
                  rootStatus: "failed",
                })
                continue
              }
              if (closed?.outcome === "settled") {
                resolved.push({
                  rootId: row.rootId,
                  rootTitle,
                  rootStatus: "completed",
                })
                continue
              }
              openRoots.push({ rootId: row.rootId, rootTitle, rootTask })
            }
            if (openRoots.length === 0) return resolved
            const openRootIds = openRoots.map((entry) => entry.rootId)
            const treeRows: Array<TaskRow> = []
            const rootsWithPendingInteraction = new Set<string>()
            for (let at = 0; at < openRootIds.length; at += 256) {
              const chunk = openRootIds.slice(at, at + 256)
              const batch = yield* db
                .select()
                .from(taskRows)
                .where(inArray(taskRows.rootId, chunk))
                .orderBy(asc(taskRows.createdAt), asc(taskRows.taskId))
                .all()
              treeRows.push(...batch)
              const pending = yield* db
                .select({ rootId: outerRequestTaskProjection.rootId })
                .from(outerRequestTaskProjection)
                .where(
                  and(
                    inArray(outerRequestTaskProjection.rootId, chunk),
                    eq(outerRequestTaskProjection.status, "pending"),
                  ),
                )
                .all()
              for (const entry of pending)
                rootsWithPendingInteraction.add(entry.rootId)
            }
            const stored = yield* storedTasksOfRows(database, treeRows)
            const allTaskIds = stored.map((task) => task.taskId)
            const sources = new Set<string>()
            for (let at = 0; at < allTaskIds.length; at += 256) {
              const batch = yield* dependenciesOf(
                allTaskIds.slice(at, at + 256),
              ).pipe(Effect.provideService(SqliteGatewayDatabase, database))
              for (const dependency of batch)
                sources.add(dependency.sourceTaskId)
            }
            const whole = yield* readTaskAttempts({
              database,
              taskIds: allTaskIds.filter((taskId) => sources.has(taskId)),
            })
            const narrowed = yield* readSummaryAttempts({
              database,
              taskIds: allTaskIds.filter((taskId) => !sources.has(taskId)),
            })
            const spaceByTask = new Map(
              treeRows.map((row) => [row.taskId, row.spaceId] as const),
            )
            const tasksByRoot = new Map<string, Array<TaskRecord>>()
            const allRecords: Array<{
              readonly spaceId: string
              readonly task: TaskRecord
            }> = []
            for (const task of stored) {
              const summary = narrowed.get(task.taskId)
              const attempts: TaskAttempts = whole.get(task.taskId) ??
                summary ?? { attempts: [] }
              const record: TaskRecord = {
                ...task,
                attempts: attempts.attempts,
                ...(attempts.withheldAttempts === undefined
                  ? {}
                  : { withheldAttempts: attempts.withheldAttempts }),
              }
              allRecords.push({
                spaceId: spaceByTask.get(task.taskId) ?? task.identity.spaceId,
                task: record,
              })
              const list = tasksByRoot.get(task.rootRef.taskId)
              if (list === undefined)
                tasksByRoot.set(task.rootRef.taskId, [record])
              else list.push(record)
            }
            const upstreamRootIds = new Set<string>()
            for (const { rootId, rootTask } of openRoots) {
              const inTree = new Set(
                (tasksByRoot.get(rootId) ?? []).map((task) => task.taskId),
              )
              for (const dependency of rootTask.dependsOn) {
                if (!inTree.has(dependency.taskId))
                  upstreamRootIds.add(dependency.taskId)
              }
            }
            const openUpstream = new Set(upstreamRootIds)
            if (openUpstream.size > 0) {
              const upstreamList = [...openUpstream]
              for (let at = 0; at < upstreamList.length; at += 256) {
                const chunk = upstreamList.slice(at, at + 256)
                const erased = yield* db
                  .select({ taskId: outerTaskErasures.taskId })
                  .from(outerTaskErasures)
                  .where(inArray(outerTaskErasures.taskId, chunk))
                  .all()
                for (const row of erased) openUpstream.delete(row.taskId)
                const upstreamRows = yield* db
                  .select()
                  .from(taskRows)
                  .where(inArray(taskRows.taskId, chunk))
                  .all()
                for (const row of upstreamRows) {
                  const upstream = yield* storedTaskOfRow(database, row)
                  if (upstream.settlement?.lifecycle === "terminal")
                    openUpstream.delete(upstream.taskId)
                }
              }
            }
            const gateReads = yield* treeGateReads({
              database,
              tasks: allRecords,
            })
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            for (const { rootId, rootTitle, rootTask } of openRoots) {
              const rootTasks = tasksByRoot.get(rootId) ?? []
              const inTree = new Set(rootTasks.map((task) => task.taskId))
              const hasOpenUpstream = rootTask.dependsOn.some(
                (dependency) =>
                  !inTree.has(dependency.taskId) &&
                  openUpstream.has(dependency.taskId),
              )
              let hasRunning = false
              let hasFailed = false
              let hasWaiting = false
              for (const task of rootTasks) {
                const { gates } = yield* startGatesOf({
                  database,
                  task,
                  at,
                  reads: gateReads,
                })
                const derived = derivedStatusForTask({
                  task,
                  gates,
                  openChildren: openChildrenAmong(task, rootTasks),
                })
                if (derived.status === "running") {
                  hasRunning = true
                  break
                }
                if (derived.status === "failed") hasFailed = true
                if (
                  derived.status === "waiting" ||
                  derived.status === "stopped" ||
                  derived.status === "done"
                )
                  hasWaiting = true
              }
              const rootStatus: RootUsageMetadata["rootStatus"] = hasRunning
                ? "running"
                : rootsWithPendingInteraction.has(rootId) ||
                    hasOpenUpstream ||
                    hasFailed
                  ? "blocked"
                  : hasWaiting
                    ? "waiting"
                    : "open"
              resolved.push({ rootId, rootTitle, rootStatus })
            }
            return resolved
          }),
          database,
        )
      }),
    )

  return {
    snapshot,
    getRoot,
    getAdmittingRoot,
    getSubtree,
    getRootForIdentity,
    getRootClosure,
    getTaskIdentity,
    listRootUsageMetadata,
    getFolderScopeRevision: (rootId: string) =>
      boundary(
        rootId,
        Effect.gen(function* () {
          const row = yield* db
            .select({
              revisionJson: outerRootFolderScopeRevisions.revisionJson,
            })
            .from(outerRootFolderScopeRevisions)
            .where(eq(outerRootFolderScopeRevisions.rootId, rootId))
            .orderBy(desc(outerRootFolderScopeRevisions.sequence))
            .get()
          return row === undefined
            ? Option.none()
            : Option.some(yield* decodeScope(row.revisionJson))
        }),
      ),
    listRoots,
    listRootsForIdentity: (input: { readonly identity: TaskIdentityContext }) =>
      listRoots(input.identity),
    listGoalRevisions,
    getCurrentGoalRevision: (rootId: string) =>
      getRoot(rootId).pipe(
        Effect.map((value) =>
          Option.flatMap(value, (taskTree) =>
            Option.fromNullishOr(taskTree.goal),
          ),
        ),
      ),
  }
})
