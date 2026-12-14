import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import type { TaskPlaceCheck } from "#outer/execution-host/task-place"
import { hostJobGpu, hostJobGpus } from "@outer/services/host-process"
import type { ExecutionSurfaceOffer } from "@outer/gate/contracts/execution-surface-placement"
import { declaredJobExecution } from "#outer/execution-host/declared-job-profile"
import type { PlaceProfile } from "@outer/services/place"
import {
  PlaceRegistry,
  type JobGpuDiscovery,
} from "#outer/execution-host/registry"
import { ComputerAway } from "#outer/lead/computer-away"
import { Effect, Option } from "effect"

type Requirements = DeclaredJobRequest["job"]["require"]

export function jobPlaceRequirements(requirements: Requirements) {
  const { runtimePacks: _packs, accelerator, devices, ...rest } = requirements
  if (!devices) return rest
  const other = devices.filter((device) => device !== accelerator?.device)
  if (accelerator && other.length === 0) return rest
  return { ...rest, devices: other }
}

export function jobGpuHostCheck(here: string) {
  return Effect.map(
    Effect.serviceOption(ComputerAway),
    (fleet) => (computerId: string, personId: string) =>
      computerId === here
        ? Effect.succeed(true)
        : Option.isSome(fleet)
          ? Effect.map(
              fleet.value.judged(computerId, personId),
              (seen) => seen.ready,
            )
          : Effect.succeed(false),
  )
}

export function jobPlaceTarget(entry: TaskPlaceCheck) {
  if (
    entry.refusal ||
    entry.waitsForSetup ||
    !entry.attachment ||
    !entry.declaration ||
    entry.declaration.confinement === "unconfined"
  )
    return undefined
  return {
    placeId: entry.choice.placeId,
    computerId: entry.attachment.computer.computerId,
  }
}

export function allowedJobGpu(check: TaskPlaceCheck) {
  const { declaration, author, attachment } = check
  if (
    !attachment?.jobGpu ||
    !declaration?.available ||
    check.refusal ||
    check.waitsForSetup ||
    declaration.confinement === "unconfined" ||
    declaration.placeId !== attachment.placeId ||
    declaration.host.computerId !== attachment.computer.computerId ||
    author?.kind !== "context_identity" ||
    declaration.owner?.contextIdentityId !== author.contextIdentityId
  )
    return undefined
  return declaration.jobGpus?.find((gpu) => gpu.device === attachment.jobGpu)
}

export function hostJobGpuDiscovery(
  profile: PlaceProfile,
): JobGpuDiscovery | undefined {
  if (declaredJobExecution(profile, 0) !== "host") return undefined
  return {
    inventory: hostJobGpus,
    available: (device, minimumMemoryBytes) =>
      hostJobGpu(device, minimumMemoryBytes).pipe(
        Effect.map((minor) => minor !== undefined),
      ),
  }
}

export function jobGpuAvailable(
  check: TaskPlaceCheck,
  requirement: Requirements["accelerator"],
  offer: ExecutionSurfaceOffer,
) {
  return Effect.gen(function* () {
    const gpu = allowedJobGpu(check)
    if (!gpu || (requirement && requirement.device !== gpu.device)) return false
    const { profile, targetComputer } = offer
    const { registration, candidate } = yield* (yield* PlaceRegistry).resolve({
      exactBinding: {
        providerId: profile.providerId,
        profileId: profile.profileId,
        selectedComputerId: targetComputer.computerId,
      },
    })
    if (
      candidate.profile.profileFingerprint !== profile.profileFingerprint ||
      candidate.capabilities.provider.providerFingerprint !==
        profile.providerFingerprint ||
      candidate.profile.place?.placeId !== check.choice.placeId ||
      targetComputer.computerId !== check.attachment?.computer.computerId ||
      candidate.profile.confinementClass !== check.declaration?.confinement
    )
      return false
    const source = registration.jobGpus?.(candidate.profile)
    return source
      ? yield* source.available(gpu.device, requirement?.minimumMemoryBytes)
      : false
  }).pipe(Effect.orElseSucceed(() => false))
}

export function currentJobRenderNode(
  check: TaskPlaceCheck,
  requirement: Requirements["accelerator"],
) {
  const gpu = allowedJobGpu(check)
  if (
    check.declaration?.confinement !== "kernel_confined" ||
    !gpu ||
    (requirement && requirement.device !== gpu.device)
  )
    return Effect.succeed(undefined)
  return hostJobGpu(gpu.device, requirement?.minimumMemoryBytes)
}
