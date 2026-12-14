import {
  parsePlaceName,
  printPlaceName,
  placeKey,
} from "@outer/gate/contracts/place"
import {
  ProgramJobCommandSchema,
  type ProgramJobCommand,
  type ProgramJobInput,
} from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema, type Types } from "effect"
import type { ProgramJobCall } from "#outer/execution-host/declared-job-peer"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { notHostedSentence } from "#outer/execution-host/place-hosted-tools"
import { currentJobSeat } from "#outer/execution-host/declared-job-plan"
import { joinedPlaceLeftSentence } from "#outer/joined-places/place"

type Run = Extract<ProgramJobInput, { kind: "run" | "select_workspace" }>
type Needs = NonNullable<ProgramJobCommand["require"]>

const incompatible = () =>
  jobFailure(
    "invalid_request",
    "The command and its Place must specify compatible requirements and a bounded command.",
  )
const unavailable = () =>
  jobFailure(
    "unavailable",
    "The requested Place is unavailable for this command. Choose an attached Place that meets its requirements.",
  )

function combineRequirements(left: Needs = {}, right: Needs = {}) {
  const { brokers, tools, devices, accelerator, runtimePacks, ...a } = left
  const {
    brokers: otherBrokers,
    tools: otherTools,
    devices: otherDevices,
    accelerator: otherAccelerator,
    runtimePacks: otherPacks,
    ...b
  } = right
  if (canonicalJson({ ...a, ...b }) !== canonicalJson({ ...b, ...a }))
    return undefined
  if (
    accelerator &&
    otherAccelerator &&
    accelerator.device !== otherAccelerator.device
  )
    return undefined
  const packs = new Map<string, NonNullable<Needs["runtimePacks"]>[number]>()
  for (const pack of [...(runtimePacks ?? []), ...(otherPacks ?? [])]) {
    const id = pack.packId + "\0" + pack.entrypoint
    const previous = packs.get(id)
    if (previous && canonicalJson(previous) !== canonicalJson(pack))
      return undefined
    packs.set(id, pack)
  }
  const gpu = accelerator ?? otherAccelerator
  const minimumMemoryBytes = Math.max(
    accelerator?.minimumMemoryBytes ?? 0,
    otherAccelerator?.minimumMemoryBytes ?? 0,
  )
  const merged = (a?: readonly string[], b?: readonly string[]) =>
    [...new Set([...(a ?? []), ...(b ?? [])])].sort()
  const require: Types.Mutable<Needs> = { ...a, ...b }
  if (tools || otherTools) require.tools = merged(tools, otherTools)
  if (brokers || otherBrokers) require.brokers = merged(brokers, otherBrokers)
  if (devices || otherDevices) require.devices = merged(devices, otherDevices)
  if (gpu)
    require.accelerator = minimumMemoryBytes
      ? { ...gpu, minimumMemoryBytes }
      : gpu
  const [first, ...rest] = [...packs.keys()]
    .sort()
    .map((key) => packs.get(key)!)
  if (first) require.runtimePacks = [first, ...rest]
  return require
}

function normalize(input: Run) {
  const { selector } = input
  const needs =
    typeof selector === "object" && !("placeId" in selector) ? selector : {}
  const require = combineRequirements(needs.require, input.require)
  if (!require) return Effect.fail(incompatible())
  const cpuMillis = Math.max(
    needs.resources?.cpuMillis ?? 0,
    input.resources?.cpuMillis ?? 0,
  )
  const memoryBytes = Math.max(
    needs.resources?.memoryBytes ?? 0,
    input.resources?.memoryBytes ?? 0,
  )
  const command: Types.Mutable<ProgramJobCommand> = {
    command:
      typeof input.command === "string"
        ? ["sh", "-c", input.command]
        : input.command,
  }
  if (Object.keys(require).length) command.require = require
  if (input.prefer || needs.prefer)
    command.prefer = { ...needs.prefer, ...input.prefer }
  if (cpuMillis || memoryBytes) {
    const resources: Types.Mutable<
      NonNullable<ProgramJobCommand["resources"]>
    > = {}
    if (cpuMillis) resources.cpuMillis = cpuMillis
    if (memoryBytes) resources.memoryBytes = memoryBytes
    command.resources = resources
  }
  if (input.kind === "run") {
    if (input.inputs) command.inputs = input.inputs
    if (input.outputs) command.outputs = input.outputs
  }
  return Schema.decodeUnknownEffect(ProgramJobCommandSchema, {
    onExcessProperty: "error",
  })(command).pipe(Effect.mapError(incompatible))
}

function machineChoices(call: ProgramJobCall, selector: Run["selector"]) {
  return Effect.gen(function* () {
    const named = typeof selector === "string" ? selector : undefined
    const exact =
      typeof selector === "object" && "placeId" in selector
        ? selector
        : undefined
    const pinned = named !== undefined || exact !== undefined
    const candidates = yield* call.dispatch
      .places(
        call.taskId,
        named
          ? { commands: true, only: named }
          : { commands: true, machinesOnly: true },
      )
      .pipe(Effect.mapError(unavailable))
    if (named && !candidates.length) {
      const reason = yield* joinedPlaceLeftSentence({
        spaceId: call.spaceId,
        placeId: named,
      })
      if (reason) return yield* Effect.fail(jobFailure("unavailable", reason))
    }
    const selected = exact
      ? candidates.filter(
          (p) =>
            p.bareId === exact.placeId && p.computerId === exact.computerId,
        )
      : candidates
    const usable = (p: (typeof candidates)[number]) =>
      !p.app &&
      p.refusal === null &&
      p.notHosting === undefined &&
      p.state !== "unreachable"
    const only = pinned && selected.length === 1 ? selected[0] : undefined
    if (only && (only.app || only.notHosting)) {
      const machines = named
        ? yield* call.dispatch
            .places(call.taskId, { commands: true, machinesOnly: true })
            .pipe(Effect.orElseSucceed(() => []))
        : candidates
      return yield* Effect.fail(
        jobFailure(
          "invalid_request",
          notHostedSentence({
            tool: "run()",
            group: false,
            place: only.placeId,
            app: only.app,
            reason: only.notHosting,
            hosts: machines
              .filter(usable)
              .slice(0, 6)
              .map((p) => p.placeId),
          }),
        ),
      )
    }
    const choices = selected.filter(usable)
    if (!choices.length || (pinned && choices.length !== 1))
      return yield* Effect.fail(unavailable())
    return choices
  })
}

export function needsGpu(input: ProgramJobInput) {
  if (input.kind !== "run" && input.kind !== "select_workspace") return false
  const selector = input.selector
  return (
    typeof selector === "object" && "gpu" in selector && selector.gpu === true
  )
}

export function sandboxCommand(
  call: ProgramJobCall,
  input: Extract<Run, { kind: "run" }>,
) {
  return Effect.gen(function* () {
    const command = yield* normalize(input)
    const { selector } = input
    if (
      typeof selector === "string" &&
      parsePlaceName(selector).vm !== undefined
    )
      return yield* Effect.fail(
        jobFailure(
          "invalid_request",
          "A fresh sandbox cannot reuse an existing VM. Name the Place without a VM or run a workspace command.",
        ),
      )
    if (typeof selector !== "string" && !(selector && "placeId" in selector))
      return command
    const [target] = yield* machineChoices(call, selector)
    if (!target) return yield* Effect.fail(unavailable())
    return {
      ...command,
      placement: {
        kind: "pinned" as const,
        place: { computerId: target.computerId, placeId: target.bareId },
      },
    }
  })
}

export function selectWorkspace(
  call: ProgramJobCall,
  input: Extract<Run, { kind: "select_workspace" }>,
) {
  return Effect.gen(function* () {
    yield* currentJobSeat(call)
    const command = yield* normalize(input)
    if (
      needsGpu(input) ||
      command.require?.accelerator ||
      command.require?.runtimePacks
    )
      return yield* Effect.fail(
        jobFailure(
          "invalid_request",
          "GPU and Runtime Pack requirements need a private job. Set sandbox: true or declare input or output files.",
        ),
      )
    const choices = yield* machineChoices(call, input.selector)
    const vm =
      typeof input.selector === "string"
        ? parsePlaceName(input.selector).vm
        : undefined
    const priority = (p: (typeof choices)[number]) =>
      p.inUse ? 0 : p.default ? 1 : p.state === "running" ? 2 : 3
    choices.sort((a, b) => priority(a) - priority(b))
    for (const target of choices) {
      if (input.selector === undefined && !target.inUse) continue
      const place = { placeId: target.bareId, computerId: target.computerId }
      if (!(yield* call.dispatch.workspace({ ...place, command }))) continue
      yield* currentJobSeat(call)
      return {
        ok: true as const,
        place: printPlaceName({
          place: placeKey(place.placeId, place.computerId),
          vm,
        }),
      }
    }
    return yield* Effect.fail(unavailable())
  })
}
