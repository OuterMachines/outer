import type {
  TaskPlacePin,
  TaskPlaceRequest,
} from "@outer/gate/contracts/place"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import type {
  SpaceDeclaration,
  TaskDeclaration,
} from "@outer/gate/contracts/space-declaration"
import type { TaskRecord } from "@outer/gate/contracts/task"
import { isSavedProgram } from "@outer/gate/contracts/task-execution"
import type {
  TaskTrigger,
  TaskTriggerInput,
} from "@outer/gate/contracts/task-trigger"
import { canonicalJson } from "@outer/utils/canonical-json"
import { taskReceivesChannel } from "@outer/gate/contracts/channel-receiver"
import { keepsAdmittedTools } from "#outer/task/persistence/task-tools-kept"
import type { Types } from "effect"

export type DeclaredRootRecord = StoredTask & {
  readonly declaration: TaskDeclaration
}

function declaredRootTitle(declaration: SpaceDeclaration) {
  return declaration.title ?? declaration.key
}

function standingOf(declaration: SpaceDeclaration) {
  return declaration.goal === undefined || declaration.standing === true
}

function sameExecutor(
  root: Pick<TaskRecord, "executor">,
  declaration: SpaceDeclaration,
) {
  const declared = declaration.executor ?? { kind: "agent" as const }
  if (isSavedProgram(declared))
    return (
      root.executor?.kind === "program" &&
      root.executor.saved === declared.saved &&
      root.executor.plugin === declared.plugin
    )
  return (
    canonicalJson(root.executor ?? { kind: "agent" }) ===
    canonicalJson(declared)
  )
}

export function declarationKeepsRoot(input: {
  readonly root: DeclaredRootRecord
  readonly declaration: SpaceDeclaration
}) {
  const { root, declaration } = input
  return (
    sameExecutor(root, declaration) &&
    (root.declaration.withoutGoal === true) ===
      (declaration.goal === undefined) &&
    (root.standing === true) === standingOf(declaration) &&
    (root.declaration.member !== undefined) ===
      (declaration.perMember === true) &&
    taskReceivesChannel(root) === declaration.receives &&
    keepsAdmittedTools({ stored: root, next: { tools: declaration.tools } })
  )
}

export function declaredPlaceKept(
  marker: TaskDeclaration,
  declaration: SpaceDeclaration,
) {
  return (
    marker.place !== undefined &&
    declaration.place !== undefined &&
    canonicalJson(marker.place) === canonicalJson(declaration.place)
  )
}

export function pinNamesRequest(
  pin: TaskPlacePin | undefined,
  request: TaskPlaceRequest | undefined,
) {
  if (request === undefined) return true
  const wanted = [
    { placeId: request.placeId, computer: request.computer },
    ...(request.fallbacks ?? []),
  ]
  const listed = pin?.list ?? []
  return (
    listed.length === wanted.length &&
    wanted.every((entry, index) => {
      const held = listed[index]
      return (
        held !== undefined &&
        held.placeId === entry.placeId &&
        (entry.computer === undefined ||
          held.host?.computerId === entry.computer)
      )
    })
  )
}

function triggerInputOf(trigger: TaskTriggerInput | TaskTrigger) {
  return canonicalJson({
    key: trigger.key,
    source: trigger.source,
    ...(trigger.instructions === undefined
      ? {}
      : { instructions: trigger.instructions }),
  })
}

export function declaredTriggerChanges(input: {
  readonly held: ReadonlyArray<TaskTrigger> | undefined
  readonly declared: ReadonlyArray<TaskTriggerInput> | undefined
}) {
  const held = new Map(
    (input.held ?? []).map((trigger) => [triggerInputOf(trigger), trigger]),
  )
  const kept: Array<TaskTrigger> = []
  const added: Array<TaskTriggerInput> = []
  for (const trigger of input.declared ?? []) {
    const same = held.get(triggerInputOf(trigger))
    if (same === undefined) added.push(trigger)
    else kept.push(same)
  }
  return {
    kept,
    added,
    changed: added.length > 0 || kept.length !== (input.held ?? []).length,
  }
}

export function followingRecord(input: {
  readonly root: DeclaredRootRecord
  readonly declaration: SpaceDeclaration
  readonly triggers: ReadonlyArray<TaskTrigger> | "held"
  readonly place: TaskPlacePin | undefined | "held"
}): DeclaredRootRecord {
  const { root, declaration } = input
  const next: Types.Mutable<DeclaredRootRecord> = {
    ...root,
    title: declaredRootTitle(declaration),
  }
  delete next.instructions
  delete next.wake
  delete next.tools
  if (declaration.instructions !== undefined)
    next.instructions = declaration.instructions
  if (declaration.wake !== undefined) next.wake = declaration.wake
  if (declaration.tools !== undefined) next.tools = [...declaration.tools]
  if (input.triggers !== "held") {
    delete next.triggers
    if (input.triggers.length > 0) next.triggers = [...input.triggers]
  }
  if (input.place !== "held") {
    delete next.place
    if (input.place !== undefined) next.place = input.place
  }
  const marker: Types.Mutable<TaskDeclaration> = { ...root.declaration }
  delete marker.default
  delete marker.warm
  delete marker.catches
  delete marker.place
  if (declaration.warm !== undefined) marker.warm = declaration.warm
  if (declaration.default === true) marker.default = true
  if (declaration.catches !== undefined)
    marker.catches = [...declaration.catches]
  if (declaration.place !== undefined) marker.place = declaration.place
  next.declaration = marker
  return next
}

export function followsDeclaration(input: {
  readonly root: DeclaredRootRecord
  readonly declaration: SpaceDeclaration
}) {
  return (
    canonicalJson(
      followingRecord({ ...input, triggers: "held", place: "held" }),
    ) === canonicalJson(input.root) &&
    !declaredTriggerChanges({
      held: input.root.triggers,
      declared: input.declaration.triggers,
    }).changed
  )
}
