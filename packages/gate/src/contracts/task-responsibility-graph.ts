import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { RootIdWireSchema } from "@outer/gate/contracts/task-refs"
import {
  TaskAuthorityIdSchema,
  TaskAuthorityTimestampSchema,
  RootGoalRefSchema,
  TaskMutationProvenanceSchema,
  RootRevisionNumberSchema,
  TaskGoalRefSchema,
} from "@outer/gate/contracts/root-goal"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { Schema } from "effect"

export const TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION =
  "task-responsibility-graph.v1" as const

export const TaskResponsibilityEdgeSchema = Schema.Struct({
  kind: Schema.Literals(["lineage", "continuation"]),
  edgeId: TaskAuthorityIdSchema,
  fromTaskId: TaskAuthorityIdSchema,
  toTaskId: TaskAuthorityIdSchema,
  evidenceRef: TaskEvidenceRefSchema,
}).check(
  Schema.makeFilter((edge) =>
    edge.fromTaskId === edge.toTaskId
      ? "Responsibility edges connect distinct Tasks."
      : undefined,
  ),
)
export type TaskResponsibilityEdge = Schema.Schema.Type<
  typeof TaskResponsibilityEdgeSchema
>

export const TaskResponsibilityMutationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("admit_task"),
    label: TaskAuthorityIdSchema,
    goalRef: TaskGoalRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("admit_replay_task"),
    goalRef: TaskGoalRefSchema,
    parentTaskGoalRef: TaskGoalRefSchema,
    rewindEvidenceRef: TaskEvidenceRefSchema,
  }).check(
    Schema.makeFilter((mutation) =>
      mutation.parentTaskGoalRef.rootId !== mutation.goalRef.rootId ||
      mutation.parentTaskGoalRef.taskId === mutation.goalRef.taskId
        ? "Historical replay requires a distinct parent Task in the same root Task."
        : undefined,
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("add_edge"),
    edge: TaskResponsibilityEdgeSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_edge"),
    edgeId: TaskAuthorityIdSchema,
    evidenceRef: TaskEvidenceRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("revise_task_goal"),
    goalRef: TaskGoalRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("reconcile_task"),
    taskGoalRef: TaskGoalRefSchema,
    disposition: Schema.Literals([
      "retain",
      "stale",
      "supersede",
      "cancel",
      "replan",
    ]),
    replacementTaskId: Schema.NullOr(TaskAuthorityIdSchema),
    evidenceRef: TaskEvidenceRefSchema,
  }).check(
    Schema.makeFilter((mutation) =>
      (mutation.disposition === "supersede") !==
      (mutation.replacementTaskId !== null)
        ? "Only superseding a Task requires an admitted replacement Task."
        : mutation.replacementTaskId === mutation.taskGoalRef.taskId
          ? "A Task cannot supersede itself."
          : undefined,
    ),
  ),
])
export type TaskResponsibilityMutation = Schema.Schema.Type<
  typeof TaskResponsibilityMutationSchema
>

export const TaskResponsibilityGraphRevisionSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_RESPONSIBILITY_GRAPH_SCHEMA_VERSION),
  rootId: RootIdWireSchema,
  revisionId: TaskAuthorityIdSchema,
  revision: RootRevisionNumberSchema,
  expectedPriorHeadRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
  rootGoalRef: RootGoalRefSchema,
  proposingTaskId: TaskAuthorityIdSchema,
  proposalId: TaskAuthorityIdSchema,
  receiptId: TaskAuthorityIdSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  provenance: TaskMutationProvenanceSchema,
  mutations: Schema.Array(TaskResponsibilityMutationSchema).check(
    Schema.isMinLength(1),
  ),
  contentAddress: GatewayContentAddressSchema,
  committedAt: TaskAuthorityTimestampSchema,
})
  .check(
    Schema.makeFilter((value) => {
      if (value.rootId !== value.rootGoalRef.rootId)
        return "Graph Goal binding belongs to its root Task."
      if (
        (value.revision === 1) !==
        (value.expectedPriorHeadRevisionId === null)
      ) {
        return "Only the initial graph revision has no prior head."
      }
      if (value.revisionId === value.expectedPriorHeadRevisionId)
        return "A graph revision cannot replace itself."
      const labels = new Set<string>()
      const tasks = new Set<string>()
      const reconciledTasks = new Set<string>()
      for (const mutation of value.mutations) {
        if (mutation.kind === "reconcile_task") {
          if (
            mutation.taskGoalRef.rootId !== value.rootId ||
            reconciledTasks.has(mutation.taskGoalRef.taskId)
          )
            return "A graph revision reconciles each owning root Task's Task once."
          reconciledTasks.add(mutation.taskGoalRef.taskId)
        }
        if (mutation.kind === "admit_task") {
          if (
            labels.has(mutation.label) ||
            tasks.has(mutation.goalRef.taskId)
          ) {
            return "A graph revision resolves each Task label and identity once."
          }
          labels.add(mutation.label)
          tasks.add(mutation.goalRef.taskId)
        }
        if (
          mutation.kind === "admit_task" ||
          mutation.kind === "admit_replay_task" ||
          mutation.kind === "revise_task_goal"
        ) {
          const goal = mutation.goalRef
          if (
            goal.rootId !== value.rootId ||
            (goal.taskId === value.rootId &&
              goal.revisionId !== value.rootGoalRef.revisionId)
          ) {
            return "Every accepted Task Goal binds the exact graph root Task Goal revision."
          }
        }
      }
      return undefined
    }),
  )
  .annotate({ identifier: "TaskResponsibilityGraphRevision" })
export type TaskResponsibilityGraphRevision = Schema.Schema.Type<
  typeof TaskResponsibilityGraphRevisionSchema
>

export type TaskResponsibilityGraphFold = {
  head: string | null
  rootId: string | null
  revision: number
  readonly revisionIds: Set<string>
  readonly taskGoalRevisionIds: Map<string, Set<string>>
  readonly taskHeads: Map<string, string>
  readonly edgeIds: Set<string>
}

export function emptyTaskResponsibilityGraphFold(): TaskResponsibilityGraphFold {
  return {
    head: null,
    rootId: null,
    revision: 0,
    revisionIds: new Set(),
    taskGoalRevisionIds: new Map(),
    taskHeads: new Map(),
    edgeIds: new Set(),
  }
}

export function checkTaskResponsibilityGraphRevision(
  fold: TaskResponsibilityGraphFold,
  revision: TaskResponsibilityGraphRevision,
): { readonly issue: string } | { readonly apply: () => void } {
  if (fold.rootId !== null && revision.rootId !== fold.rootId)
    return { issue: "A graph ledger belongs to one root Task." }
  if (fold.revisionIds.has(revision.revisionId))
    return { issue: "Graph revision identities cannot be reused." }
  if (
    revision.expectedPriorHeadRevisionId !== fold.head ||
    revision.revision !== fold.revision + 1
  )
    return {
      issue:
        "Graph reconstruction requires every revision in consecutive head order.",
    }
  const goalRevisionIds = new Map<string, Set<string>>()
  const heads = new Map<string, string>()
  const addedEdges = new Set<string>()
  const removedEdges = new Set<string>()
  const headOf = (taskId: string) =>
    heads.get(taskId) ?? fold.taskHeads.get(taskId)
  const hasEdge = (edgeId: string) =>
    addedEdges.has(edgeId) ||
    (fold.edgeIds.has(edgeId) && !removedEdges.has(edgeId))
  for (const mutation of revision.mutations) {
    switch (mutation.kind) {
      case "admit_replay_task":
      case "admit_task": {
        if (
          mutation.kind === "admit_replay_task" &&
          headOf(mutation.parentTaskGoalRef.taskId) !==
            mutation.parentTaskGoalRef.revisionId
        )
          return {
            issue:
              "Historical replay must bind its exact admitted parent Task Goal.",
          }
        const goal = mutation.goalRef
        if (headOf(goal.taskId) !== undefined)
          return {
            issue: "Task admission requires a unique birth and initial Goal.",
          }
        goalRevisionIds.set(goal.taskId, new Set([goal.revisionId]))
        heads.set(goal.taskId, goal.revisionId)
        break
      }
      case "revise_task_goal": {
        const goal = mutation.goalRef
        const known = goalRevisionIds.get(goal.taskId)
        const held = fold.taskGoalRevisionIds.get(goal.taskId)
        if (
          (known === undefined && held === undefined) ||
          known?.has(goal.revisionId) === true ||
          (known === undefined && held?.has(goal.revisionId) === true)
        )
          return {
            issue:
              "A Task Goal mutation must replace its admitted Task's head with a new revision identity.",
          }
        goalRevisionIds.set(
          goal.taskId,
          new Set([...(known ?? held ?? []), goal.revisionId]),
        )
        heads.set(goal.taskId, goal.revisionId)
        break
      }
      case "reconcile_task":
        if (
          headOf(mutation.taskGoalRef.taskId) !==
            mutation.taskGoalRef.revisionId ||
          (mutation.replacementTaskId !== null &&
            headOf(mutation.replacementTaskId) === undefined)
        )
          return {
            issue:
              "Task reconciliation requires its exact historical Goal and an admitted replacement.",
          }
        break
      case "add_edge":
        if (
          hasEdge(mutation.edge.edgeId) ||
          headOf(mutation.edge.fromTaskId) === undefined ||
          headOf(mutation.edge.toTaskId) === undefined
        )
          return {
            issue:
              "Graph edges require unique identities and previously admitted Tasks.",
          }
        addedEdges.add(mutation.edge.edgeId)
        removedEdges.delete(mutation.edge.edgeId)
        break
      case "remove_edge":
        if (!hasEdge(mutation.edgeId))
          return { issue: "Graph edge removal requires an existing edge." }
        addedEdges.delete(mutation.edgeId)
        removedEdges.add(mutation.edgeId)
        break
    }
  }
  return {
    apply: () => {
      fold.rootId = revision.rootId
      fold.revisionIds.add(revision.revisionId)
      for (const [taskId, ids] of goalRevisionIds)
        fold.taskGoalRevisionIds.set(taskId, ids)
      for (const [taskId, head] of heads) fold.taskHeads.set(taskId, head)
      for (const edgeId of removedEdges) fold.edgeIds.delete(edgeId)
      for (const edgeId of addedEdges) fold.edgeIds.add(edgeId)
      fold.head = revision.revisionId
      fold.revision = revision.revision
    },
  }
}

export const TaskResponsibilityGraphLedgerSchema = Schema.Array(
  TaskResponsibilityGraphRevisionSchema,
).check(
  Schema.makeFilter((revisions) => {
    const fold = emptyTaskResponsibilityGraphFold()
    for (const revision of revisions) {
      const checked = checkTaskResponsibilityGraphRevision(fold, revision)
      if ("issue" in checked) return checked.issue
      checked.apply()
    }
    return undefined
  }),
)

export const TaskGraphHeadAdmissionSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  currentHeadRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
  currentRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  currentRootGoalRef: RootGoalRefSchema,
  proposedRevision: TaskResponsibilityGraphRevisionSchema,
}).check(
  Schema.makeFilter((value) => {
    const proposed = value.proposedRevision
    if (
      proposed.rootId !== value.rootId ||
      value.currentRootGoalRef.rootId !== value.rootId
    ) {
      return "Graph admission must address exactly one root Task."
    }
    if (
      proposed.expectedPriorHeadRevisionId !== value.currentHeadRevisionId ||
      proposed.revision !== value.currentRevision + 1
    ) {
      return "Graph admission refuses a stale head or nonconsecutive revision."
    }
    return proposed.rootGoalRef.revisionId !==
      value.currentRootGoalRef.revisionId
      ? "Graph admission refuses a stale root Task Goal binding."
      : undefined
  }),
)

export const decodeTaskResponsibilityGraphRevision = Schema.decodeUnknownEffect(
  TaskResponsibilityGraphRevisionSchema,
  {
    onExcessProperty: "error",
  },
)
export const decodeTaskGraphHeadAdmission = Schema.decodeUnknownEffect(
  TaskGraphHeadAdmissionSchema,
  { onExcessProperty: "error" },
)
