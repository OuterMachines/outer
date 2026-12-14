import {
  callableAdmissionExposure,
  PROGRAM_RUN_ADDRESS,
} from "@outer/gate/contracts/callable-admission"
import { managedCap } from "@outer/gate/contracts/managed-policy"
import { spacePlacePermission } from "@outer/gate/contracts/space-rules"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  WorkflowModules,
  WORKFLOW_MODULE_PREFIX,
} from "@outer/services/execution-surface/runtime"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Schema, type Context } from "effect"
import { commandPermission } from "#outer/execution-host/command-permissions"
import { packsOffered } from "#outer/execution-host/runtime-pack-offer"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import type {
  TaskPlacesApi,
  PlaceCopyServices,
} from "#outer/execution-host/task-places"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  installedRequirements,
  portableWorkflow,
} from "#outer/spaces/workflow-requirements"
import type { ExecutionSurfaceSelectionServiceApi } from "#outer/task/invocation/scheduler-contracts"
import { selectProgramCommand } from "#outer/task/invocation/runtime/program-command"

const unavailable = () =>
  new Error(
    "This workflow needs a confined Place authorized for commands. Check the Space permissions.",
  )
const missingTool = (name: string) =>
  new Error(
    "This Place could not confirm the required command " +
      name +
      ". Check the workflow’s tool requirements.",
  )
const missingPack = () =>
  new Error(
    "No authorized Place confirmed this workflow’s Runtime Pack versions and entrypoints.",
  )
const changed = () =>
  new Error(
    "The saved workflow requirements changed. Review this Space’s template before running it.",
  )

export function checkWorkflowRuntime(input: {
  readonly task: TaskView
  readonly places: TaskPlacesApi | undefined
  readonly plan: ExecutionSurfaceSelectionServiceApi["prepareTask"]
  readonly commandPlanning: boolean
  readonly place: string
  readonly services: Context.Context<PlaceCopyServices>
}) {
  return Effect.gen(function* () {
    const { task, places, plan } = input
    const program = task.executor
    if (
      program?.kind !== "program" ||
      !program.saved ||
      program.plugin !== undefined ||
      !program.source.startsWith(WORKFLOW_MODULE_PREFIX)
    )
      return yield* Effect.void
    const { taskId } = task
    const { spaceId } = task.spaceRef
    const store = yield* SpaceRulesStore
    const rules = yield* store.current(spaceId)
    const selectedCommands = Effect.gen(function* () {
      if (!places || !input.commandPlanning) return yield* Effect.void
      const run = rules.rules.policies.callableAdmission?.entries.find(
        (item) => item.address === PROGRAM_RUN_ADDRESS,
      )
      if (
        run &&
        callableAdmissionExposure({ entry: run, codeMode: true }) === "off"
      )
        return yield* Effect.void
      const [selected] = yield* places.describe(taskId, { only: input.place })
      if (
        !selected ||
        selected.refusal ||
        selected.state === "unreachable" ||
        selected.app !== undefined
      )
        return yield* Effect.void
      const { bareId: placeId, computerId } = selected
      const authority = yield* TaskPlaceAuthority
      const admitted = Effect.gen(function* () {
        const current = yield* authority.checkTask(
          taskId,
          { placeId, source: "chosen", host: { computerId } },
          "current-rules",
        )
        return (
          !!current &&
          !current.refusal &&
          !current.waitsForSetup &&
          current.declaration?.host.computerId === computerId &&
          current.declaration.placeId === placeId &&
          current.declaration.confinement !== "unconfined" &&
          current.declaration.available &&
          current.attachment?.computer.computerId === computerId
        )
      })
      if (!(yield* admitted)) return yield* Effect.void
      yield* places.warm({
        taskId,
        placeId: input.place,
        services: input.services,
      })
      const [held] = yield* places.describe(taskId, { only: input.place })
      if (
        held?.state !== "running" ||
        held.bareId !== placeId ||
        held.computerId !== computerId ||
        held.refusal ||
        held.app !== undefined ||
        (yield* store.current(spaceId)).revision.versionId !==
          rules.revision.versionId ||
        !(yield* admitted)
      )
        return yield* Effect.void
      yield* places.prepareProgramCommands({ taskId, placeId, computerId })
      return yield* Effect.void
    }).pipe(Effect.ignore)
    const saved = program.saved
    const definition = (yield* installedRequirements(rules)).find(
      (item) => item.definition.saved === saved,
    )
    if (!definition) {
      if (task.rules) {
        const original = yield* store.at({ spaceId, pin: task.rules })
        if (
          (yield* installedRequirements(original)).some(
            (item) => item.definition.saved === saved,
          )
        )
          return yield* Effect.fail(changed())
      }
      return yield* selectedCommands
    }
    const { commands = [], runtimePacks = [] } = definition.definition
    const names = [
      ...new Set([...commands, ...runtimePacks.map((pack) => pack.entrypoint)]),
    ]
    const first = names[0]
    if (!first) return yield* selectedCommands
    const modules = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(WorkflowModules),
      { onExcessProperty: "error" },
    )(program.source.slice(WORKFLOW_MODULE_PREFIX.length))
    if (
      portableWorkflow(definition.definition, modules)?.version !==
      definition.version
    )
      return yield* Effect.fail(changed())
    const run = rules.rules.policies.callableAdmission?.entries.find(
      (item) => item.address === PROGRAM_RUN_ADDRESS,
    )
    if (
      !places ||
      !plan ||
      !input.commandPlanning ||
      (run &&
        callableAdmissionExposure({ entry: run, codeMode: true }) === "off")
    )
      return yield* Effect.fail(unavailable())
    const authority = yield* TaskPlaceAuthority
    const placeInfo = () =>
      places
        .describe(taskId, { only: input.place })
        .pipe(Effect.map(([result]) => result))
    const selected = yield* placeInfo()
    if (
      !selected ||
      selected.refusal ||
      selected.app !== undefined ||
      selected.state === "unreachable"
    )
      return yield* Effect.fail(unavailable())
    const { bareId: placeId, computerId } = selected
    const check = Effect.gen(function* () {
      const place = yield* authority.checkTask(
        taskId,
        { placeId, source: "chosen", host: { computerId } },
        "current-rules",
      )
      if (
        !place ||
        place.refusal ||
        place.waitsForSetup ||
        place.declaration?.host.computerId !== computerId ||
        place.declaration.placeId !== placeId ||
        place.declaration.confinement === "unconfined" ||
        !place.declaration.available ||
        place.attachment?.computer.computerId !== computerId
      )
        return yield* Effect.fail(unavailable())
      const current = yield* store.current(spaceId)
      if (current.revision.versionId !== rules.revision.versionId)
        return yield* Effect.fail(changed())
      const settings = spacePlacePermission({
        rules: current.file,
        placeId,
        computer: computerId,
        declared: place.declaration,
        cap: managedCap(place.managedPolicy, place.declaration),
      })
      if (
        (yield* commandPermission({ commands: names, settings })).decision ===
        "forbidden"
      )
        return yield* Effect.fail(unavailable())
      return yield* Effect.void
    })
    yield* check
    const packs = [...runtimePacks].sort(
      (a, b) =>
        compareCanonicalText(a.packId, b.packId) ||
        compareCanonicalText(a.entrypoint, b.entrypoint),
    )
    const [head, ...tail] = packs
    const requirements = head ? { runtimePacks: [head, ...tail] as const } : {}
    const observed = yield* selectProgramCommand({
      plan,
      taskRef: { taskId, rootId: task.rootRef.taskId },
      spaceId,
      placeId,
      computerId,
      compute: { command: [first], require: requirements },
    })
    if (
      !observed ||
      observed.offer.profile.confinementClass === "unconfined" ||
      !packsOffered(observed.offer, requirements.runtimePacks ?? [])
    )
      return yield* Effect.fail(packs.length ? missingPack() : unavailable())
    const plain = commands.filter(
      (name) => !packs.some((pack) => pack.entrypoint === name),
    )
    if (plain.length) {
      yield* places.warm({
        taskId,
        placeId: input.place,
        services: input.services,
      })
      const current = yield* placeInfo()
      if (
        current?.state !== "running" ||
        current.computerId !== computerId ||
        current.bareId !== placeId ||
        current.refusal ||
        current.app !== undefined
      )
        return yield* Effect.fail(
          new Error("The Place for this workflow is no longer active."),
        )
      yield* check
      if (
        !(yield* places.prepareProgramCommands({ taskId, placeId, computerId }))
      )
        return yield* Effect.fail(unavailable())
      for (const name of plain) {
        if (
          (yield* places.lookupExecutable({
            taskId,
            placeId,
            computerId,
            name,
          })) !== "present"
        )
          return yield* Effect.fail(missingTool(name))
      }
    }
    return yield* check
  })
}
