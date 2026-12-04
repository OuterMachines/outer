import {
  placeSizeWithinRange,
  type PlaceSize,
  type PlaceSizeRange,
  type SpaceVmPlace,
} from "@outer/gate/contracts/place-requirements"
import { EXECUTION_DIRECT_NETWORK_DEVICE } from "@outer/gate/contracts/execution-host"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { PlaceCapabilityReportSchema } from "@outer/services/place"
import { Effect, Option, Schema } from "effect"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { VmSetupLaunchContext } from "#outer/vm-setup/repository"

const SPACE_VM_PLACE_READ_TIMEOUT = "5 seconds"

type VmProfile = {
  readonly profileId: string
  readonly confinementClass: string
  readonly place?: { readonly placeId: string } | undefined
  readonly placeSizes?: PlaceSizeRange | undefined
  readonly placeCapabilities?:
    | {
        readonly defaultAttemptCapacity?:
          | { readonly cpuMillis: number; readonly memoryBytes: number }
          | undefined
        readonly devices: ReadonlyArray<string>
      }
    | undefined
}

type SpaceVmPlaceReport = {
  readonly provider: { readonly providerId: string }
  readonly profiles: ReadonlyArray<VmProfile>
}

const intersectSizes = (
  ranges: ReadonlyArray<PlaceSizeRange>,
): PlaceSizeRange | null => {
  const [first, ...rest] = ranges
  if (first === undefined) return null
  const merged = rest.reduce(
    (current, range) => ({
      memoryBytes: {
        minimum: Math.max(
          current.memoryBytes.minimum,
          range.memoryBytes.minimum,
        ),
        maximum: Math.min(
          current.memoryBytes.maximum,
          range.memoryBytes.maximum,
        ),
      },
      cpuCount: {
        minimum: Math.max(current.cpuCount.minimum, range.cpuCount.minimum),
        maximum: Math.min(current.cpuCount.maximum, range.cpuCount.maximum),
      },
    }),
    first,
  )
  return merged.memoryBytes.minimum <= merged.memoryBytes.maximum &&
    merged.cpuCount.minimum <= merged.cpuCount.maximum
    ? merged
    : null
}

const defaultSizeOf = (profile: VmProfile): PlaceSize | null => {
  const capacity = profile.placeCapabilities?.defaultAttemptCapacity
  if (capacity === undefined) return null
  const cpuCount = Math.floor(capacity.cpuMillis / 1_000)
  return cpuCount > 0 ? { memoryBytes: capacity.memoryBytes, cpuCount } : null
}

function projectSpaceVmPlace(
  reports: ReadonlyArray<SpaceVmPlaceReport>,
  placeId: string,
): SpaceVmPlace {
  const profiles = reports
    .flatMap((report) =>
      report.profiles
        .filter(
          (profile) =>
            profile.confinementClass === "vm_confined" &&
            profile.place?.placeId === placeId,
        )
        .map((profile) => ({
          key: `${report.provider.providerId}\u0000${profile.profileId}`,
          profile,
        })),
    )
    .sort((left, right) => compareCanonicalText(left.key, right.key))
    .map(({ profile }) => profile)
  const sizes = intersectSizes(
    profiles.flatMap((profile) =>
      profile.placeSizes === undefined ? [] : [profile.placeSizes],
    ),
  )
  const defaultSize =
    sizes === null
      ? null
      : (profiles
          .map(defaultSizeOf)
          .find(
            (size): size is PlaceSize =>
              size !== null && placeSizeWithinRange({ size, range: sizes }),
          ) ?? null)
  return {
    available: profiles.length > 0,
    directNetwork: profiles.some((profile) =>
      (profile.placeCapabilities?.devices ?? []).includes(
        EXECUTION_DIRECT_NETWORK_DEVICE,
      ),
    ),
    sizes,
    defaultSize,
  }
}

function providerReports(registry: typeof PlaceRegistry.Service) {
  return registry.list.pipe(
    Effect.flatMap((registrations) =>
      Effect.forEach(registrations, (registration) =>
        registration.provider.capabilities.pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(PlaceCapabilityReportSchema, {
              onExcessProperty: "error",
            }),
          ),
          Effect.match({
            onFailure: () => ({ registration, capabilities: null }),
            onSuccess: (capabilities) => ({ registration, capabilities }),
          }),
        ),
      ),
    ),
  )
}

export type PlaceVmFact = {
  readonly vm: SpaceVmPlace
  readonly pluginId?: string
}

export const readLocalPlaceVmFacts = Effect.gen(function* () {
  const registry = yield* Effect.serviceOption(PlaceRegistry)
  const computers = yield* Effect.serviceOption(LocalComputerIdentity)
  if (Option.isNone(registry) || Option.isNone(computers)) return Option.none()
  const here = (yield* computers.value.current()).computerId
  const reports = yield* providerReports(registry.value).pipe(
    Effect.timeoutOption(SPACE_VM_PLACE_READ_TIMEOUT),
  )
  if (Option.isNone(reports)) return Option.none()
  const offered = reports.value.flatMap(({ registration, capabilities }) =>
    capabilities === null ||
    capabilities.provider.locus.computer.computerId !== here
      ? []
      : [{ pluginId: registration.pluginId, capabilities }],
  )
  const capabilities = offered.map((report) => report.capabilities)
  const placeIds = new Set(
    capabilities.flatMap((report) =>
      report.profiles.flatMap((profile) =>
        profile.confinementClass === "vm_confined" &&
        profile.place !== undefined
          ? [profile.place.placeId]
          : [],
      ),
    ),
  )
  const found = new Map<string, PlaceVmFact>()
  for (const placeId of placeIds) {
    const pluginId = offered.find(
      (report) =>
        report.pluginId !== undefined &&
        report.capabilities.profiles.some(
          (profile) => profile.place?.placeId === placeId,
        ),
    )?.pluginId
    found.set(placeId, {
      vm: projectSpaceVmPlace(capabilities, placeId),
      ...(pluginId === undefined ? {} : { pluginId }),
    })
  }
  return Option.some<ReadonlyMap<string, PlaceVmFact>>(found)
})

type SpaceVmSetupLaunch =
  | { readonly kind: "launchable"; readonly context: VmSetupLaunchContext }
  | { readonly kind: "unlaunchable"; readonly reason: string }

const unlaunchable = (reason: string): SpaceVmSetupLaunch => ({
  kind: "unlaunchable",
  reason,
})

export const spaceVmSetupLaunch = (input: {
  readonly placeId: string
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly personId: string
}): Effect.Effect<SpaceVmSetupLaunch> =>
  Effect.gen(function* () {
    const registry = yield* Effect.serviceOption(PlaceRegistry)
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    const computers = yield* Effect.serviceOption(LocalComputerIdentity)
    if (
      Option.isNone(registry) ||
      Option.isNone(hostBroker) ||
      Option.isNone(computers)
    )
      return unlaunchable(
        "This Gateway runs no place registry, host broker or computer identity.",
      )
    const offered = new Map(
      (yield* providerReports(registry.value)).flatMap(({ capabilities }) =>
        capabilities === null
          ? []
          : capabilities.profiles
              .filter(
                (profile) =>
                  profile.confinementClass === "vm_confined" &&
                  profile.place?.placeId === input.placeId,
              )
              .map((profile) => {
                const offer = {
                  providerId: capabilities.provider.providerId,
                  profileId: profile.profileId,
                }
                return [canonicalJson(offer), offer] as const
              }),
      ),
    )
    const [only, ...others] = offered.values()
    if (only === undefined)
      return unlaunchable(
        `No provider on this computer offers ${input.placeId} as a VM right now.`,
      )
    if (others.length > 0)
      return unlaunchable(
        `Several providers on this computer offer ${input.placeId}: ${[...offered.keys()].join(", ")}.`,
      )
    const { candidate } = yield* registry.value.resolve({
      exactBinding: {
        ...only,
        selectedComputerId: (yield* computers.value.current()).computerId,
      },
    })
    const { capabilities, profile } = candidate
    const binding = {
      provider: capabilities.provider,
      profileId: profile.profileId,
      profileFingerprint: profile.profileFingerprint,
      validatorFingerprint: capabilities.validatorFingerprint,
      requirement: profile.validatorRequirement,
    }
    if (!(yield* hostBroker.value.supportsVmSetup(binding)))
      return unlaunchable(
        `This computer has no single VM driver that sets up ${input.placeId}.`,
      )
    const context: VmSetupLaunchContext = {
      binding,
      guestTarget: profile.runtimePackGuestSupply?.guestTarget ?? null,
      placeId: input.placeId,
      ownerPrincipal: input.ownerPrincipal,
      personId: input.personId,
      directNetwork: profile.claims.network.direct === "ambient",
    }
    return { kind: "launchable", context } satisfies SpaceVmSetupLaunch
  }).pipe(
    Effect.timeoutOption(SPACE_VM_PLACE_READ_TIMEOUT),
    Effect.map(
      Option.getOrElse(() =>
        unlaunchable(
          `Reading this computer's VM providers took longer than ${SPACE_VM_PLACE_READ_TIMEOUT}.`,
        ),
      ),
    ),
    Effect.catch((error) =>
      Effect.succeed(
        unlaunchable(
          error instanceof Error
            ? error.message
            : "This computer's VM providers could not be read.",
        ),
      ),
    ),
  )
