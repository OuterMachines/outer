import type { TaskHandlesOverride } from "@outer/gate/contracts/handles"
import {
  type TaskCreate,
  type TaskCreateDependency,
  TaskCreateDependencySchema,
  type TaskCreateNode,
  TaskCreateSchema,
  taskCreateNodeIssue,
  taskCreateNodeRecurring,
  taskCreateWithPlaces,
} from "@outer/gate/contracts/task-graph"
import {
  CREATE_TASK_RESULTS_TO_CREATOR,
  CREATE_TASK_RESULTS_TO_NOBODY,
  type CreateTaskDependency,
  type CreateTaskInput,
  type CreateTaskNode,
  type TaskPort,
} from "@outer/gate/contracts/task-tools"
import { Effect, Schema, type Types } from "effect"

type TaskGraphLabel = TaskCreateNode["key"]

function refused(message: string) {
  return Effect.fail(new Error(message))
}

function dependencyOf(input: {
  readonly node: CreateTaskNode
  readonly dependency: CreateTaskDependency
  readonly keys: ReadonlyMap<string, TaskGraphLabel>
}): Effect.Effect<TaskCreateDependency, Error> {
  const { node, dependency, keys } = input
  if (typeof dependency === "string") {
    const key = keys.get(dependency)
    return Effect.succeed(key === undefined ? { taskId: dependency } : { key })
  }
  return Schema.decodeUnknownEffect(TaskCreateDependencySchema)(dependency, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(
      (cause) => new Error(`Node ${node.key}, dependsOn: ${cause.message}`),
    ),
  )
}

function parentsIssue(nodes: ReadonlyArray<CreateTaskNode>) {
  const parentOf = new Map<string, string | undefined>(
    nodes.map((node) => [node.key, node.parent]),
  )
  for (const node of nodes) {
    if (node.parent === undefined) continue
    if (!parentOf.has(node.parent))
      return `Node ${node.key} names parent ${node.parent}, which is no node of this call.`
    const seen = new Set<string>([node.key])
    for (
      let above: string | undefined = node.parent;
      above !== undefined;
      above = parentOf.get(above)
    ) {
      if (seen.has(above))
        return `Node ${node.key} is its own ancestor through its parents.`
      seen.add(above)
    }
  }
  return undefined
}

type CallResults = "creator" | "nobody"

function callResultsOf(
  nodes: ReadonlyArray<CreateTaskNode>,
): Effect.Effect<CallResults | undefined, Error> {
  const top = nodes.filter((node) => node.parent === undefined)
  const chosen = new Set(
    top.flatMap((node) =>
      node.resultsTo === CREATE_TASK_RESULTS_TO_CREATOR ||
      node.resultsTo === CREATE_TASK_RESULTS_TO_NOBODY
        ? [node.resultsTo]
        : [],
    ),
  )
  const counted = top.filter(
    (node) =>
      node.resultsTo === CREATE_TASK_RESULTS_TO_CREATOR ||
      node.resultsTo === CREATE_TASK_RESULTS_TO_NOBODY,
  ).length
  if (chosen.size === 0) return Effect.succeed(undefined)
  if (chosen.size > 1 || counted !== top.length)
    return refused(
      'resultsTo "creator" or "nobody" is one choice for all the top nodes of a call that creates new roots, Tasks under another parent or Tasks in another Space: set the same value on each top node, or split the call.',
    )
  return Effect.succeed(
    chosen.has(CREATE_TASK_RESULTS_TO_CREATOR) ? "creator" : "nobody",
  )
}

function routedNode(input: {
  readonly node: CreateTaskNode
  readonly fields: TaskCreateNode
  readonly placedByCall: boolean
}): Effect.Effect<TaskCreateNode, Error> {
  const { node, fields, placedByCall } = input
  const routed: Types.Mutable<TaskCreateNode> = { ...fields }
  if (node.model !== undefined) {
    if (node.executionSelection !== undefined)
      return refused(
        `Node ${node.key} sets both model and executionSelection; give only model.`,
      )
    routed.executionSelection = node.model
  }
  const resultsTo = node.resultsTo
  if (resultsTo === undefined) return Effect.succeed(routed)
  if (
    resultsTo !== CREATE_TASK_RESULTS_TO_CREATOR &&
    resultsTo !== CREATE_TASK_RESULTS_TO_NOBODY
  ) {
    routed.resultsTo = resultsTo
    return Effect.succeed(routed)
  }
  if (resultsTo === CREATE_TASK_RESULTS_TO_CREATOR && node.detached === true)
    return refused(
      `Node ${node.key}: detached and resultsTo "creator" contradict, since a detached Task's results never wake the Task above it. Leave detached out to be woken by it.`,
    )
  if (placedByCall) return Effect.succeed(routed)
  if (resultsTo === CREATE_TASK_RESULTS_TO_NOBODY) routed.parentWaits = false
  else if (taskCreateNodeRecurring(node)) routed.parentWaits = true
  return Effect.succeed(routed)
}

export function taskCreateOfNodes(
  input: CreateTaskInput,
): Effect.Effect<TaskCreate, Error> {
  return Effect.gen(function* () {
    const { nodes, question: _question, ...call } = input
    if (nodes === undefined)
      return yield* refused(
        "tools.tasks.create takes either nodes or a question.",
      )
    const keys = new Map<string, TaskGraphLabel>()
    for (const node of nodes) {
      if (keys.has(node.key))
        return yield* refused(
          `Every node of one tools.tasks.create call has its own key: ${node.key} is used twice.`,
        )
      keys.set(node.key, node.key)
    }
    const parentIssue = parentsIssue(nodes)
    if (parentIssue !== undefined) return yield* refused(parentIssue)
    const placedElsewhere =
      call.roots === true ||
      call.parent !== undefined ||
      call.space !== undefined
    const callResults = placedElsewhere
      ? yield* callResultsOf(nodes)
      : undefined
    const flat: Array<{
      readonly parent: string | undefined
      readonly node: TaskCreateNode
    }> = []
    for (const node of nodes) {
      const {
        parent,
        placement,
        dependsOn,
        forward: _forward,
        ports: _ports,
        handles: _handles,
        continues: _continues,
        model: _model,
        resultsTo: _resultsTo,
        ...fields
      } = node
      if (
        placement === "auto" &&
        (placedElsewhere ||
          parent !== undefined ||
          node.place !== undefined ||
          node.executor?.kind === "program" ||
          node.standing ||
          node.triggers !== undefined ||
          node.continues !== undefined ||
          node.forkTurns !== undefined ||
          node.checkout !== undefined ||
          node.files !== undefined ||
          node.runsAs !== undefined ||
          node.ports !== undefined)
      )
        return yield* refused(
          "Automatic placement requires a new independent Agent child with no Place pin or shared state.",
        )
      const routed = yield* routedNode({
        node,
        fields,
        placedByCall: placedElsewhere && parent === undefined,
      })
      const own: TaskCreateNode =
        dependsOn === undefined
          ? routed
          : {
              ...routed,
              dependsOn: yield* Effect.forEach(dependsOn, (dependency) =>
                dependencyOf({ node, dependency, keys }),
              ),
            }
      if (node.checkout !== undefined)
        return yield* refused(
          `Node ${node.key}, checkout: tools.tasks.create takes no checkout; a Task checks out what it needs itself, with tools.files.task action checkout.`,
        )
      const issue = taskCreateNodeIssue(own)
      if (issue !== undefined)
        return yield* refused(
          `Node ${node.key}, ${issue.path.join(".")}: ${issue.issue}`,
        )
      flat.push({ parent, node: own })
    }
    const treesUnder = (
      parent: string | undefined,
    ): ReadonlyArray<TaskCreateNode> =>
      flat
        .filter((entry) => entry.parent === parent)
        .map(({ node }) => {
          const children = treesUnder(node.key)
          return children.length === 0 ? node : { ...node, children }
        })
    const placed = taskCreateWithPlaces({ trees: treesUnder(undefined) })
    if (placed.kind === "refused")
      return yield* refused(`${placed.issue} Nothing was created.`)
    const trees = placed.call.trees
    const create =
      callResults === undefined
        ? { ...call, trees }
        : { ...call, trees, wait: callResults === "creator" }
    return yield* Schema.decodeUnknownEffect(TaskCreateSchema)(create, {
      onExcessProperty: "error",
    }).pipe(Effect.mapError((cause) => new Error(cause.message)))
  })
}

export function taskPortsByKey(
  input: CreateTaskInput,
): ReadonlyMap<string, ReadonlyArray<TaskPort>> {
  return new Map(
    (input.nodes ?? []).flatMap((node) =>
      node.ports === undefined || node.ports.length === 0
        ? []
        : [[node.key, node.ports] as const],
    ),
  )
}

export function taskHandlesByKey(
  input: CreateTaskInput,
): ReadonlyMap<string, TaskHandlesOverride> {
  return new Map(
    (input.nodes ?? []).flatMap((node) =>
      node.handles === undefined ? [] : [[node.key, node.handles] as const],
    ),
  )
}

export function forwardedMessageIdsByKey(
  input: CreateTaskInput,
): ReadonlyMap<string, ReadonlyArray<string>> {
  return new Map(
    (input.nodes ?? []).flatMap((node) =>
      node.forward === undefined ? [] : [[node.key, node.forward] as const],
    ),
  )
}

const RemovedCreateTaskFieldsSchema = Schema.Struct({
  wait: Schema.optional(Schema.Json),
  nodes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.optional(Schema.Json),
        parentWaits: Schema.optional(Schema.Json),
        places: Schema.optional(Schema.Json),
        executor: Schema.optional(
          Schema.Struct({ modelHint: Schema.optional(Schema.Json) }),
        ),
      }),
    ),
  ),
})

export const decodeRemovedCreateTaskFields = Schema.decodeUnknownOption(
  RemovedCreateTaskFieldsSchema,
)

export function removedCreateTaskFieldRefusal(
  found: Schema.Schema.Type<typeof RemovedCreateTaskFieldsSchema>,
): string | undefined {
  if (found.wait !== undefined)
    return 'wait_removed: tools.tasks.create no longer takes wait. Set resultsTo on each top node instead: "creator" to be woken by its result, "nobody" for no one. Nothing was created.'
  for (const node of found.nodes ?? []) {
    const key = JSON.stringify(node.key ?? "")
    if (node.parentWaits !== undefined)
      return `parentWaits_removed: node ${key} sets parentWaits, which tools.tasks.create no longer takes: use resultsTo "nobody" instead of parentWaits false, or "creator" instead of true. Nothing was created.`
    if (node.places !== undefined)
      return `places_removed: node ${key} sets places, which tools.tasks.create no longer takes: name place instead, one place or several in order, such as "firecracker@omarchy" or ["local-computer-sandboxed", "local-computer"]. A child of yours that works in your working copy is place "<your working copy’s Place>:parent". with and readOnly are gone: to work in a VM another of your Tasks holds, name that VM in place, as "firecracker@omarchy:vm-3k9"; to build on that Task's work, the child checks out with tools.files.task action checkout and that Task's taskId; to keep it from changing something, say so in its goal. Nothing was created.`
    if (node.executor?.modelHint !== undefined)
      return `modelHint_removed: node ${key} sets executor.modelHint, which tools.tasks.create no longer takes: set model, or say in the goal what the Task should run on. Nothing was created.`
  }
  return undefined
}
