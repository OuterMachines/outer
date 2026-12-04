import type { ProductPluginDownload } from "@outer/gate/contracts/product-plugin-lifecycle"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import type { RuntimePackAcquisitionProgress } from "@outer/gate/contracts/runtime-packs"
import { Clock, Effect, Option } from "effect"
import type { ProductDistributionPlugin } from "#outer/distribution/product-distribution"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"

export type RuntimePackLanding = NonNullable<
  ProductPluginDownload["runtimePack"]
>

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

const runtimePackInterruptionSentence = (
  acquisition: Pick<
    RuntimePackAcquisitionProgress,
    "receivedBytes" | "expectedBytes" | "interruption"
  >,
) =>
  Effect.gen(function* () {
    const interruption = acquisition.interruption
    if (interruption === undefined) return undefined
    const at =
      acquisition.expectedBytes === null
        ? megabytes(acquisition.receivedBytes)
        : `${megabytes(acquisition.receivedBytes)} of ${megabytes(acquisition.expectedBytes)}`
    const quietMinutes = Math.floor(
      ((yield* Clock.currentTimeMillis) - Date.parse(interruption.since)) /
        60_000,
    )
    return quietMinutes < 1
      ? `The connection dropped at ${at}. Outer keeps trying and goes on from there when it is back.`
      : `Nothing has arrived for ${quietMinutes} minute${quietMinutes === 1 ? "" : "s"}, at ${at}. Outer keeps trying and goes on from there when the connection is back.`
  })

export function productPluginProvidesPlaces(
  plugin: Pick<ProductDistributionPlugin, "contributions">,
) {
  return (plugin.contributions.contributes.providers ?? []).some((provider) =>
    (provider.capabilities ?? []).some(
      (capability) => capability.type === "place",
    ),
  )
}

export const runtimePackLandingServices = Effect.gen(function* () {
  const authority = yield* Effect.serviceOption(RuntimePackOperationAuthority)
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  return Option.isSome(authority) && Option.isSome(localComputer)
    ? Option.some({
        authority: authority.value,
        localComputer: localComputer.value,
      })
    : Option.none()
})

type RuntimePackLandingServices = Option.Option.Value<
  Effect.Success<typeof runtimePackLandingServices>
>

type RuntimePackLandingPlugin = {
  readonly pluginJson: {
    readonly id: string
    readonly displayName: string
    readonly runtimePacks?: ReadonlyArray<RuntimePackRequirement> | undefined
  }
}

export const landPluginRuntimePacks = (input: {
  readonly services: Option.Option<RuntimePackLandingServices>
  readonly plugin: RuntimePackLandingPlugin
  readonly progress: (
    landing: RuntimePackLanding,
    interrupted: string | undefined,
  ) => Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const pluginId = input.plugin.pluginJson.id
    const requirements = input.plugin.pluginJson.runtimePacks ?? []
    if (requirements.length === 0 || Option.isNone(input.services)) return null
    const { authority, localComputer } = input.services.value
    const acquire = authority.acquire
    if (acquire === undefined) return null
    const selectedComputerId = (yield* localComputer.current()).computerId
    const environment = yield* runtimePackHostEnvironment
    for (const requirement of requirements) {
      const inspect = authority.project({
        capability: { kind: "plugin", pluginId },
        capabilityLabel: input.plugin.pluginJson.displayName,
        selectedComputerId,
        requirement,
        environment,
        action: "inspect",
      })
      const before = yield* inspect
      if (before.state === "available") continue
      const tickets = yield* acquire({
        selectedComputerId,
        requirement,
        environment,
        trigger: "user-selection",
      }).pipe(Effect.option)
      const ticket = Option.getOrUndefined(tickets)?.find(
        (candidate) => candidate.packId === requirement.packId,
      )
      if (ticket === undefined) {
        const after = yield* inspect
        if (after.state === "available") continue
        return (
          after.diagnostic?.message ??
          `${requirement.packId} could not be downloaded.`
        )
      }
      const reportProgress = Effect.gen(function* () {
        const status = yield* inspect.pipe(Effect.option)
        const acquisition = Option.getOrUndefined(status)?.acquisition
        if (acquisition !== null && acquisition !== undefined)
          yield* input.progress(
            {
              packId: requirement.packId,
              phase: acquisition.phase,
              receivedBytes: acquisition.receivedBytes,
              expectedBytes: acquisition.expectedBytes,
            },
            yield* runtimePackInterruptionSentence(acquisition),
          )
        yield* Effect.sleep("500 millis")
      })
      const outcome = yield* Effect.raceFirst(
        ticket.outcome,
        Effect.forever(reportProgress),
      )
      if (outcome.state === "failed")
        return (
          outcome.failure?.message ??
          `${requirement.packId} could not be downloaded.`
        )
    }
    return null
  })

export const pluginRuntimePackStatus = (input: {
  readonly services: Option.Option<RuntimePackLandingServices>
  readonly plugin: RuntimePackLandingPlugin
}) =>
  Effect.gen(function* () {
    const requirements = input.plugin.pluginJson.runtimePacks ?? []
    if (Option.isNone(input.services))
      return {
        available: requirements.length === 0,
        receivedBytes: 0,
        expectedBytes: null,
        message: undefined,
        interrupted: undefined,
      }
    const { authority, localComputer } = input.services.value
    const selectedComputerId = (yield* localComputer.current()).computerId
    const environment = yield* runtimePackHostEnvironment
    let available = true
    let acquiring = false
    let receivedBytes = 0
    let expectedBytes: number | null = 0
    let message: string | undefined
    let interrupted: string | undefined
    for (const requirement of requirements) {
      const status = yield* authority.project({
        capability: { kind: "plugin", pluginId: input.plugin.pluginJson.id },
        capabilityLabel: input.plugin.pluginJson.displayName,
        selectedComputerId,
        requirement,
        environment,
        action: "inspect",
      })
      if (status.state !== "available") {
        available = false
        message = status.diagnostic?.message ?? message
      }
      const acquisition = status.acquisition
      if (acquisition !== null && acquisition !== undefined) {
        if (status.state !== "available" && acquisition.phase !== "failed")
          acquiring = true
        interrupted =
          (yield* runtimePackInterruptionSentence(acquisition)) ?? interrupted
        receivedBytes += acquisition.receivedBytes
        expectedBytes =
          expectedBytes === null || acquisition.expectedBytes === null
            ? null
            : expectedBytes + acquisition.expectedBytes
      }
    }
    return {
      available,
      acquiring,
      receivedBytes,
      expectedBytes,
      message,
      interrupted,
    }
  })

export const runtimePacksLanded = (input: {
  readonly pluginId: string
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
}) =>
  Effect.gen(function* () {
    const services = yield* runtimePackLandingServices
    if (Option.isNone(services)) return true
    const { authority, localComputer } = services.value
    const selectedComputerId = (yield* localComputer.current()).computerId
    const environment = yield* runtimePackHostEnvironment
    for (const requirement of input.requirements) {
      const status = yield* authority.project({
        capability: { kind: "plugin", pluginId: input.pluginId },
        capabilityLabel: input.pluginId,
        selectedComputerId,
        requirement,
        environment,
        action: "inspect",
      })
      if (status.state !== "available") return false
    }
    return true
  }).pipe(Effect.orElseSucceed(() => false))

export const removeLandedRuntimePacks = (input: {
  readonly pluginId: string
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
}) =>
  Effect.gen(function* () {
    const services = yield* runtimePackLandingServices
    if (Option.isNone(services)) return
    const { authority, localComputer } = services.value
    if (authority.removeLanded === undefined) return
    yield* authority.removeLanded({
      selectedComputerId: (yield* localComputer.current()).computerId,
      consumerId: `plugin:${input.pluginId}`,
      packIds: input.requirements.map(({ packId }) => packId),
    })
  })
