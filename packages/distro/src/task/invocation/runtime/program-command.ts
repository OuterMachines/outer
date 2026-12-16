import { jobPlaceRequirements } from "#outer/execution-host/job-gpu"
import { durableIdentityDigest } from "#outer/crypto/hash"
import type { ExecutionSurfaceSelectionServiceApi } from "#outer/task/invocation/scheduler-contracts"
import { RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION } from "@outer/gate/contracts/runtime-packs"
import type { ProgramCommand } from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect } from "effect"

type CommandSelection = {
  readonly plan: NonNullable<ExecutionSurfaceSelectionServiceApi["prepareTask"]>
  readonly compute: ProgramCommand
  readonly taskRef: { rootId: string; taskId: string }
  readonly spaceId: string
  readonly placeId: string
  readonly computerId: string
}
export function selectProgramCommand(input: CommandSelection) {
  return Effect.gen(function* () {
    if (input.compute.require?.accelerator) return undefined
    const planned = yield* programCommandPlan(input.compute)
    if (!planned) return undefined
    const { planFingerprint, requirements } = planned
    const selected = yield* input.plan({
      placement: {
        spaceId: input.spaceId,
        packet: false,
        checkPlace: true,
        place: {
          placeId: input.placeId,
          source: "chosen",
          host: { computerId: input.computerId },
        },
      },
      taskRef: input.taskRef,
      runtimePackRequirementPlan: planned,
      requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    if (
      !selected ||
      selected.offer.profile.place.placeId !== input.placeId ||
      selected.offer.targetComputer.computerId !== input.computerId
    )
      return undefined
    return { offer: selected.offer, planFingerprint, requirements }
  })
}

export function planProgramCommand(input: CommandSelection) {
  return Effect.gen(function* () {
    const selected = yield* selectProgramCommand(input)
    if (!selected || selected.requirements.length > 0) return undefined
    return {
      offerId: selected.offer.offerId,
      computerId: input.computerId,
      planFingerprint: selected.planFingerprint,
    }
  })
}

export function programCommandPlan(
  compute:
    | ProgramCommand
    | {
        readonly tool: string
        readonly catalogFingerprint: string
        readonly require: ProgramCommand["require"]
      },
) {
  return Effect.gen(function* () {
    const {
      runtimePacks: requirements = [],
      accelerator,
      devices,
    } = compute.require ?? {}
    if (accelerator && !devices?.includes(accelerator.device)) return undefined
    const placeRequirements = jobPlaceRequirements(compute.require ?? {})
    const sourceFingerprint =
      "sha256:" +
      (yield* durableIdentityDigest(
        "tool" in compute
          ? "outer.program-tool.v1"
          : "outer.program-command.v1",
        [canonicalJson(compute)],
      ))
    const body = { sourceFingerprint, requirements, placeRequirements }
    const planFingerprint =
      "sha256:" +
      (yield* durableIdentityDigest("outer.runtime-pack-requirement-plan.v1", [
        canonicalJson(body),
      ]))
    return {
      schemaVersion: RUNTIME_PACK_REQUIREMENT_PLAN_SCHEMA_VERSION,
      ...body,
      planFingerprint,
    } as const
  })
}
