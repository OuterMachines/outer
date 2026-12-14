import type { PlaceGpusSchema } from "@outer/gate/contracts/place-requirements"
import { type PlaceDeclaration, placeKey } from "@outer/gate/contracts/place"
import {
  EXECUTION_DIRECT_NETWORK_DEVICE,
  type ExecutionConfinementClass,
} from "@outer/gate/contracts/execution-host"
import type { OfferedJoinedPlace } from "@outer/gate/contracts/space-places"
import {
  decodePlaceCapabilityReport,
  type PlaceCapabilityReport,
} from "@outer/services/place"
import { Effect, Exit, Option, type Types } from "effect"
import type {
  PlaceRegistryApi,
  RegisteredPlace,
} from "#outer/execution-host/registry"

type OfferedPlaceReport = {
  readonly jobGpus?: typeof PlaceGpusSchema.Type
  readonly offeredDevices?: readonly string[]
  readonly declared: PlaceDeclaration
  readonly pluginId?: string
  readonly computerId: string
  readonly available: boolean
  readonly confinement: ExecutionConfinementClass
  readonly joined?: OfferedJoinedPlace
}

const decodedReports = new WeakMap<
  object,
  Option.Option<PlaceCapabilityReport>
>()

const decodedReport = (capabilities: PlaceCapabilityReport) =>
  Effect.suspend(() => {
    const held = decodedReports.get(capabilities)
    if (held !== undefined) return Effect.succeed(held)
    return Effect.exit(
      Effect.try(() => decodePlaceCapabilityReport(capabilities)),
    ).pipe(
      Effect.map((read) => {
        const decoded = Exit.isSuccess(read)
          ? Option.some(read.value)
          : Option.none()
        decodedReports.set(capabilities, decoded)
        return decoded
      }),
    )
  })

const report = (
  registry: Pick<PlaceRegistryApi, "offeredCapabilities">,
  registration: RegisteredPlace,
) =>
  Effect.exit(registry.offeredCapabilities(registration)).pipe(
    Effect.flatMap((read) =>
      Exit.isSuccess(read)
        ? decodedReport(read.value)
        : Effect.succeed(Option.none<PlaceCapabilityReport>()),
    ),
  )

export function offeredPlaceReports(
  registry: Pick<PlaceRegistryApi, "list" | "offeredCapabilities">,
) {
  return Effect.gen(function* () {
    const offered = new Map<string, OfferedPlaceReport>()
    for (const registration of yield* registry.list) {
      if (registration.executionScope === "control_plane") continue
      const reported = yield* report(registry, registration)
      if (Option.isNone(reported)) continue
      const locus = reported.value.provider.locus
      const available =
        registration.presenceLive &&
        registration.capacityAvailable &&
        registration.unavailableReason === undefined
      for (const profile of reported.value.profiles) {
        const declared = profile.place
        if (declared === undefined) continue
        const key = placeKey(declared.placeId, locus.computer.computerId)
        const prior = offered.get(key)
        const pluginId = registration.pluginId ?? prior?.pluginId
        const report: Types.Mutable<OfferedPlaceReport> = {
          declared,
          computerId: locus.computer.computerId,
          available: available || prior?.available === true,
          confinement:
            prior?.confinement === "unconfined"
              ? "unconfined"
              : profile.confinementClass,
        }
        if (pluginId !== undefined) report.pluginId = pluginId
        const source = registration.jobGpus?.(profile)
        if (report.confinement !== "unconfined") {
          const gpus = source ? yield* source.inventory : undefined
          if (gpus) report.jobGpus = gpus
          else if (
            prior?.jobGpus &&
            prior.confinement === profile.confinementClass
          )
            report.jobGpus = prior.jobGpus
        }
        const devices = profile.placeCapabilities?.devices ?? []
        const supported = [
          ...new Set([
            ...(prior?.offeredDevices ?? []),
            ...devices.filter(
              (device) => device !== EXECUTION_DIRECT_NETWORK_DEVICE,
            ),
          ]),
        ].sort()
        if (supported.length) report.offeredDevices = supported
        if (registration.joined !== undefined)
          report.joined = registration.joined
        offered.set(key, report)
      }
    }
    return [...offered.values()]
  })
}

type PendingPlacePlugin = {
  readonly pluginId: string
  readonly displayName: string
  readonly reason?: string
}

export function pendingPlacePlugins(input: {
  readonly registry: Pick<PlaceRegistryApi, "unoffered">
  readonly offeringPluginIds: ReadonlySet<string>
}) {
  return input.registry.unoffered.pipe(
    Effect.map((unoffered) => {
      const pending = new Map<string, PendingPlacePlugin>()
      for (const { registration, reason } of unoffered) {
        const pluginId = registration.pluginId
        if (pluginId === undefined || input.offeringPluginIds.has(pluginId))
          continue
        const prior = pending.get(pluginId)
        if (prior?.reason !== undefined) continue
        pending.set(pluginId, {
          pluginId,
          displayName: registration.displayName ?? pluginId,
          ...(reason === undefined ? {} : { reason }),
        })
      }
      return [...pending.values()]
    }),
  )
}
