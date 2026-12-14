import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { TaskBudgetsSchema } from "@outer/gate/contracts/task-execution"
import { TaskFileHandoffSchema } from "@outer/gate/contracts/task-files"
import { ExecutionSelectionTupleSchema } from "@outer/gate/contracts/execution-selection"
import {
  PARENT_PLACE_VM,
  parsePlaceName,
  printPlaceName,
  type TaskPlaceRequest,
  TaskPlaceRequestEntrySchema,
} from "@outer/gate/contracts/place"
import { SpaceDelegatedConsequenceSchema } from "@outer/gate/contracts/spaces"
import { RootIdWireSchema } from "@outer/gate/contracts/task-refs"
import {
  GoalContentSchema,
  RootGoalRefSchema,
} from "@outer/gate/contracts/root-goal"
import { TaskGraphLabelSchema } from "@outer/gate/contracts/task-graph-primitives"
export { TaskGraphLabelSchema } from "@outer/gate/contracts/task-graph-primitives"
import {
  ReceiptIdSchema,
  type TaskDependency,
  TaskEvidenceRefSchema,
  TaskIdSchema,
  TaskRefSchema,
  TaskStatusLineSchema,
} from "@outer/gate/contracts/task"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { Schema, type Types } from "effect"
import {
  TaskCwdSchema,
  TaskCreateExecutorSchema,
  TaskForkTurnsSchema,
  TaskInstructionsSchema,
  TaskStartFolderSchema,
  TaskToolsSchema,
  TaskWakeSchema,
} from "@outer/gate/contracts/task-execution"
export {
  TaskCwdSchema,
  TaskForkTurnsSchema,
  taskCwdIssue,
} from "@outer/gate/contracts/task-execution"
import {
  DeclarableTaskTriggerInputsSchema,
  taskTriggersWaitIssue,
} from "@outer/gate/contracts/task-trigger"

export const TASK_GRAPH_ADMISSION_RECEIPT_SCHEMA_VERSION =
  "task-graph-admission-receipt.v3" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
export const TaskCreateTimestampSchema = NonEmptyStringSchema.check(
  Schema.makeFilter((value) => {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() === value
      ? undefined
      : "A Task time is a canonical UTC ISO timestamp."
  }),
)
const TaskGraphProposalIdSchema = NonEmptyStringSchema

const TaskCreateWithSchema = Schema.Struct({
  with: NonEmptyStringSchema,
  readOnly: Schema.optional(Schema.Literal(true)),
})
const TaskCreateParentWorkspaceSchema = Schema.Struct({
  parentWorkspace: Schema.Literal(true),
})
const TaskCreateListSchema = Schema.Struct({
  list: Schema.optional(
    Schema.Array(TaskPlaceRequestEntrySchema).check(Schema.isMinLength(1)),
  ),
})

export const TaskCreatePlacesSchema = Schema.Union([
  TaskCreateWithSchema,
  TaskCreateParentWorkspaceSchema,
  TaskCreateListSchema,
]).annotate({
  identifier: "TaskCreatePlaces",
  description:
    'Older Tasks use list for ordered Places, selecting the first available one for the Attempt. A missing list uses the Space’s order. The parentWorkspace option runs a child in its creator’s working copy, now spelled "<place>:parent". Outer rejects with and readOnly. Use the VM name to join another Task’s VM or its branch to build on its work.',
})
export type TaskCreatePlaces = Schema.Schema.Type<typeof TaskCreatePlacesSchema>

export const ParentWorkspaceRefusalReasonSchema = Schema.Literals([
  "new_root",
  "not_own_child",
  "standing",
  "detached",
  "cwd_outside",
  "parent_has_no_workspace",
  "parent_place_holds_files",
]).annotate({
  identifier: "ParentWorkspaceRefusalReason",
  description:
    "Why a child may not work in its creator's copy: it would be a new root; it is not the creating Task's own direct child; it is standing or detached; its cwd is not a directory inside the creator's copy; neither the creator nor the Task above it whose copy the creator works in holds a folder copy on this computer; or the creator's place holds its files itself, where a child cannot work in its copy yet.",
})
export type ParentWorkspaceRefusalReason = Schema.Schema.Type<
  typeof ParentWorkspaceRefusalReasonSchema
>

export const TASK_CREATE_PLACE_DESCRIPTION =
  'Choose the Place for commands and tools when a call names none. Give one name such as "local-computer-sandboxed" or "firecracker@omarchy", a list in preference order, or a VM name such as "firecracker@omarchy:vm-3k9". The Task holds a named VM for its lifetime. Each Attempt keeps its selected Place. Omit place for the Space’s own order. A child with "<place>:parent" shares your working copy and VM there, sees unmerged edits, and ends with you without a separate merge.'

export const TaskCreatePlaceSchema = Schema.Union([
  NonEmptyStringSchema,
  Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
]).annotate({
  identifier: "TaskCreatePlace",
  description: TASK_CREATE_PLACE_DESCRIPTION,
})
export type TaskCreatePlace = Schema.Schema.Type<typeof TaskCreatePlaceSchema>

export function taskCreatePlaceNames(place: TaskCreatePlace) {
  return typeof place === "string" ? [place] : place
}

function namesParentCopy(place: TaskCreatePlace | undefined) {
  return (
    place !== undefined &&
    taskCreatePlaceNames(place).some(
      (name) => parsePlaceName(name).vm === PARENT_PLACE_VM,
    )
  )
}

export function worksInParentCopy(
  node: Pick<TaskCreateNode, "place" | "places">,
) {
  return (
    namesParentCopy(node.place) ||
    (node.places !== undefined && "parentWorkspace" in node.places)
  )
}

export function parentCopyPlaceName(node: Pick<TaskCreateNode, "place">) {
  if (node.place === undefined) return undefined
  return taskCreatePlaceNames(node.place)
    .map(parsePlaceName)
    .find((name) => name.vm === PARENT_PLACE_VM)?.place
}

export function parentWorkspaceComputerRefusal(
  node: Pick<TaskCreateNode, "place" | "places" | "standing" | "detached">,
): ParentWorkspaceRefusalReason | undefined {
  if (!worksInParentCopy(node)) return undefined
  if (node.standing === true) return "standing"
  if (node.detached === true) return "detached"
  return undefined
}

export function taskCreateWithRefusal(
  node: Pick<TaskCreateNode, "key" | "places">,
) {
  if (node.places === undefined || !("with" in node.places)) return undefined
  return `Node ${node.key} sets places with${node.places.readOnly === true ? " and readOnly" : ""}, which Outer no longer takes, so nothing was created. To have it work in a VM another of your Tasks holds, give it place naming that VM, as "firecracker@omarchy:vm-3k9" (places lists them); to have it build on that Task's work, it checks out from that Task's branch with task_files checkout and that Task's taskId; to keep it from changing something, say so in its goal.`
}

function placeEntryOfName(name: string) {
  const at = name.lastIndexOf("@")
  return at <= 0
    ? { placeId: name }
    : { placeId: name.slice(0, at), computer: name.slice(at + 1) }
}

export function taskCreatePlacesOfPlace(
  place: TaskCreatePlace,
):
  | { readonly kind: "places"; readonly places: TaskCreatePlaces }
  | { readonly kind: "parent" }
  | { readonly kind: "refused"; readonly issue: string } {
  const names = taskCreatePlaceNames(place).map(parsePlaceName)
  const parent = names.find((name) => name.vm === PARENT_PLACE_VM)
  if (parent === undefined)
    return {
      kind: "places",
      places: { list: names.map((name) => placeEntryOfName(name.place)) },
    }
  return names.length === 1
    ? { kind: "parent" }
    : {
        kind: "refused",
        issue: `${printPlaceName(parent)} makes a child that works in your copy, so it is the only place named.`,
      }
}

export function taskCreateVmNames(place: TaskCreatePlace | undefined) {
  return place === undefined
    ? []
    : taskCreatePlaceNames(place).filter((name) => {
        const vm = parsePlaceName(name).vm
        return vm !== undefined && vm !== PARENT_PLACE_VM
      })
}

export function taskCreateNodeWithPlaces(
  node: TaskCreateNode,
):
  | { readonly kind: "node"; readonly node: TaskCreateNode }
  | { readonly kind: "refused"; readonly issue: string } {
  const children: Array<TaskCreateNode> = []
  for (const child of node.children ?? []) {
    const placed = taskCreateNodeWithPlaces(child)
    if (placed.kind === "refused") return placed
    children.push(placed.node)
  }
  const { place, ...rest } = node
  const withChildren =
    node.children === undefined ? rest : { ...rest, children }
  if (place === undefined) return { kind: "node", node: withChildren }
  const placed = taskCreatePlacesOfPlace(place)
  if (placed.kind === "refused")
    return {
      kind: "refused",
      issue: `Node ${node.key}, place: ${placed.issue}`,
    }
  const namedVm = taskCreateVmNames(place).length > 0
  if (namedVm && taskCreatePlaceNames(place).length !== 1)
    return {
      kind: "refused",
      issue:
        "Node " +
        node.key +
        " names a specific VM. Give that VM alone so work cannot move to another machine.",
    }
  return placed.kind === "parent" || namedVm
    ? { kind: "node", node: { ...withChildren, place } }
    : { kind: "node", node: { ...withChildren, places: placed.places } }
}

export function taskCreateWithPlaces<
  Call extends { readonly trees: ReadonlyArray<TaskCreateNode> },
>(
  call: Call,
):
  | { readonly kind: "call"; readonly call: Call }
  | { readonly kind: "refused"; readonly issue: string } {
  const trees: Array<TaskCreateNode> = []
  for (const tree of call.trees) {
    const placed = taskCreateNodeWithPlaces(tree)
    if (placed.kind === "refused") return placed
    trees.push(placed.node)
  }
  return { kind: "call", call: { ...call, trees } }
}

export function taskPlaceRequestOf(
  places: TaskCreatePlaces | undefined,
): TaskPlaceRequest | undefined {
  if (places === undefined || !("list" in places)) return undefined
  const [first, ...fallbacks] = places.list ?? []
  if (first === undefined) return undefined
  const request: Types.Mutable<TaskPlaceRequest> = {
    placeId: first.placeId,
  }
  if (first.computer !== undefined) request.computer = first.computer
  if (fallbacks.length > 0) request.fallbacks = fallbacks
  return request
}

export const TaskCreateDependencySchema = Schema.Union([
  Schema.Struct({ key: TaskGraphLabelSchema }),
  Schema.Struct({
    taskId: NonEmptyStringSchema,
    deadline: Schema.optional(TaskCreateTimestampSchema),
  }),
]).annotate({
  identifier: "TaskCreateDependency",
  description:
    "A Task this node waits on: another node of the same call by its key, or an existing Task its creator can read, in this Space or another, by its id (or short id in this Space). This node starts once that Task has settled, whether it succeeded or failed, and reads its result.",
})
export type TaskCreateDependency = Schema.Schema.Type<
  typeof TaskCreateDependencySchema
>

export function existingTaskDependencies(
  dependsOn: ReadonlyArray<TaskCreateDependency> | undefined,
): ReadonlyArray<TaskDependency> {
  const existing: Array<TaskDependency> = []
  for (const dependency of dependsOn ?? []) {
    if (!("taskId" in dependency)) continue
    const edge: Types.Mutable<TaskDependency> = { taskId: dependency.taskId }
    if (dependency.deadline !== undefined) edge.deadline = dependency.deadline
    existing.push(edge)
  }
  return existing
}

export const TaskRunsAsSchema = Schema.Literal("sender").annotate({
  identifier: "TaskRunsAs",
  description:
    'Who this Task runs as. "sender": only for a trigger Attempt whose delivery came from an identity the Task\'s author linked; that delivery is then the sender\'s own turn and the goal what they wrote, while any other sender\'s message is content the Task reads. A standing Task runs as its sender only when the sender is its author: it is then their own standing conversation, and update_task message with runsAs "sender" passes each later message of theirs on as their turn.',
})
export type TaskRunsAs = Schema.Schema.Type<typeof TaskRunsAsSchema>

export const TASK_HANDED_FILE_PATHS_MAX = 8

export const TaskHandedFilePathsSchema = Schema.Array(
  Schema.Struct({
    path: TaskCwdSchema,
    place: Schema.optional(NonEmptyStringSchema).annotate({
      description:
        "The place to hand it from, as the places tool names it; when omitted, the place where this Task last changed files is read first.",
    }),
  }),
)
  .check(Schema.isMaxLength(TASK_HANDED_FILE_PATHS_MAX))
  .annotate({
    identifier: "TaskHandedFilePaths",
    description:
      "Files to hand to the Task, by path relative to your Task folder, such as folder/a.txt. Each appears in its .outer/files/, with the files of the message you are acting on.",
  })

export const TASK_RESULTS_TO_CONVERSATION = "conversation" as const

export const TaskResultsToSchema = Schema.Union([
  Schema.Literal(TASK_RESULTS_TO_CONVERSATION),
  NonEmptyStringSchema,
]).annotate({
  identifier: "TaskResultsTo",
  description:
    'Who is woken by this Task\'s results instead of its creator: "conversation" for the Space conversation above you, or the id of a Task you may already message; a new root the Space conversation makes may also name one of the person\'s own root Tasks in its Space. That Task depends on this one and takes each result, each run of a recurring Task, as a turn, which costs it a model turn each time; the creator does not wait on it unless detached is false. Setting resultsTo (other than "nobody") on a non-standing new root Task settles it when its turn ends unless standing is true.',
})
export type TaskResultsTo = Schema.Schema.Type<typeof TaskResultsToSchema>

export const TaskCreateCheckoutSchema = Schema.Struct({
  place: Schema.optional(NonEmptyStringSchema),
  directory: Schema.optional(NonEmptyStringSchema),
}).annotate({
  identifier: "TaskCreateCheckout",
  description:
    "The child's own checkout, made before its first command: a version of its own, started from yours as it is now, unmerged edits included (the Space folder when you have none), and separate from yours after that. It is put in place, the child's default place when omitted, and also at directory, a new or empty directory there. It is the child's to merge and goes when the child ends, so it suits a child that outlives your settlement, such as a detached dev server. Not with place \"<place>:parent\".",
})
export type TaskCreateCheckout = Schema.Schema.Type<
  typeof TaskCreateCheckoutSchema
>

export const TaskCreateNodeFieldsSchema = Schema.Struct({
  key: TaskGraphLabelSchema,
  title: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "The Task's name as a person sees it in the conversation and task lists: a few plain words, such as \"Trace the model change\". Without one, the goal's first line names it.",
  }),
  statusLine: Schema.optional(TaskStatusLineSchema).annotate({
    description:
      'What the Task is doing, shown under the conversation\'s name while it runs: one emoji, a single space, and then one or two words, such as "🔎 Tracing models". A status line of any other shape is dropped.',
  }),
  goal: GoalContentSchema,
  instructions: Schema.optional(TaskInstructionsSchema),
  budgets: Schema.optional(TaskBudgetsSchema),
  executor: Schema.optional(TaskCreateExecutorSchema),
  executionSelection: Schema.optional(ExecutionSelectionTupleSchema),
  tools: Schema.optional(TaskToolsSchema),
  replyOnly: Schema.optional(Schema.Boolean).annotate({
    description:
      "true: this Task may only reply in the thread that started it (send_message, react and request_location to any other destination are refused).",
  }),
  places: Schema.optional(TaskCreatePlacesSchema),
  place: Schema.optional(TaskCreatePlaceSchema),
  checkout: Schema.optional(TaskCreateCheckoutSchema),
  folder: Schema.optional(TaskStartFolderSchema),
  cwd: Schema.optional(TaskCwdSchema),
  standing: Schema.optional(Schema.Boolean).annotate({
    description:
      "A Task that stays open to run again: set standing: true (without triggers) to keep a long-lived session, terminal, VM, or server open across turns without auto-settling even with resultsTo or detached: true (needs no approval card); with triggers it is a recurring Task, running a new Attempt each time one fires, and it never settles on its own.",
  }),
  triggers: Schema.optional(DeclarableTaskTriggerInputsSchema),
  forkTurns: Schema.optional(TaskForkTurnsSchema),
  dependsOn: Schema.optional(Schema.Array(TaskCreateDependencySchema)),
  parentWaits: Schema.optional(Schema.Boolean).annotate({
    description:
      "false: the creator does not wait on this child, though it stays open until the child ends.",
  }),
  runsAs: Schema.optional(TaskRunsAsSchema),
  detached: Schema.optional(Schema.Boolean).annotate({
    description:
      "A child that outlives its parent's settlement: its parent does not wait on it, and the parent's settlement does not reach it, while the parent's cancel and stop do. A non-standing detached child settles when its turn ends unless standing is true. A recurring Task (standing, with triggers) is detached unless this is false or parentWaits is true, either of which keeps its creator waiting, woken by every run's result at the cost of a model turn each time.",
  }),
  resultsTo: Schema.optional(TaskResultsToSchema),
  wake: Schema.optional(TaskWakeSchema),
  files: Schema.optional(TaskHandedFilePathsSchema),
})

export interface TaskCreateNode extends Schema.Schema.Type<
  typeof TaskCreateNodeFieldsSchema
> {
  readonly children?: ReadonlyArray<TaskCreateNode> | undefined
}

export interface TaskCreateNodeEncoded extends Schema.Codec.Encoded<
  typeof TaskCreateNodeFieldsSchema
> {
  readonly children?: ReadonlyArray<TaskCreateNodeEncoded> | undefined
}

export function taskCreateNodeRecurring(
  node: Pick<TaskCreateNode, "standing" | "triggers">,
) {
  return node.standing === true && node.triggers !== undefined
}

export function taskCreateNodeKeptWaiting(
  node: Pick<TaskCreateNode, "detached" | "parentWaits">,
) {
  return node.detached === false || node.parentWaits === true
}

export function taskCreateNodeDetached(
  node: Pick<
    TaskCreateNode,
    "standing" | "triggers" | "detached" | "parentWaits"
  >,
) {
  return (
    node.detached ??
    (taskCreateNodeRecurring(node) && !taskCreateNodeKeptWaiting(node))
  )
}

export function taskCreateNodeWaitedOn(node: TaskCreateNode) {
  return (
    node.parentWaits !== false &&
    !taskCreateNodeDetached(node) &&
    (node.resultsTo === undefined || taskCreateNodeKeptWaiting(node))
  )
}

export function taskCreateNodeIssue(
  node: Schema.Schema.Type<typeof TaskCreateNodeFieldsSchema>,
) {
  if (node.detached === true && node.parentWaits === true)
    return {
      path: ["detached"],
      issue:
        "A detached child outlives its parent, so its parent never waits on it.",
    }
  const waitIssue = taskTriggersWaitIssue(node)
  if (waitIssue !== undefined) return { path: ["triggers"], issue: waitIssue }
  if (node.place !== undefined && node.places !== undefined)
    return {
      path: ["place"],
      issue:
        "place names where the Task works and replaces places: give only place.",
    }
  return undefined
}

export const TaskCreateNodeSchema: Schema.Codec<
  TaskCreateNode,
  TaskCreateNodeEncoded
> = Schema.Struct({
  ...TaskCreateNodeFieldsSchema.fields,
  children: Schema.optional(
    Schema.Array(Schema.suspend(() => TaskCreateNodeSchema)),
  ),
})
  .check(Schema.makeFilter((node) => taskCreateNodeIssue(node)))
  .annotate({
    identifier: "TaskCreateNode",
    description:
      "One Task to create, fully specified, with its own children nested as deep as needed. Every parent waits on its children unless a child sets parentWaits to false or is detached.",
  })

export type TaskCreateFlatNode = {
  readonly node: TaskCreateNode
  readonly parentKey: string | null
}

export function flattenTaskCreateTrees(
  trees: ReadonlyArray<TaskCreateNode>,
): ReadonlyArray<TaskCreateFlatNode> {
  const flat: Array<TaskCreateFlatNode> = []
  const visit = (node: TaskCreateNode, parentKey: string | null) => {
    flat.push({ node, parentKey })
    for (const child of node.children ?? []) visit(child, node.key)
  }
  for (const tree of trees) visit(tree, null)
  return flat
}

export function taskCreateTreeWithin(
  tree: TaskCreateNode,
  keys: ReadonlySet<string>,
): TaskCreateNode {
  const kept: Types.Mutable<TaskCreateNode> = { ...tree }
  if (tree.dependsOn !== undefined)
    kept.dependsOn = tree.dependsOn.filter(
      (dependency) => !("key" in dependency) || keys.has(dependency.key),
    )
  if (tree.children !== undefined)
    kept.children = tree.children.map((child) =>
      taskCreateTreeWithin(child, keys),
    )
  return kept
}

export function taskCreateForestIssue(
  trees: ReadonlyArray<TaskCreateNode>,
): string | undefined {
  const nodes = flattenTaskCreateTrees(trees)
  const keys = new Set(nodes.map(({ node }) => node.key))
  if (keys.size !== nodes.length)
    return "Every node in one create call has its own key."
  for (const { node } of nodes)
    for (const dependency of node.dependsOn ?? [])
      if ("key" in dependency && !keys.has(dependency.key))
        return `Node ${node.key} depends by key only on a node of the same call.`
  return undefined
}

export function taskCreateHasCycle(
  trees: ReadonlyArray<TaskCreateNode>,
): boolean {
  const edges = new Map<string, Array<string>>()
  for (const { node } of flattenTaskCreateTrees(trees))
    edges.set(node.key, [
      ...(node.dependsOn ?? []).flatMap((dependency) =>
        "key" in dependency ? [dependency.key] : [],
      ),
      ...(node.children ?? []).flatMap((child) =>
        taskCreateNodeWaitedOn(child) ? [child.key] : [],
      ),
    ])
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (key: string): boolean => {
    if (visiting.has(key)) return true
    if (visited.has(key)) return false
    visiting.add(key)
    for (const next of edges.get(key) ?? []) if (visit(next)) return true
    visiting.delete(key)
    visited.add(key)
    return false
  }
  return [...edges.keys()].some(visit)
}

export const TaskCreateTreesSchema = Schema.Array(TaskCreateNodeSchema).check(
  Schema.isMinLength(1),
  Schema.makeFilter(taskCreateForestIssue),
)

export const TaskCreateSchema = Schema.Struct({
  key: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "Optional name the creator gives this call: a later call from the same creator with the same key returns the Task it already created instead of creating it again.",
  }),
  space: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "The Space the Task is created in, by id or slug; the creator's own Space when omitted. Tasks in another Space are created under its conversation, or as new roots there when every one is a detached recurring Task, never as children of yours, and the creator waits on them unless wait is false or every one of them is a detached recurring Task. Give them a title, statusLine, goal and forward, never executionSelection or places: that Space plans its own work, so when the person named a model, reasoning or place, say so in the goal.",
  }),
  parent: Schema.optional(NonEmptyStringSchema).annotate({
    description:
      "An existing Task, by id or short id, to create the top nodes under; the creating Task itself when omitted in its own Space.",
  }),
  roots: Schema.optional(Schema.Boolean).annotate({
    description:
      "Create each top node as a new root (a new root Task) of the Space instead of under a parent.",
  }),
  trees: TaskCreateTreesSchema,
  wait: Schema.optional(Schema.Boolean).annotate({
    description:
      "For new roots or Tasks under another parent: the creator depends on each created top node and continues with its result. On by default for Tasks in another Space.",
  }),
  deadline: Schema.optional(TaskCreateTimestampSchema).annotate({
    description:
      "With wait, the time after which the creator stops waiting and continues with the Task reported as unfinished.",
  }),
  authorityExpiresAt: Schema.optional(TaskCreateTimestampSchema).annotate({
    description:
      "For a Task in another Space, the time after which it may no longer start or take effects on the author's behalf.",
  }),
  consequence: Schema.optional(SpaceDelegatedConsequenceSchema).annotate({
    description:
      "For a Task in another Space, an optional hint of how consequential it is; the target Space decides the class by its own rules.",
  }),
})
  .annotate(KEPT_EXACT_CONTRACT_BODY)
  .check(
    Schema.makeFilter((call) =>
      call.roots === true && call.parent !== undefined
        ? "A create call makes new roots or Tasks under one parent, not both."
        : undefined,
    ),
    Schema.makeFilter((call) =>
      call.deadline !== undefined && call.wait !== true
        ? "A deadline bounds only a wait."
        : undefined,
    ),
  )
  .annotate({ identifier: "TaskCreate" })
export type TaskCreate = Schema.Schema.Type<typeof TaskCreateSchema>

export const TaskGraphProposalSchema = Schema.Struct({
  proposalId: TaskGraphProposalIdSchema,
  rootId: RootIdWireSchema,
  expectedPriorHeadRevisionId: Schema.NullOr(NonEmptyStringSchema),
  rootGoalRef: RootGoalRefSchema,
  parentTaskId: TaskIdSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  fileHandoff: Schema.optional(TaskFileHandoffSchema),
  trees: TaskCreateTreesSchema,
}).check(
  Schema.makeFilter((proposal) =>
    proposal.rootGoalRef.rootId === proposal.rootId
      ? undefined
      : "Task graph proposals bind an exact Goal of their owning root Task.",
  ),
)
export type TaskGraphProposal = Schema.Schema.Type<
  typeof TaskGraphProposalSchema
>

export const TaskGraphAdmissionReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_GRAPH_ADMISSION_RECEIPT_SCHEMA_VERSION),
  receiptId: ReceiptIdSchema,
  proposalId: TaskGraphProposalIdSchema,
  rootId: RootIdWireSchema,
  rootGoalRef: RootGoalRefSchema,
  expectedPriorHeadRevisionId: Schema.NullOr(NonEmptyStringSchema),
  graphRevisionId: NonEmptyStringSchema,
  graphContentAddress: GatewayContentAddressSchema,
  originEvidenceRef: TaskEvidenceRefSchema,
  labelMap: Schema.Array(
    Schema.Struct({
      label: TaskGraphLabelSchema,
      taskRef: TaskRefSchema,
    }),
  ).check(Schema.isMinLength(1)),
  admittedAt: NonEmptyStringSchema,
})
export type TaskGraphAdmissionReceipt = Schema.Schema.Type<
  typeof TaskGraphAdmissionReceiptSchema
>

export const TaskGraphAdmissionRefusalSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("cycle") }),
  Schema.Struct({
    kind: Schema.Literal("confinement_conflict"),
    taskLabel: TaskGraphLabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("execution_selection_refused"),
    taskLabel: TaskGraphLabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("stale_task_head"),
  }),
  Schema.Struct({
    kind: Schema.Literal("dependency_unreadable"),
    taskLabel: TaskGraphLabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("voice_off"),
    taskLabel: TaskGraphLabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("parent_workspace_refused"),
    taskLabel: TaskGraphLabelSchema,
    reason: ParentWorkspaceRefusalReasonSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("results_to_refused"),
    taskLabel: TaskGraphLabelSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("start_folder_refused"),
    taskLabel: TaskGraphLabelSchema,
    folder: TaskStartFolderSchema,
  }),
])
export type TaskGraphAdmissionRefusal = Schema.Schema.Type<
  typeof TaskGraphAdmissionRefusalSchema
>

export const decodeTaskGraphProposal = Schema.decodeUnknownSync(
  TaskGraphProposalSchema,
  { onExcessProperty: "error" },
)
export const decodeTaskGraphAdmissionReceipt = Schema.decodeUnknownSync(
  TaskGraphAdmissionReceiptSchema,
  { onExcessProperty: "error" },
)
export const decodeTaskCreate = Schema.decodeUnknownSync(TaskCreateSchema, {
  onExcessProperty: "error",
})

export const TASK_CREATE_PEER_PATH = "/gateway/v1/computers/task-create"
export const TASK_CREATE_PEER_SCHEMA_VERSION = "task-create-peer.v1"

export const TaskCreatePeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_CREATE_PEER_SCHEMA_VERSION),
  call: TaskCreateSchema,
  sentByPerson: Schema.Boolean,
  requestedAt: NonEmptyStringSchema,
}).annotate({
  identifier: "TaskCreatePeerRequest",
  description:
    "A person's create call for new roots, sent by one of their computers to the Space's manager computer, where the new Tasks are born.",
})
export type TaskCreatePeerRequest = Schema.Schema.Type<
  typeof TaskCreatePeerRequestSchema
>

export const TaskCreatePeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("created"),
    created: Schema.Array(
      Schema.Struct({
        key: NonEmptyStringSchema,
        taskId: NonEmptyStringSchema,
        rootId: NonEmptyStringSchema,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    code: NonEmptyStringSchema,
    message: Schema.String,
  }),
]).annotate({ identifier: "TaskCreatePeerReply" })
export type TaskCreatePeerReply = Schema.Schema.Type<
  typeof TaskCreatePeerReplySchema
>
