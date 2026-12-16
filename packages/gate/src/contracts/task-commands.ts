import { TaskWhenBusySchema } from "@outer/gate/contracts/task-intake"
import {
  ForwardedFromSchema,
  ForwardedMessageSchema,
  StoredMessageFileSchema,
} from "@outer/gate/contracts/task-files"
import {
  ExecutionSelectionTupleSchema,
  ExecutionSelectionSourceSchema,
} from "@outer/gate/contracts/execution-selection"
import { RootIdWireSchema } from "@outer/gate/contracts/task-refs"
import { TurnFromChannelSchema } from "@outer/gate/contracts/turn-from"
import {
  AdmissionDestinationSchema,
  RootAuthorityContextSchema,
  TaskSnapshotRootSchema,
  TaskViewerStateSchema,
} from "@outer/gate/contracts/task-authority"
import {
  GoalContentSchema,
  TaskAuthorityIdSchema,
  TaskAuthorityTimestampSchema,
  RootGoalRefSchema,
  TaskMutationProvenanceSchema,
  RootRevisionNumberSchema,
  TaskGoalRefSchema,
  TaskGoalRevisionSchema,
} from "@outer/gate/contracts/root-goal"
import {
  TaskResponsibilityGraphLedgerSchema,
  TaskResponsibilityGraphRevisionSchema,
} from "@outer/gate/contracts/task-responsibility-graph"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import {
  TaskBlockedReasonSchema,
  TaskShortIdSchema,
  TaskAttemptPhaseSchema,
  TaskStatusSchema,
  taskLabel,
} from "@outer/gate/contracts/task"
import { Effect, Schema } from "effect"

export const TASK_COMMAND_SCHEMA_VERSION = "task-command.v1" as const
export const TASK_SNAPSHOT_SCHEMA_VERSION = "task-snapshot.v1" as const

const CommandFields = {
  schemaVersion: Schema.Literal(TASK_COMMAND_SCHEMA_VERSION),
  provenance: TaskMutationProvenanceSchema,
}
const TaskCommandFields = {
  ...CommandFields,
  rootId: RootIdWireSchema,
}
const ControlCommandFields = {
  ...TaskCommandFields,
  expectedControlHeadRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
}

export const RootGoalReconciliationSchema = Schema.Struct({
  goal: TaskGoalRevisionSchema,
  graph: TaskResponsibilityGraphRevisionSchema,
}).check(
  Schema.makeFilter(({ goal, graph }) =>
    goal.revision === 1 ||
    (goal.ref.taskId === goal.ref.rootId) !== (goal.rootGoalRef === null) ||
    graph.rootId !== goal.ref.rootId ||
    graph.rootGoalRef.revisionId !==
      (goal.rootGoalRef ?? goal.ref).revisionId ||
    !Schema.toEquivalence(TaskMutationProvenanceSchema)(
      graph.provenance,
      goal.provenance,
    ) ||
    !graph.mutations.some((mutation) => mutation.kind === "reconcile_task") ||
    graph.mutations.filter((mutation) => mutation.kind === "revise_task_goal")
      .length !== 1 ||
    !graph.mutations.some(
      (mutation) =>
        mutation.kind === "revise_task_goal" &&
        Schema.toEquivalence(TaskGoalRefSchema)(mutation.goalRef, goal.ref),
    )
      ? "Goal revision requires one owning graph reconciliation under the same command, bound to the root Task's goal head."
      : undefined,
  ),
)
export type RootGoalReconciliation = Schema.Schema.Type<
  typeof RootGoalReconciliationSchema
>

export const TaskCommandSchema = Schema.Union([
  Schema.Struct({
    ...CommandFields,
    kind: Schema.Literal("admit"),
    destination: AdmissionDestinationSchema,
    originEvidenceRef: TaskEvidenceRefSchema,
    goal: GoalContentSchema,
    title: Schema.NullOr(TaskAuthorityIdSchema),
    executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
    selectionSource: ExecutionSelectionSourceSchema,
  }),
  Schema.Struct({
    ...TaskCommandFields,
    kind: Schema.Literal("revise_goal"),
    expectedGoalHead: RootGoalRefSchema,
    goal: TaskGoalRevisionSchema,
    graphRevision: TaskResponsibilityGraphRevisionSchema,
  }),
  Schema.Struct({
    ...TaskCommandFields,
    kind: Schema.Literal("admit_graph"),
    revision: TaskResponsibilityGraphRevisionSchema,
  }),
  Schema.Struct({
    ...TaskCommandFields,
    kind: Schema.Literal("revise_task"),
    taskId: TaskAuthorityIdSchema,
    expectedTaskGoalRevisionId: TaskAuthorityIdSchema,
    revision: TaskGoalRevisionSchema,
    graphRevision: TaskResponsibilityGraphRevisionSchema,
  }),
  Schema.Struct({
    ...ControlCommandFields,
    kind: Schema.Literal("select_result"),
    taskId: TaskAuthorityIdSchema,
    resultEvidenceRef: TaskEvidenceRefSchema,
  }),
  Schema.Struct({
    ...TaskCommandFields,
    kind: Schema.Literal("update_viewer"),
    expectedViewerRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    state: TaskViewerStateSchema,
  }),
  Schema.Struct({
    ...TaskCommandFields,
    kind: Schema.Literal("rename"),
    taskId: TaskAuthorityIdSchema,
    expectedTitleRevision: RootRevisionNumberSchema,
    title: Schema.NullOr(TaskAuthorityIdSchema),
  }),
  Schema.Struct({
    ...ControlCommandFields,
    kind: Schema.Literal("retention"),
    action: Schema.Literals(["retain", "expire", "delete"]),
    retainUntil: Schema.NullOr(TaskAuthorityTimestampSchema),
    taskId: Schema.optional(TaskAuthorityIdSchema).annotate({
      description:
        "For delete only: the Task whose subtree is deleted, that Task and every Task under it. Omitted, or the root itself, deletes the whole Task tree.",
    }),
  }),
]).check(
  Schema.makeFilter((command) => {
    const nestedProvenance =
      command.kind === "revise_goal"
        ? command.graphRevision.provenance
        : command.kind === "admit_graph" || command.kind === "revise_task"
          ? command.revision.provenance
          : null
    if (
      nestedProvenance !== null &&
      !Schema.toEquivalence(TaskMutationProvenanceSchema)(
        command.provenance,
        nestedProvenance,
      )
    ) {
      return "A root Task mutation must retain its exact command provenance."
    }
    switch (command.kind) {
      case "revise_goal": {
        const goal = command.goal
        return goal.ref.rootId !== command.rootId ||
          command.expectedGoalHead.rootId !== command.rootId ||
          goal.parentRevisionId !== command.expectedGoalHead.revisionId ||
          !Schema.is(RootGoalReconciliationSchema)({
            goal,
            graph: command.graphRevision,
          })
          ? "Goal revision requires one goal revision in the graph, the exact owning root Task and the expected parent head."
          : undefined
      }
      case "admit_graph":
        return command.revision.rootId !== command.rootId
          ? "Graph revision must belong to the commanded root Task."
          : undefined
      case "revise_task":
        return command.revision.ref.rootId !== command.rootId ||
          command.revision.ref.taskId !== command.taskId ||
          command.revision.parentRevisionId !==
            command.expectedTaskGoalRevisionId ||
          command.graphRevision.rootId !== command.rootId ||
          !Schema.toEquivalence(TaskMutationProvenanceSchema)(
            command.graphRevision.provenance,
            command.provenance,
          ) ||
          (command.revision.rootGoalRef === null
            ? command.revision.ref.revisionId
            : command.revision.rootGoalRef.revisionId) !==
            command.graphRevision.rootGoalRef.revisionId ||
          command.graphRevision.mutations.filter(
            (mutation) => mutation.kind === "revise_task_goal",
          ).length !== 1 ||
          !command.graphRevision.mutations.some(
            (mutation) =>
              mutation.kind === "revise_task_goal" &&
              Schema.toEquivalence(TaskGoalRefSchema)(
                mutation.goalRef,
                command.revision.ref,
              ),
          )
          ? "Task revision requires the exact owning root Task, Task and parent head, and exactly one goal revision, within its supplied responsibility graph revision."
          : undefined
      case "retention":
        return command.taskId !== undefined && command.action !== "delete"
          ? "Only a delete names the Task whose subtree it acts on."
          : undefined
      case "update_viewer":
        return command.state.rootId !== command.rootId ||
          command.state.revision !== command.expectedViewerRevision + 1 ||
          command.provenance.author.kind !== "context_identity" ||
          command.provenance.author.contextIdentityId !==
            command.state.viewerPrincipalId
          ? "Viewer updates require the exact root Task, authenticated viewer and next viewer revision."
          : undefined
      default:
        return undefined
    }
  }),
)
export type TaskCommand = Schema.Schema.Type<typeof TaskCommandSchema>

export function taskCommandSubjectTaskId(command: TaskCommand) {
  switch (command.kind) {
    case "rename":
    case "revise_task":
      return command.taskId
    case "revise_goal":
      return command.goal.ref.taskId
    case "retention":
      return command.taskId !== undefined && command.taskId !== command.rootId
        ? command.taskId
        : null
    default:
      return null
  }
}

export const TASK_VERB_COMMAND_SCHEMA_VERSION = "task-verb-command.v1" as const

const TaskVerbCommandFields = {
  schemaVersion: Schema.Literal(TASK_VERB_COMMAND_SCHEMA_VERSION),
  commandId: TaskAuthorityIdSchema,
  taskId: TaskAuthorityIdSchema,
}

export const TaskVerbCommandSchema = Schema.Union([
  Schema.Struct({
    ...TaskVerbCommandFields,
    kind: Schema.Literal("task.turn"),
    text: Schema.String.check(Schema.isMinLength(1)),
    whenBusy: Schema.optional(TaskWhenBusySchema),
    fromTask: Schema.optional(
      Schema.Struct({
        taskId: TaskAuthorityIdSchema,
        forwardedFrom: Schema.optional(ForwardedFromSchema),
        forwarded: Schema.optional(Schema.Array(ForwardedMessageSchema)),
        forwardedNote: Schema.optional(
          Schema.String.check(Schema.isMinLength(1)),
        ),
        files: Schema.optional(Schema.Array(StoredMessageFileSchema)),
        passesOnFiles: Schema.optional(Schema.Literal(false)),
        channel: Schema.optional(TurnFromChannelSchema).annotate({
          description:
            "The chat message the Task hands on as its sender's own turn: the computer that holds the receiving Task records the turn as the person's, from that chat, as it would had the Task run there.",
        }),
      }),
    ),
  }),
  Schema.Struct({
    ...TaskVerbCommandFields,
    kind: Schema.Literal("task.stop"),
    reason: TaskAuthorityIdSchema,
  }),
  Schema.Struct({
    ...TaskVerbCommandFields,
    kind: Schema.Literal("task.cancel"),
    reason: TaskAuthorityIdSchema,
    endsDeclaredRoot: Schema.optional(
      Schema.Struct({
        rulesVersionId: TaskAuthorityIdSchema,
        rulesRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
    ).annotate({
      description:
        "Set when the runtime ends a declared root because the Space's rules no longer declare it: the rules version and its revision that removed the root. The holder applies the end only once it has derived that revision, and refuses it as declared again when its own rules then declare the root.",
    }),
  }),
  Schema.Struct({
    ...TaskVerbCommandFields,
    kind: Schema.Literal("task.settle"),
    reason: TaskAuthorityIdSchema,
  }),
]).annotate({
  identifier: "TaskVerbCommand",
  description:
    "A person's turn, stop, cancel or settle on one Task, carried to whichever computer holds the Task. Settle stops the Task's work and marks it succeeded.",
})
export type TaskVerbCommand = Schema.Schema.Type<typeof TaskVerbCommandSchema>

export const TaskControlRecordSchema = Schema.Struct({
  rootId: RootIdWireSchema,
  revisionId: TaskAuthorityIdSchema,
  parentRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
  command: TaskCommandSchema,
  effectEvidenceRef: TaskEvidenceRefSchema,
  committedAt: TaskAuthorityTimestampSchema,
})
  .check(
    Schema.makeFilter((record) => {
      if (
        record.command.kind === "admit" ||
        record.command.rootId !== record.rootId
      )
        return "A root Task control record must address its existing root Task."
      if (record.command.kind === "rename")
        return "A root Task's title is a mergeable setting, not a control record."
      if (
        record.command.kind === "retention" &&
        taskCommandSubjectTaskId(record.command) !== null
      )
        return "A subtree delete is not a root Task control record."
      if (record.revisionId === record.parentRevisionId)
        return "A root Task control revision cannot replace itself."
      return "expectedControlHeadRevisionId" in record.command &&
        record.command.expectedControlHeadRevisionId !== record.parentRevisionId
        ? "A root Task control record must replace its command's exact expected head."
        : undefined
    }),
  )
  .annotate({ identifier: "TaskControlRecord" })

export function taskControlDomain(command: TaskCommand) {
  switch (command.kind) {
    case "select_result":
      return "result"
    case "retention":
      return "retention"
    default:
      return null
  }
}

export const TaskSnapshotSubjectSchema = Schema.Struct({
  taskId: TaskAuthorityIdSchema,
  title: Schema.NullOr(TaskAuthorityIdSchema),
  titleRevision: RootRevisionNumberSchema,
}).annotate({
  identifier: "TaskSnapshotSubject",
  description:
    "The Task this snapshot was asked for, whose subtree it projects: its id, title and title revision. A root Task's subject is the root itself.",
})
export type TaskSnapshotSubject = Schema.Schema.Type<
  typeof TaskSnapshotSubjectSchema
>

export const TaskSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_SNAPSHOT_SCHEMA_VERSION),
  root: TaskSnapshotRootSchema,
  subject: TaskSnapshotSubjectSchema,
  goal: Schema.NullOr(TaskGoalRevisionSchema),
  graph: TaskResponsibilityGraphLedgerSchema,
  controls: Schema.Array(
    TaskControlRecordSchema.check(
      Schema.makeFilter((record) =>
        record.command.kind === "update_viewer"
          ? "Viewer commands are private and are not shared root Task control receipts."
          : undefined,
      ),
    ),
  ),
  context: Schema.NullOr(RootAuthorityContextSchema),
  tasks: Schema.Array(
    Schema.Struct({
      taskId: TaskAuthorityIdSchema,
      shortId: TaskShortIdSchema,
      title: Schema.optional(TaskAuthorityIdSchema),
      updatedAt: TaskAuthorityTimestampSchema,
      goal: TaskGoalRevisionSchema,
      goalContent: GoalContentSchema,
      status: TaskStatusSchema,
      phase: Schema.optional(TaskAttemptPhaseSchema),
      blockedReason: Schema.optional(TaskBlockedReasonSchema),
    }),
  ),
  viewer: Schema.NullOr(TaskViewerStateSchema),
  result: Schema.NullOr(
    Schema.Struct({
      controlRevisionId: TaskAuthorityIdSchema,
      taskId: TaskAuthorityIdSchema,
      evidenceRef: TaskEvidenceRefSchema,
    }),
  ),
  blockers: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals([
        "approval",
        "question",
        "dependency",
        "execution",
        "authority",
      ]),
      taskId: Schema.NullOr(TaskAuthorityIdSchema),
      evidenceRef: TaskEvidenceRefSchema,
    }),
  ),
  evidenceSummary: Schema.Struct({
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    frontierRef: TaskEvidenceRefSchema,
  }),
})
  .check(
    Schema.makeFilter((snapshot) => {
      const root = snapshot.root
      if (
        (snapshot.context !== null &&
          snapshot.context.rootId !== root.rootId) ||
        (snapshot.viewer !== null && snapshot.viewer.rootId !== root.rootId) ||
        snapshot.controls.some((entry) => entry.rootId !== root.rootId) ||
        snapshot.tasks.some(
          (entry) =>
            entry.goal.ref.rootId !== root.rootId ||
            entry.goal.ref.taskId !== entry.taskId,
        )
      ) {
        return "A root Task snapshot composes only records owned by its root Task."
      }
      const taskIds = new Set(snapshot.tasks.map((entry) => entry.taskId))
      if (taskIds.size !== snapshot.tasks.length)
        return "A root Task snapshot projects each Task once."
      const subjectIsRoot =
        snapshot.subject.taskId === root.originEvidenceRef.taskId
      const subjectTask = snapshot.tasks.find(
        (entry) => entry.taskId === snapshot.subject.taskId,
      )
      if (subjectTask === undefined && !subjectIsRoot)
        return "A Task snapshot projects the Task it was asked for."
      if (
        subjectIsRoot &&
        (snapshot.subject.title !== root.title ||
          snapshot.subject.titleRevision !== root.titleRevision)
      )
        return "A root Task snapshot's subject carries the root Task's own title."
      const controls = new Map(
        snapshot.controls.map((entry) => [entry.revisionId, entry]),
      )
      if (controls.size !== snapshot.controls.length)
        return "A root Task snapshot projects each control receipt once."
      for (const control of snapshot.controls) {
        const seen = new Set<string>([control.revisionId])
        let parent = control.parentRevisionId
        while (parent !== null) {
          if (seen.has(parent))
            return "A root Task control receipt history cannot contain a cycle."
          seen.add(parent)
          const prior = controls.get(parent)
          if (prior === undefined)
            return "A root Task control receipt history must include every parent."
          if (
            taskControlDomain(prior.command) !==
            taskControlDomain(control.command)
          )
            return "A root Task control receipt cannot replace another control domain."
          parent = prior.parentRevisionId
        }
      }
      if (
        (snapshot.result !== null && !taskIds.has(snapshot.result.taskId)) ||
        snapshot.blockers.some(
          (entry) => entry.taskId !== null && !taskIds.has(entry.taskId),
        )
      ) {
        return "Snapshot result and blocker references must resolve to projected Tasks."
      }
      if (snapshot.context === null)
        return "Ordinary root Task snapshots require their exact space and folder context."
      if (
        Object.entries(root.controlHeads).some(
          ([domain, head]) =>
            head !== null &&
            (!controls.has(head) ||
              taskControlDomain(controls.get(head)!.command) !== domain),
        )
      )
        return "Every root Task control head must resolve to its exact receipt."
      if (
        snapshot.goal === null ||
        (subjectTask !== undefined &&
          !Schema.toEquivalence(TaskGoalRefSchema)(
            snapshot.goal.ref,
            subjectTask.goal.ref,
          )) ||
        (subjectIsRoot &&
          (snapshot.goal.ref.rootId !== root.rootId ||
            snapshot.goal.ref.revisionId !== root.goalHead.revisionId))
      ) {
        return "Snapshot Goal must resolve the exact Goal head of the Task it was asked for."
      }
      if (
        (subjectIsRoot || snapshot.result !== null) &&
        (snapshot.result?.controlRevisionId ?? null) !==
          root.controlHeads.result
      ) {
        return "Snapshot result must resolve the exact root Task result control head."
      }
      const taskGoals = new Map<
        string,
        Schema.Schema.Type<typeof TaskGoalRefSchema>
      >()
      let priorHead: string | null = null
      let revision = 0
      for (const entry of snapshot.graph) {
        if (
          entry.rootId !== root.rootId ||
          entry.expectedPriorHeadRevisionId !== priorHead ||
          entry.revision !== revision + 1
        ) {
          return "Snapshot graph must be the complete consecutive root Task revision ledger."
        }
        for (const mutation of entry.mutations) {
          if (
            mutation.kind === "admit_task" ||
            mutation.kind === "admit_replay_task" ||
            mutation.kind === "revise_task_goal"
          ) {
            taskGoals.set(mutation.goalRef.taskId, mutation.goalRef)
          }
        }
        priorHead = entry.revisionId
        revision = entry.revision
      }
      if (priorHead !== root.graphHeadRevisionId)
        return "Snapshot graph must resolve the exact root Task graph head."
      if (
        snapshot.tasks.some((entry) => {
          const goal = taskGoals.get(entry.taskId)
          return (
            goal !== undefined &&
            !Schema.toEquivalence(TaskGoalRefSchema)(goal, entry.goal.ref)
          )
        })
      ) {
        return "Snapshot Task Goals must equal the graph heads this computer holds."
      }
      return snapshot.tasks.some((entry) =>
        entry.taskId === root.originEvidenceRef.taskId
          ? entry.goal.rootGoalRef !== null ||
            entry.goal.ref.revisionId !== root.goalHead.revisionId
          : entry.goal.rootGoalRef === null,
      )
        ? "The root Task owns the root Task Goal; every other Task binds an exact root goal revision."
        : undefined
    }),
  )
  .annotate({ identifier: "TaskSnapshot" })
export type TaskSnapshot = Schema.Schema.Type<typeof TaskSnapshotSchema>

export function taskSnapshotIsRoot(snapshot: TaskSnapshot) {
  return snapshot.subject.taskId === snapshot.root.originEvidenceRef.taskId
}

function taskSnapshotSubjectTask(snapshot: TaskSnapshot) {
  return snapshot.tasks.find((task) => task.taskId === snapshot.subject.taskId)
}

export function taskSnapshotShortId(snapshot: TaskSnapshot) {
  return taskSnapshotSubjectTask(snapshot)?.shortId
}

export function taskSnapshotTitle(snapshot: TaskSnapshot) {
  if (snapshot.root.kind !== "ordinary") return "Space conversation"
  const shortId = taskSnapshotShortId(snapshot)
  return shortId === undefined
    ? (snapshot.subject.title ??
        `${taskSnapshotIsRoot(snapshot) ? "root Task" : "Task"} ${snapshot.subject.taskId}`)
    : taskLabel({ title: snapshot.subject.title, shortId })
}

export function taskSnapshotClosure(snapshot: TaskSnapshot) {
  return snapshot.root.kind === "ordinary" && taskSnapshotIsRoot(snapshot)
    ? snapshot.root.closed
    : null
}

export function taskSnapshotCancellation(snapshot: TaskSnapshot) {
  const closed = taskSnapshotClosure(snapshot)
  return closed?.outcome === "canceled" ? closed : null
}

export function taskSnapshotStatus(snapshot: TaskSnapshot) {
  const closed = taskSnapshotClosure(snapshot)
  const subject = taskSnapshotIsRoot(snapshot)
    ? undefined
    : taskSnapshotSubjectTask(snapshot)?.status
  if (closed?.outcome === "canceled" || subject === "canceled")
    return "canceled"
  if (closed?.outcome === "failed" || subject === "failed") return "failed"
  if (closed?.outcome === "settled" || subject === "settled") return "completed"
  if (snapshot.tasks.some((task) => task.status === "running")) return "running"
  if (
    snapshot.blockers.length > 0 ||
    snapshot.tasks.some(
      (task) => task.blockedReason !== undefined || task.status === "failed",
    )
  )
    return "blocked"
  if (
    snapshot.tasks.some(
      (task) =>
        task.status === "waiting" ||
        task.status === "stopped" ||
        task.status === "done",
    )
  )
    return "waiting"
  return "open"
}

export function taskSnapshotUpdatedAt(snapshot: TaskSnapshot) {
  return [
    snapshot.root.createdAt,
    ...(snapshot.root.kind === "ordinary" && snapshot.root.closed !== null
      ? [snapshot.root.closed.closedAt]
      : []),
    ...snapshot.graph.map((revision) => revision.committedAt),
    ...snapshot.controls.map((record) => record.committedAt),
    ...snapshot.tasks.flatMap((task) => [
      task.goal.provenance.recordedAt,
      task.updatedAt,
    ]),
  ]
    .sort()
    .at(-1)!
}

export const TaskCommandSnapshotSchema = Schema.Struct({
  snapshot: TaskSnapshotSchema,
  author: TaskMutationProvenanceSchema.fields.author,
})
export type TaskCommandSnapshot = Schema.Schema.Type<
  typeof TaskCommandSnapshotSchema
>

export const TaskSnapshotQuerySchema = Schema.Struct({
  rootId: RootIdWireSchema,
  taskId: TaskAuthorityIdSchema,
  viewerPrincipalId: TaskAuthorityIdSchema,
  minimumGraphHeadRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
})
export type TaskSnapshotQuery = Schema.Schema.Type<
  typeof TaskSnapshotQuerySchema
>

export class TaskCommandRefusal extends Schema.TaggedError<TaskCommandRefusal>()(
  "TaskCommandRefusal",
  {
    commandId: TaskAuthorityIdSchema,
    code: Schema.Literals([
      "stale_head",
      "idempotency_conflict",
      "authority",
      "workflow_required",
      "not_found",
      "seat_not_held",
      "secret_detected",
      "refused",
    ]),
    evidenceRef: Schema.NullOr(TaskEvidenceRefSchema),
  },
) {}

export interface TaskCommandQueryService {
  readonly execute: (
    command: TaskCommand,
  ) => Effect.Effect<
    Schema.Schema.Type<typeof TaskEvidenceRefSchema>,
    TaskCommandRefusal
  >
  readonly snapshot: (
    query: TaskSnapshotQuery,
  ) => Effect.Effect<TaskSnapshot, TaskCommandRefusal>
}

export const decodeTaskCommand = Schema.decodeUnknownEffect(TaskCommandSchema, {
  onExcessProperty: "error",
})
export const decodeTaskSnapshot = Schema.decodeUnknownEffect(
  TaskSnapshotSchema,
  { onExcessProperty: "error" },
)
