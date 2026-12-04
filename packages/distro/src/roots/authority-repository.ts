import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { type StoredTask } from "#outer/task/persistence/task-attempts"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  RootGoalReconciliationSchema,
  type RootGoalReconciliation,
} from "@outer/gate/contracts/task-commands"
import {
  TaskSnapshotRootSchema,
  type TaskClosure,
  TaskViewerStateSchema,
  type TaskSnapshotRoot,
  type TaskViewerState,
  TASK_SNAPSHOT_ROOT_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-authority"
import {
  TaskGoalRevisionSchema,
  type TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import {
  checkTaskResponsibilityGraphRevision,
  emptyTaskResponsibilityGraphFold,
  TaskGraphHeadAdmissionSchema,
  type TaskResponsibilityGraphFold,
  TaskResponsibilityGraphLedgerSchema,
  TaskResponsibilityGraphRevisionSchema,
  type TaskResponsibilityGraphRevision,
} from "@outer/gate/contracts/task-responsibility-graph"
import { makeWeighedCache } from "#outer/util/weighed-cache"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { and, asc, desc, eq } from "drizzle-orm"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  outerRootResponsibilityGraphRevisions,
  outerRootViewerStates,
} from "#outer/database/task-authority-schema"
import { readTaskGoal } from "#outer/task/persistence/task-goals"
import {
  registerSqliteTransactionFlusher,
  SqliteTransactionContext,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { TaskGraphMaterialization } from "#outer/roots/authority-admission"
import { readTaskControls, taskControlHeads } from "#outer/roots/task-controls"
import {
  erasedTaskIds,
  rootRowWhere,
  subtreeTaskIds,
} from "#outer/roots/root-space"
import { readRootOpening } from "#outer/roots/task-title-fold"
import {
  encodeGraphRevision,
  graphRevisionRow,
} from "#outer/roots/graph-revision-row"

export class TaskAuthorityRepositoryError extends Data.TaggedError(
  "TaskAuthorityRepositoryError",
)<{
  readonly code:
    | "not_found"
    | "stale_head"
    | "idempotency_conflict"
    | "invalid_record"
    | "persistence"
    | "viewer_authority"
  readonly message: string
}> {}

export interface TaskAuthorityRepositoryApi {
  readonly getRoot: (
    rootId: string,
  ) => Effect.Effect<
    Option.Option<TaskSnapshotRoot>,
    TaskAuthorityRepositoryError
  >
  readonly getGoal: (
    rootId: string,
    revisionId: string,
  ) => Effect.Effect<
    Option.Option<TaskGoalRevision>,
    TaskAuthorityRepositoryError
  >
  readonly getGraph: (
    rootId: string,
  ) => Effect.Effect<
    ReadonlyArray<TaskResponsibilityGraphRevision>,
    TaskAuthorityRepositoryError
  >
  readonly getGraphProposal: (input: {
    readonly rootId: string
    readonly proposalId: string
  }) => Effect.Effect<
    Option.Option<TaskResponsibilityGraphRevision>,
    TaskAuthorityRepositoryError
  >
  readonly getGraphRevisionCount: (
    rootId: string,
  ) => Effect.Effect<number, TaskAuthorityRepositoryError>
  readonly openGraph: (
    graph: TaskResponsibilityGraphRevision,
  ) => Effect.Effect<void, TaskAuthorityRepositoryError>
  readonly commitAdmission: (input: {
    readonly taskGoals: ReadonlyArray<TaskGoalRevision>
    readonly graph: TaskResponsibilityGraphRevision
  }) => Effect.Effect<void, TaskAuthorityRepositoryError>
  readonly stageGraphAdmission: (input: {
    readonly rootId: string
    readonly rootGoalRevisionId: string
    readonly taskIds: ReadonlyArray<string>
  }) => Effect.Effect<void, TaskAuthorityRepositoryError>
  readonly reconcileGoal: (
    reconciliation: RootGoalReconciliation,
  ) => Effect.Effect<RootGoalReconciliation, TaskAuthorityRepositoryError>
  readonly appendGraph: (
    revision: TaskResponsibilityGraphRevision,
  ) => Effect.Effect<
    TaskResponsibilityGraphRevision,
    TaskAuthorityRepositoryError
  >
  readonly updateViewer: (
    state: TaskViewerState,
    expectedRevision: number,
    authenticatedViewerPrincipalId: string,
  ) => Effect.Effect<TaskViewerState, TaskAuthorityRepositoryError>
}

export class TaskAuthorityRepository extends Context.Service<
  TaskAuthorityRepository,
  TaskAuthorityRepositoryApi
>()("@outer/distro/TaskAuthorityRepository") {}

const encodeTaskGoal = Schema.encodeSync(
  Schema.fromJsonString(TaskGoalRevisionSchema),
)
const encodeGraph = encodeGraphRevision
const decodeGraph = Schema.decodeUnknownEffect(
  Schema.fromJsonString(TaskResponsibilityGraphRevisionSchema),
  { onExcessProperty: "error" },
)
type GraphLedger = {
  head: string
  address: string
  readonly fold: TaskResponsibilityGraphFold
  readonly births: Map<string, string>
}

const GRAPH_LEDGERS_KEPT = 256
const GRAPH_LEDGER_BYTES = 64 * 1024 * 1024
const graphLedgers = makeWeighedCache<string, GraphLedger>({
  entries: GRAPH_LEDGERS_KEPT,
  bytes: GRAPH_LEDGER_BYTES,
  weigh: (ledger) =>
    512 +
    (ledger.fold.revisionIds.size +
      ledger.fold.taskHeads.size +
      ledger.fold.edgeIds.size +
      ledger.births.size) *
      256,
})

function recordBirths(
  births: Map<string, string>,
  revision: TaskResponsibilityGraphRevision,
) {
  for (const mutation of revision.mutations)
    if (mutation.kind === "admit_task")
      births.set(mutation.goalRef.taskId, revision.rootGoalRef.revisionId)
}

const encodeEvidence = Schema.encodeSync(
  Schema.fromJsonString(TaskEvidenceRefSchema),
)

export function taskClosureOfRoot(
  task: Pick<StoredTask, "taskId" | "settlement"> | undefined,
): TaskClosure | null {
  const settlement = task?.settlement
  const outcome = settlement?.terminalOutcome
  if (
    task === undefined ||
    settlement === undefined ||
    settlement === null ||
    settlement.lifecycle !== "terminal" ||
    outcome === undefined ||
    outcome === null
  )
    return null
  return {
    outcome:
      outcome.kind === "succeeded"
        ? "settled"
        : outcome.kind === "failed"
          ? "failed"
          : "canceled",
    commandId: `task-settled:${task.taskId}:${settlement.sequence}`,
    reason: outcome.summary,
    closedAt: outcome.recordedAt,
  }
}

const failure = (code: TaskAuthorityRepositoryError["code"], message: string) =>
  Effect.fail(new TaskAuthorityRepositoryError({ code, message }))

const normalizeFailure = (cause: Schema.Schema.Type<typeof Schema.Unknown>) =>
  cause instanceof TaskAuthorityRepositoryError
    ? cause
    : new TaskAuthorityRepositoryError({
        code: "persistence",
        message: String(cause),
      })

export const taskAuthorityRepositoryLayer = Layer.effect(
  TaskAuthorityRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    const getRoot: TaskAuthorityRepositoryApi["getRoot"] = (rootId) =>
      Effect.gen(function* () {
        const row = yield* db
          .select()
          .from(taskRows)
          .where(rootRowWhere(rootId))
          .get()
        if (!row) return Option.none()
        const opening = yield* readRootOpening({
          database: sqlite,
          rootId,
        })
        if (opening === null) return Option.none()
        const root = yield* storedTaskOfRow(sqlite, row)
        const graphHead = yield* db
          .select({
            revisionId: outerRootResponsibilityGraphRevisions.revisionId,
          })
          .from(outerRootResponsibilityGraphRevisions)
          .where(eq(outerRootResponsibilityGraphRevisions.rootId, rootId))
          .orderBy(desc(outerRootResponsibilityGraphRevisions.revision))
          .get()
        const controls = yield* readTaskControls({
          database: sqlite,
          rootId,
        })
        return Option.some(
          yield* Schema.decodeUnknownEffect(TaskSnapshotRootSchema, {
            onExcessProperty: "error",
          })({
            schemaVersion: TASK_SNAPSHOT_ROOT_SCHEMA_VERSION,
            rootId,
            createdAt: opening.provenance.recordedAt,
            originEvidenceRef: opening.provenance.authorityEvidenceRef,
            admissionDecisionId: opening.provenance.admissionDecisionId,
            spaceRef: { spaceId: row.spaceId },
            kind: "ordinary",
            title: opening.title,
            titleRevision: opening.titleRevision,
            goalHead: { rootId, revisionId: root.goalRef.revisionId },
            graphHeadRevisionId: graphHead?.revisionId ?? null,
            controlHeads: taskControlHeads(controls),
            closed: taskClosureOfRoot(root),
          }),
        )
      }).pipe(Effect.mapError(normalizeFailure))
    const getGoal: TaskAuthorityRepositoryApi["getGoal"] = (
      rootId,
      revisionId,
    ) =>
      readTaskGoal({
        database: sqlite,
        ref: { rootId, taskId: rootId, revisionId },
      }).pipe(Effect.mapError(normalizeFailure))
    const getGraph: TaskAuthorityRepositoryApi["getGraph"] = (rootId) =>
      Effect.gen(function* () {
        const rows = yield* db
          .select()
          .from(outerRootResponsibilityGraphRevisions)
          .where(eq(outerRootResponsibilityGraphRevisions.rootId, rootId))
          .orderBy(asc(outerRootResponsibilityGraphRevisions.revision))
          .all()
        const revisions = yield* Effect.forEach(rows, (row) =>
          decodeGraph(row.revisionJson),
        )
        return yield* Schema.decodeUnknownEffect(
          TaskResponsibilityGraphLedgerSchema,
        )(revisions)
      }).pipe(Effect.mapError(normalizeFailure))

    const insertGraph = (revision: TaskResponsibilityGraphRevision) =>
      db
        .insert(outerRootResponsibilityGraphRevisions)
        .values(graphRevisionRow(revision))
        .run()

    const graphRevisionOf = (rootId: string, revisionId: string) =>
      Effect.gen(function* () {
        const row = yield* db
          .select({
            revisionJson: outerRootResponsibilityGraphRevisions.revisionJson,
          })
          .from(outerRootResponsibilityGraphRevisions)
          .where(
            and(
              eq(outerRootResponsibilityGraphRevisions.rootId, rootId),
              eq(outerRootResponsibilityGraphRevisions.revisionId, revisionId),
            ),
          )
          .get()
        return row === undefined
          ? undefined
          : yield* decodeGraph(row.revisionJson)
      })

    const graphHeadOf = (rootId: string) =>
      db
        .select({
          revisionId: outerRootResponsibilityGraphRevisions.revisionId,
          revision: outerRootResponsibilityGraphRevisions.revision,
          contentAddress: outerRootResponsibilityGraphRevisions.contentAddress,
        })
        .from(outerRootResponsibilityGraphRevisions)
        .where(eq(outerRootResponsibilityGraphRevisions.rootId, rootId))
        .orderBy(desc(outerRootResponsibilityGraphRevisions.revision))
        .limit(1)
        .get()

    const graphLedgerKey = (rootId: string) => `${sqlite.path}\u0000${rootId}`

    const graphLedgerOf = (rootId: string) =>
      Effect.gen(function* () {
        const head = yield* graphHeadOf(rootId)
        if (head === undefined) return undefined
        const key = graphLedgerKey(rootId)
        const kept = graphLedgers.get(key)
        if (
          kept !== undefined &&
          kept.head === head.revisionId &&
          kept.address === head.contentAddress
        )
          return kept
        const fold = emptyTaskResponsibilityGraphFold()
        const births = new Map<string, string>()
        for (const revision of yield* getGraph(rootId)) {
          const checked = checkTaskResponsibilityGraphRevision(fold, revision)
          if ("issue" in checked)
            return yield* failure("invalid_record", checked.issue)
          checked.apply()
          recordBirths(births, revision)
        }
        const ledger: GraphLedger = {
          head: head.revisionId,
          address: head.contentAddress,
          fold,
          births,
        }
        graphLedgers.set(key, ledger)
        return ledger
      })

    const getGraphProposal: TaskAuthorityRepositoryApi["getGraphProposal"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const row = yield* db
          .select({
            revisionJson: outerRootResponsibilityGraphRevisions.revisionJson,
          })
          .from(outerRootResponsibilityGraphRevisions)
          .where(
            and(
              eq(outerRootResponsibilityGraphRevisions.rootId, input.rootId),
              eq(
                outerRootResponsibilityGraphRevisions.proposalId,
                input.proposalId,
              ),
            ),
          )
          .get()
        return row === undefined
          ? Option.none<TaskResponsibilityGraphRevision>()
          : Option.some(yield* decodeGraph(row.revisionJson))
      }).pipe(Effect.mapError(normalizeFailure))

    const getGraphRevisionCount: TaskAuthorityRepositoryApi["getGraphRevisionCount"] =
      (rootId) =>
        graphHeadOf(rootId).pipe(
          Effect.map((head) => head?.revision ?? 0),
          Effect.mapError(normalizeFailure),
        )

    const replayedGraph = (graph: TaskResponsibilityGraphRevision) =>
      Effect.gen(function* () {
        const current = yield* graphRevisionOf(graph.rootId, graph.revisionId)
        if (current === undefined) return false
        if (encodeGraph(current) !== encodeGraph(graph))
          return yield* failure(
            "idempotency_conflict",
            "Graph revision identity was already used with different content.",
          )
        return true
      })

    const openGraph: TaskAuthorityRepositoryApi["openGraph"] = (input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const graph = yield* Schema.decodeUnknownEffect(
            TaskResponsibilityGraphRevisionSchema,
            { onExcessProperty: "error" },
          )(input)
          if (
            graph.revision !== 1 ||
            graph.expectedPriorHeadRevisionId !== null ||
            graph.rootGoalRef.rootId !== graph.rootId ||
            !graph.mutations.some(
              (mutation) =>
                mutation.kind === "admit_task" &&
                mutation.goalRef.taskId === graph.rootId &&
                mutation.goalRef.revisionId === graph.rootGoalRef.revisionId,
            )
          )
            return yield* failure(
              "invalid_record",
              "A root Task's graph opens with its root Task's admission under the root's first goal.",
            )
          if (yield* replayedGraph(graph)) return yield* Effect.void
          yield* insertGraph(graph)
          return yield* Effect.void
        }),
        sqlite,
      ).pipe(Effect.mapError(normalizeFailure))

    const appendGraph: TaskAuthorityRepositoryApi["appendGraph"] = (revision) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const proposed = yield* Schema.decodeUnknownEffect(
            TaskResponsibilityGraphRevisionSchema,
          )(revision)
          const existing = yield* graphRevisionOf(
            proposed.rootId,
            proposed.revisionId,
          )
          if (existing) {
            if (encodeGraph(existing) !== encodeGraph(proposed))
              return yield* failure(
                "idempotency_conflict",
                "Graph revision identity was already used with different content.",
              )
            return existing
          }
          const root = yield* getRoot(proposed.rootId)
          if (Option.isNone(root))
            return yield* failure("not_found", "Task root does not exist.")
          const ledger = yield* graphLedgerOf(proposed.rootId)
          if (
            !Schema.is(TaskGraphHeadAdmissionSchema)({
              rootId: proposed.rootId,
              currentHeadRevisionId: root.value.graphHeadRevisionId,
              currentRevision: ledger?.fold.revision ?? 0,
              currentRootGoalRef: root.value.goalHead,
              proposedRevision: proposed,
            })
          )
            return yield* failure(
              "stale_head",
              "Graph admission did not replace the exact root Task graph and Goal heads.",
            )
          const held = ledger ?? {
            head: proposed.revisionId,
            address: proposed.contentAddress,
            fold: emptyTaskResponsibilityGraphFold(),
            births: new Map<string, string>(),
          }
          const checked = checkTaskResponsibilityGraphRevision(
            held.fold,
            proposed,
          )
          if ("issue" in checked) {
            yield* Schema.decodeUnknownEffect(
              TaskResponsibilityGraphLedgerSchema,
            )([...(yield* getGraph(proposed.rootId)), proposed])
            return yield* failure("invalid_record", checked.issue)
          }
          for (const mutation of proposed.mutations)
            if (
              mutation.kind === "revise_task_goal" &&
              mutation.goalRef.taskId === root.value.originEvidenceRef.taskId &&
              mutation.goalRef.revisionId !== root.value.goalHead.revisionId
            )
              return yield* failure(
                "invalid_record",
                "Revise a root Task through the root Task goal reconciliation command.",
              )
          yield* insertGraph(proposed)
          checked.apply()
          recordBirths(held.births, proposed)
          held.head = proposed.revisionId
          held.address = proposed.contentAddress
          graphLedgers.set(graphLedgerKey(proposed.rootId), held)
          return proposed
        }),
        sqlite,
      ).pipe(Effect.mapError(normalizeFailure))

    const reconcileGoal: TaskAuthorityRepositoryApi["reconcileGoal"] = (
      input,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const proposed = yield* Schema.decodeUnknownEffect(
            RootGoalReconciliationSchema,
            { onExcessProperty: "error" },
          )(input)
          const history = yield* getGraph(proposed.goal.ref.rootId)
          const existingGoal = yield* readTaskGoal({
            database: sqlite,
            ref: proposed.goal.ref,
          })
          if (
            Option.isNone(existingGoal) ||
            encodeTaskGoal(existingGoal.value) !== encodeTaskGoal(proposed.goal)
          )
            return yield* failure(
              "invalid_record",
              "Goal reconciliation follows the revised Task's recorded goal change.",
            )
          const existingGraph = history.find(
            (entry) => entry.revisionId === proposed.graph.revisionId,
          )
          if (existingGraph) {
            if (encodeGraph(existingGraph) !== encodeGraph(proposed.graph))
              return yield* failure(
                "idempotency_conflict",
                "Goal reconciliation identity was already used with different content.",
              )
            return proposed
          }
          const subtree = yield* subtreeTaskIds({
            database: sqlite,
            rootId: proposed.goal.ref.rootId,
            taskId: proposed.goal.ref.taskId,
          })
          const taskHeads = new Map<string, string>()
          for (const revision of history) {
            for (const mutation of revision.mutations) {
              if (
                (mutation.kind === "admit_task" ||
                  mutation.kind === "admit_replay_task" ||
                  mutation.kind === "revise_task_goal") &&
                (proposed.goal.ref.taskId === proposed.goal.ref.rootId ||
                  subtree.has(mutation.goalRef.taskId))
              )
                taskHeads.set(
                  mutation.goalRef.taskId,
                  mutation.goalRef.revisionId,
                )
            }
          }
          for (const erased of yield* erasedTaskIds({
            database: sqlite,
            rootId: proposed.goal.ref.rootId,
          }))
            taskHeads.delete(erased)
          const dispositions = proposed.graph.mutations.filter(
            (mutation) => mutation.kind === "reconcile_task",
          )
          if (
            dispositions.length !== taskHeads.size ||
            dispositions.some(
              (mutation) =>
                taskHeads.get(mutation.taskGoalRef.taskId) !==
                mutation.taskGoalRef.revisionId,
            )
          )
            return yield* failure(
              "invalid_record",
              "Goal reconciliation requires an explicit disposition for every existing Task under the revised Task at its exact Goal head.",
            )
          yield* appendGraph(proposed.graph)
          return proposed
        }),
        sqlite,
      ).pipe(Effect.mapError(normalizeFailure))

    const updateViewer: TaskAuthorityRepositoryApi["updateViewer"] = (
      state,
      expectedRevision,
      authenticatedViewerPrincipalId,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const proposed = yield* Schema.decodeUnknownEffect(
            TaskViewerStateSchema,
          )(state)
          if (proposed.viewerPrincipalId !== authenticatedViewerPrincipalId)
            return yield* failure(
              "viewer_authority",
              "Viewer state belongs to the authenticated viewer.",
            )
          if (proposed.revision !== expectedRevision + 1)
            return yield* failure(
              "stale_head",
              "Viewer revision must advance its exact prior revision.",
            )
          if (
            proposed.archived ||
            proposed.hidden ||
            proposed.inboxSettled ||
            proposed.snoozedUntil !== null
          ) {
            const pending = yield* db
              .select({
                interactionId: outerRequestTaskProjection.interactionId,
              })
              .from(outerRequestTaskProjection)
              .where(
                and(
                  eq(outerRequestTaskProjection.rootId, proposed.rootId),
                  eq(outerRequestTaskProjection.status, "pending"),
                ),
              )
              .limit(1)
              .get()
            if (pending)
              return yield* failure(
                "viewer_authority",
                "A root Task with pending approvals or questions must remain active, visible, and unsnoozed.",
              )
          }
          const key = and(
            eq(outerRootViewerStates.rootId, proposed.rootId),
            eq(
              outerRootViewerStates.viewerPrincipalId,
              proposed.viewerPrincipalId,
            ),
          )
          const current = yield* db
            .select()
            .from(outerRootViewerStates)
            .where(key)
            .get()
          const values = {
            rootId: proposed.rootId,
            viewerPrincipalId: proposed.viewerPrincipalId,
            revision: proposed.revision,
            unread: proposed.unread,
            selectedTaskGoalRefJson:
              proposed.selectedTaskGoalRef === null
                ? null
                : canonicalJson(proposed.selectedTaskGoalRef),
            viewedThroughEvidenceRefJson:
              proposed.viewedThroughEvidenceRef === null
                ? null
                : encodeEvidence(proposed.viewedThroughEvidenceRef),
            inboxSettled: proposed.inboxSettled,
            pinned: proposed.pinned,
            snoozedUntil: proposed.snoozedUntil,
            archived: proposed.archived,
            hidden: proposed.hidden,
            updatedAt: proposed.updatedAt,
          }
          if (
            current !== undefined &&
            current.revision === proposed.revision &&
            canonicalJson({ ...current }) === canonicalJson(values)
          )
            return proposed
          if ((current?.revision ?? 0) !== expectedRevision)
            return yield* failure(
              "stale_head",
              "Viewer state changed before this update.",
            )
          if (current)
            yield* db
              .update(outerRootViewerStates)
              .set(values)
              .where(
                and(key, eq(outerRootViewerStates.revision, expectedRevision)),
              )
              .run()
          else yield* db.insert(outerRootViewerStates).values(values).run()
          return proposed
        }),
        sqlite,
      ).pipe(Effect.mapError(normalizeFailure))

    const commitAdmission: TaskAuthorityRepositoryApi["commitAdmission"] = (
      input,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const graph = yield* Schema.decodeUnknownEffect(
            TaskResponsibilityGraphRevisionSchema,
            { onExcessProperty: "error" },
          )(input.graph)
          const admitted = graph.mutations.flatMap((mutation) =>
            mutation.kind === "admit_task" ? [mutation.goalRef] : [],
          )
          if (
            admitted.length !== input.taskGoals.length ||
            input.taskGoals.some(
              (goal) =>
                goal.ref.rootId !== graph.rootId ||
                goal.revision !== 1 ||
                goal.rootGoalRef?.revisionId !== graph.rootGoalRef.revisionId ||
                !admitted.some(
                  (ref) =>
                    ref.taskId === goal.ref.taskId &&
                    ref.revisionId === goal.ref.revisionId,
                ),
            )
          )
            return yield* failure(
              "invalid_record",
              "Admission Task Goals must equal the graph's complete admitted Task set under the root Task's goal.",
            )
          if (yield* replayedGraph(graph)) return yield* Effect.void
          const root = yield* getRoot(graph.rootId)
          if (Option.isNone(root))
            return yield* failure(
              "not_found",
              "Admission requires its existing Task root.",
            )
          if (graph.rootGoalRef.revisionId !== root.value.goalHead.revisionId)
            return yield* failure(
              "stale_head",
              "Admission must bind the current root Task Goal revision.",
            )
          yield* appendGraph(graph)
          return yield* Effect.void
        }),
        sqlite,
      ).pipe(Effect.mapError(normalizeFailure))

    const verifyStagedGraphAdmission = (input: {
      readonly rootId: string
      readonly rootGoalRevisionId: string
      readonly taskIds: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const births = (yield* graphLedgerOf(input.rootId))?.births
        const admitted = [...new Set(input.taskIds)].filter(
          (taskId) => births?.get(taskId) === input.rootGoalRevisionId,
        )
        if (admitted.length !== input.taskIds.length)
          return yield* failure(
            "invalid_record",
            "The enclosing Task graph transaction must materialize every staged Task with its exact root Task Goal binding.",
          )
        return yield* Effect.void
      })

    const stageGraphAdmission: TaskAuthorityRepositoryApi["stageGraphAdmission"] =
      (input) =>
        Effect.gen(function* () {
          const transaction = yield* SqliteTransactionContext
          const materialization = yield* Effect.serviceOption(
            TaskGraphMaterialization,
          )
          if (
            Option.isNone(transaction) ||
            transaction.value.database !== db ||
            transaction.value.readOnly ||
            Option.isNone(materialization) ||
            materialization.value.rootId !== input.rootId ||
            materialization.value.rootGoalRevisionId !==
              input.rootGoalRevisionId ||
            input.taskIds.some(
              (taskId) => !materialization.value.taskIds.includes(taskId),
            )
          )
            return yield* failure(
              "invalid_record",
              "Graph staging requires its exact root Task, Goal and Task-graph selection authority in its active writable materialization transaction.",
            )
          const admitted: ReadonlyMap<string, string> =
            (yield* graphLedgerOf(input.rootId))?.births ?? new Map()
          if (input.taskIds.every((taskId) => admitted.has(taskId))) {
            yield* verifyStagedGraphAdmission(input)
            return yield* Effect.void
          }
          if (input.taskIds.some((taskId) => admitted.has(taskId)))
            return yield* failure(
              "invalid_record",
              "A new graph admission cannot claim a previously admitted Task birth.",
            )
          const root = yield* getRoot(input.rootId)
          if (Option.isNone(root))
            return yield* failure(
              "not_found",
              "Graph staging requires its existing Task root.",
            )
          if (root.value.goalHead.revisionId !== input.rootGoalRevisionId)
            return yield* failure(
              "stale_head",
              "Graph staging must bind the current root Task Goal revision.",
            )
          registerSqliteTransactionFlusher(
            transaction.value,
            `task-graph-admission:${input.rootId}:${input.taskIds.join(",")}`,
            () => verifyStagedGraphAdmission(input).pipe(Effect.orDie),
          )
          return yield* Effect.void
        }).pipe(Effect.mapError(normalizeFailure))

    return TaskAuthorityRepository.of({
      getRoot,
      getGoal,
      getGraph,
      getGraphProposal,
      getGraphRevisionCount,
      openGraph,
      commitAdmission,
      stageGraphAdmission,
      reconcileGoal,
      appendGraph,
      updateViewer,
    })
  }),
)
