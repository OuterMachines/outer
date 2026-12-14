import { Result, Schema, Types } from "effect"
import {
  SpaceExecutionDefaultsSchema,
  spaceExecutionRefusal,
  type ExecutionSelectionTuple,
  type SpaceExecutionDefaults,
  SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-selection"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import { setupExecution } from "#internal/setup"

export const modelKey = (route: ExecutionSelectionTuple["modelRouteRef"]) =>
  JSON.stringify([route.accessProviderId, route.routeId])
export const decodeDefaults = Schema.decodeUnknownResult(
  SpaceExecutionDefaultsSchema,
  {
    onExcessProperty: "error",
  },
)
export const allProcessorDefaults: SpaceExecutionDefaults = {
  schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
  processorSelection: { mode: "all" },
}

export type ExecutionRole = "default" | "permission" | "voice"
export const EXECUTION_ROLES: ReadonlyArray<ExecutionRole> = [
  "default",
  "permission",
  "voice",
]
export type ExecutionChoice = SpaceExecutionSetup["choices"][number]

export const processorAllowed = (
  defaults: SpaceExecutionDefaults,
  processorId: string,
) =>
  defaults.processorSelection.mode === "all" ||
  defaults.processorSelection.processorIds.includes(processorId)

const roleKind = (
  setup: SpaceExecutionSetup,
  role: ExecutionRole,
): ReadonlyArray<ExecutionChoice> =>
  role === "permission"
    ? (setup.permissionChoices ?? setup.choices)
    : setup.choices.filter(
        (choice) => (choice.liveCall === true) === (role === "voice"),
      )

export const sameExecution = (
  choice: ExecutionChoice,
  execution: ExecutionSelectionTuple,
) =>
  choice.processorId === execution.processorId &&
  choice.agentId === execution.agentId &&
  choice.modelRouteRef !== undefined &&
  modelKey(choice.modelRouteRef) === modelKey(execution.modelRouteRef)

export const roleChoices = (
  setup: SpaceExecutionSetup,
  defaults: SpaceExecutionDefaults,
  role: ExecutionRole,
) =>
  roleKind(setup, role).filter((choice) => {
    const execution = setupExecution(choice)
    return (
      execution !== undefined &&
      spaceExecutionRefusal(defaults, execution) === undefined
    )
  })

const routeOwners = (setup: SpaceExecutionSetup) => {
  const owners = new Map<
    string,
    {
      readonly route: ExecutionSelectionTuple["modelRouteRef"]
      readonly label: string
      readonly processorIds: Set<string>
    }
  >()
  for (const choice of [...setup.choices, ...(setup.permissionChoices ?? [])])
    if (choice.modelRouteRef) {
      const key = modelKey(choice.modelRouteRef)
      const owner = owners.get(key) ?? {
        route: choice.modelRouteRef,
        label: choice.label,
        processorIds: new Set<string>(),
      }
      owner.processorIds.add(choice.processorId)
      owners.set(key, owner)
    }
  return owners
}

const ownedByAllowed = (
  defaults: SpaceExecutionDefaults,
  processorIds: ReadonlySet<string>,
) => [...processorIds].some((id) => processorAllowed(defaults, id))

const withModelsScoped = (
  setup: SpaceExecutionSetup,
  previous: SpaceExecutionDefaults,
  next: SpaceExecutionDefaults,
): SpaceExecutionDefaults => {
  const selection = next.modelSelection
  if (selection?.mode !== "selected") return next
  const owners = routeOwners(setup)
  const listed = new Set(selection.modelRouteRefs.map(modelKey))
  const routes = [
    ...selection.modelRouteRefs.filter((route) => {
      const owner = owners.get(modelKey(route))
      return owner === undefined || ownedByAllowed(next, owner.processorIds)
    }),
    ...[...owners].flatMap(([key, owner]) =>
      !listed.has(key) &&
      [...owner.processorIds].some(
        (id) => processorAllowed(next, id) && !processorAllowed(previous, id),
      )
        ? [owner.route]
        : [],
    ),
  ]
  const kept = new Set(routes.map(modelKey))
  return [...owners].every(
    ([key, owner]) =>
      kept.has(key) || !ownedByAllowed(next, owner.processorIds),
  )
    ? { ...next, modelSelection: { mode: "all" } }
    : { ...next, modelSelection: { mode: "selected", modelRouteRefs: routes } }
}

const withRolesAllowed = (
  setup: SpaceExecutionSetup,
  next: SpaceExecutionDefaults,
): SpaceExecutionDefaults => {
  const place = (
    role: ExecutionRole,
    current: ExecutionSelectionTuple | undefined,
  ) => {
    if (current === undefined) return undefined
    const known = [...setup.choices, ...(setup.permissionChoices ?? [])].some(
      (choice) => sameExecution(choice, current),
    )
    if (
      spaceExecutionRefusal(next, current) === undefined &&
      (!known ||
        roleKind(setup, role).some((choice) => sameExecution(choice, current)))
    )
      return current
    const candidates = roleChoices(setup, next, role).flatMap((choice) => {
      const execution = setupExecution(choice, current)
      return execution ? [execution] : []
    })
    return (
      candidates.find(
        (candidate) =>
          modelKey(candidate.modelRouteRef) === modelKey(current.modelRouteRef),
      ) ?? (role === "default" ? candidates[0] : undefined)
    )
  }
  const { default: current, permission, voice, ...rest } = next
  const kept: Types.Mutable<SpaceExecutionDefaults> = { ...rest }
  const placed = {
    default: place("default", current),
    permission: place("permission", permission),
    voice: place("voice", voice),
  }
  if (placed.default !== undefined) kept.default = placed.default
  if (placed.permission !== undefined) kept.permission = placed.permission
  if (placed.voice !== undefined) kept.voice = placed.voice
  return kept
}

export const withSelectionsKept = (
  setup: SpaceExecutionSetup,
  previous: SpaceExecutionDefaults,
  next: SpaceExecutionDefaults,
) => withRolesAllowed(setup, withModelsScoped(setup, previous, next))

const spaceExecutionRoleDefaults = (setup: SpaceExecutionSetup) =>
  setup.defaults ?? allProcessorDefaults

export function spaceModelOptions(
  setup: SpaceExecutionSetup,
  defaults: SpaceExecutionDefaults = spaceExecutionRoleDefaults(setup),
) {
  const owners = routeOwners(setup)
  const models = new Map(
    [...owners].flatMap(([key, owner]) =>
      ownedByAllowed(defaults, owner.processorIds)
        ? [
            [
              key,
              {
                route: owner.route,
                label: `${owner.label} · ${owner.route.accessProviderId}`,
              },
            ] as const,
          ]
        : [],
    ),
  )
  if (defaults.modelSelection?.mode === "selected")
    for (const route of defaults.modelSelection.modelRouteRefs)
      if (!owners.has(modelKey(route)))
        models.set(modelKey(route), {
          route,
          label: `${route.routeId} · ${route.accessProviderId} (unavailable)`,
        })

  const selectProcessors = (
    processorIds: ReadonlyArray<string>,
  ): SpaceExecutionDefaults => {
    return {
      ...defaults,
      processorSelection:
        processorIds.length === setup.processors.length
          ? { mode: "all" }
          : { mode: "selected", processorIds },
    }
  }
  const selectModels = (
    keys: ReadonlyArray<string>,
  ): SpaceExecutionDefaults => {
    const modelRouteRefs = keys.flatMap((key) => {
      const model = models.get(key)
      return model ? [model.route] : []
    })
    return {
      ...defaults,
      modelSelection:
        keys.length === models.size
          ? { mode: "all" }
          : { mode: "selected", modelRouteRefs },
    }
  }

  return { models, selectProcessors, selectModels }
}

export function keepSpaceSelections(
  setup: SpaceExecutionSetup,
  next: SpaceExecutionDefaults,
) {
  const defaults = spaceExecutionRoleDefaults(setup)
  const decoded = decodeDefaults(withSelectionsKept(setup, defaults, next))
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

export const spaceExecutionRoleChoices = (
  setup: SpaceExecutionSetup,
  role: ExecutionRole,
) => roleChoices(setup, spaceExecutionRoleDefaults(setup), role)

export const spaceExecutionRoleSelected = (
  setup: SpaceExecutionSetup,
  role: ExecutionRole,
) => {
  const execution = spaceExecutionRoleDefaults(setup)[role]
  if (execution === undefined) return { kind: "none" as const }
  const choice = roleKind(setup, role).find((candidate) =>
    sameExecution(candidate, execution),
  )
  return choice === undefined
    ? { kind: "unavailable" as const, execution }
    : { kind: "choice" as const, choice, execution }
}

export const withSpaceExecutionRole = (
  setup: SpaceExecutionSetup,
  role: ExecutionRole,
  choice: ExecutionChoice | undefined,
): SpaceExecutionDefaults | undefined => {
  const defaults = spaceExecutionRoleDefaults(setup)
  const next: Types.Mutable<SpaceExecutionDefaults> = { ...defaults }
  if (choice === undefined) delete next[role]
  else {
    const execution = setupExecution(choice, defaults[role])
    if (execution === undefined) return undefined
    next[role] = execution
  }
  return keepSpaceSelections(setup, next)
}
