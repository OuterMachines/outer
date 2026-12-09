import type { RuntimePackSupplySelectionReason } from "@outer/gate"
import type {
  RuntimePackProvisionTarget,
  RuntimePackRequirement,
} from "@outer/services/runtime-executable"
import { Clock, Context, Effect, Layer, Option } from "effect"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { RuntimePackAcquisitionTrigger } from "#outer/runtime-packs/acquisition"
import {
  RuntimePackOperationAuthority,
  type RuntimePackOperationAuthorityError,
} from "#outer/runtime-packs/operation-authority"
import {
  RuntimePackRepository,
  type RuntimePackSupplySelectionRecord,
} from "#outer/runtime-packs/repository"
import { survivingARound } from "#outer/effect/surviving-round"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const RUNTIME_PACK_UPDATE_CHECK_INTERVAL = "24 hours"

type RuntimePackSupplyPluginActivityApi = {
  readonly active: (pluginId: string) => Effect.Effect<boolean>
}

export class RuntimePackSupplyPluginActivity extends Context.Service<
  RuntimePackSupplyPluginActivity,
  RuntimePackSupplyPluginActivityApi
>()("@outer/distro/RuntimePackSupplyPluginActivity") {}

type RuntimePackEagerAcquisitionPlugin = {
  readonly pluginId: string
  readonly displayName: string
  readonly runtimePacks: ReadonlyArray<RuntimePackRequirement>
}

type RuntimePackEagerAcquisitionStart = {
  readonly packId: string
  readonly target: RuntimePackProvisionTarget
  readonly trigger: RuntimePackAcquisitionTrigger
  readonly started: boolean
}

type RuntimePackEagerAcquisitionServiceApi = {
  readonly pluginActivated: (input: {
    readonly plugin: RuntimePackEagerAcquisitionPlugin
    readonly reason: Extract<
      RuntimePackSupplySelectionReason,
      "plugin-enabled" | "plugin-active"
    >
  }) => Effect.Effect<void>
  readonly pluginDeactivated: (input: {
    readonly pluginId: string
  }) => Effect.Effect<ReadonlyArray<RuntimePackSupplySelectionRecord>>
  readonly updateCheck: (input: {
    readonly cause: "computer-boot" | "daily"
  }) => Effect.Effect<ReadonlyArray<RuntimePackEagerAcquisitionStart>>
  readonly dailyUpdateChecks: Effect.Effect<never>
}

const noStarts: ReadonlyArray<RuntimePackEagerAcquisitionStart> = []

export class RuntimePackEagerAcquisition extends Context.Service<
  RuntimePackEagerAcquisition,
  RuntimePackEagerAcquisitionServiceApi
>()("@outer/distro/RuntimePackEagerAcquisition") {}

export const runtimePackEagerAcquisitionLayer = Layer.effect(
  RuntimePackEagerAcquisition,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const authority = yield* RuntimePackOperationAuthority
    const repository = yield* RuntimePackRepository
    const localComputer = yield* LocalComputerIdentity
    const pluginActivity = yield* RuntimePackSupplyPluginActivity
    const nowIso = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )

    const acquire = (
      input: Parameters<NonNullable<typeof authority.acquire>>[0],
    ): Effect.Effect<
      Option.Option<RuntimePackEagerAcquisitionStart>,
      RuntimePackOperationAuthorityError
    > =>
      authority.acquire
        ? authority.acquire(input).pipe(
            Effect.map((tickets) => {
              const root = tickets.find(
                (ticket) => ticket.packId === input.requirement.packId,
              )
              return root
                ? Option.some({
                    packId: root.packId,
                    target: root.target,
                    trigger: input.trigger,
                    started: root.started,
                  })
                : Option.none()
            }),
          )
        : Effect.succeed(Option.none())

    const recordStartFailure = (
      selection: RuntimePackSupplySelectionRecord,
      error: RuntimePackOperationAuthorityError,
    ) =>
      Effect.gen(function* () {
        yield* repository
          .recordSupplyOutcome({
            selectedComputerId: selection.selectedComputerId,
            packId: selection.packId,
            targetKey: selection.targetKey,
            outcome: {
              state: "failed",
              trigger: "update-check",
              resolvedVersion: null,
              failure: { code: error.code, message: error.message },
              completedAt: yield* nowIso,
            },
          })
          .pipe(
            Effect.catchTag("RuntimePackRepositoryError", (cause) =>
              Effect.logWarning(
                "Runtime-pack update-check failure could not be persisted.",
                { packId: selection.packId, code: cause.code },
              ),
            ),
          )
      })

    const sameRequirement = (
      left: RuntimePackRequirement,
      right: RuntimePackRequirement,
    ) =>
      left.packId === right.packId &&
      left.versionRange === right.versionRange &&
      left.entrypoint === right.entrypoint

    const refreshSelection = (
      selection: RuntimePackSupplySelectionRecord,
      current: {
        readonly requirement: RuntimePackRequirement
        readonly capabilityLabel: string
      },
    ) =>
      sameRequirement(selection.requirement, current.requirement) &&
      selection.capabilityLabel === current.capabilityLabel
        ? Effect.succeed({ ...selection, requirement: current.requirement })
        : Effect.gen(function* () {
            yield* repository.refreshSupplySelection({
              selectedComputerId: selection.selectedComputerId,
              packId: selection.packId,
              targetKey: selection.targetKey,
              requirement: current.requirement,
              capabilityLabel: current.capabilityLabel,
              updatedAt: yield* nowIso,
            })
            return {
              ...selection,
              requirement: current.requirement,
              capabilityLabel: current.capabilityLabel,
            }
          })

    const noSelection = Effect.succeed(
      Option.none<RuntimePackSupplySelectionRecord>(),
    )

    const currentSelection = (selection: RuntimePackSupplySelectionRecord) => {
      const capability = selection.capability
      if (capability.kind === "product") {
        const requirement =
          distribution.runtimePackRequirements[capability.bindingId]
        return requirement && requirement.packId === selection.packId
          ? refreshSelection(selection, {
              requirement,
              capabilityLabel: selection.capabilityLabel,
            }).pipe(Effect.map(Option.some))
          : noSelection
      }
      const plugin = distribution.plugins.find(
        (candidate) => candidate.pluginJson.id === capability.pluginId,
      )
      const requirement = plugin?.pluginJson.runtimePacks?.find(
        (candidate) => candidate.packId === selection.packId,
      )
      if (!plugin || !requirement) return noSelection
      return pluginActivity.active(plugin.pluginJson.id).pipe(
        Effect.flatMap((active) =>
          active
            ? refreshSelection(selection, {
                requirement,
                capabilityLabel: plugin.pluginJson.displayName,
              }).pipe(Effect.map(Option.some))
            : noSelection,
        ),
      )
    }

    const checkForUpdate = (selection: RuntimePackSupplySelectionRecord) =>
      Effect.gen(function* () {
        const current = yield* currentSelection(selection)
        if (Option.isNone(current))
          return Option.none<RuntimePackEagerAcquisitionStart>()
        return yield* acquire({
          selectedComputerId: current.value.selectedComputerId,
          requirement: current.value.requirement,
          environment: current.value.environment,
          trigger: "update-check",
        })
      }).pipe(
        Effect.catchTag("RuntimePackOperationAuthorityError", (error) =>
          recordStartFailure(selection, error).pipe(
            Effect.as(Option.none<RuntimePackEagerAcquisitionStart>()),
          ),
        ),
        Effect.catchTag("RuntimePackRepositoryError", (error) =>
          Effect.logWarning(
            "Runtime-pack supply selection could not be refreshed before its update check.",
            { packId: selection.packId, code: error.code },
          ).pipe(Effect.as(Option.none<RuntimePackEagerAcquisitionStart>())),
        ),
      )

    const checkPluginHostSelections = (input: {
      readonly selectedComputerId: string
      readonly pluginId: string
    }) =>
      Effect.gen(function* () {
        const selections = (yield* repository.listSupplySelections({
          selectedComputerId: input.selectedComputerId,
        })).filter(
          (selection) =>
            selection.releasedAt === null &&
            selection.capability.kind === "plugin" &&
            selection.capability.pluginId === input.pluginId,
        )
        for (const selection of selections) yield* checkForUpdate(selection)
      })

    const pluginActivated: RuntimePackEagerAcquisitionServiceApi["pluginActivated"] =
      (input) =>
        Effect.gen(function* () {
          if (
            input.plugin.runtimePacks.length === 0 ||
            input.reason !== "plugin-enabled"
          )
            return
          yield* checkPluginHostSelections({
            selectedComputerId: (yield* localComputer.current()).computerId,
            pluginId: input.plugin.pluginId,
          })
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "Runtime-pack host selections could not be checked for an enabled plugin.",
              { pluginId: input.plugin.pluginId, error },
            ),
          ),
        )

    const pluginDeactivated: RuntimePackEagerAcquisitionServiceApi["pluginDeactivated"] =
      (input) =>
        Effect.gen(function* () {
          const release = authority.release
          if (!release) return []
          const selectedComputerId = (yield* localComputer.current()).computerId
          const selections = (yield* repository.listSupplySelections({
            selectedComputerId,
          })).filter(
            (selection) =>
              selection.releasedAt === null &&
              selection.reason !== "user-action" &&
              selection.capability.kind === "plugin" &&
              selection.capability.pluginId === input.pluginId,
          )
          const released: Array<RuntimePackSupplySelectionRecord> = []
          for (const selection of selections) {
            const outcome = yield* release({
              selectedComputerId,
              packId: selection.packId,
            })
            if (outcome === "released") released.push(selection)
          }
          if (released.length > 0)
            yield* Effect.logInfo(
              "Runtime-pack supply selections released for a deactivated agent.",
              { pluginId: input.pluginId, released: released.length },
            )
          return released
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "Runtime-pack supply selections could not be released for a deactivated agent; update checks skip it while it stays inactive.",
              { pluginId: input.pluginId, error },
            ).pipe(
              Effect.as<ReadonlyArray<RuntimePackSupplySelectionRecord>>([]),
            ),
          ),
        )

    const updateCheck: RuntimePackEagerAcquisitionServiceApi["updateCheck"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const selectedComputerId = (yield* localComputer.current()).computerId
        const selections = (yield* repository.listSupplySelections({
          selectedComputerId,
        })).filter((selection) => selection.releasedAt === null)
        const starts: Array<RuntimePackEagerAcquisitionStart> = []
        for (const selection of selections) {
          const started = yield* checkForUpdate(selection)
          if (Option.isSome(started)) starts.push(started.value)
        }
        yield* Effect.logInfo("Runtime-pack update check started", {
          cause: input.cause,
          selections: selections.length,
          started: starts.filter((start) => start.started).length,
        })
        return starts
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Runtime-pack update check could not run.", {
            cause: input.cause,
            error,
          }).pipe(Effect.as(noStarts)),
        ),
      )

    const dailyUpdateChecks = Effect.forever(
      Effect.sleep(RUNTIME_PACK_UPDATE_CHECK_INTERVAL).pipe(
        Effect.andThen(updateCheck({ cause: "daily" })),
        survivingARound(
          "runtime_pack_update_check_died",
          "A daily runtime-pack update check died; the next check runs in a day.",
        ),
      ),
    )

    return RuntimePackEagerAcquisition.of({
      pluginActivated,
      pluginDeactivated,
      updateCheck,
      dailyUpdateChecks,
    })
  }),
)

export function startRuntimePackUpdateChecks() {
  return Effect.gen(function* () {
    const eager = yield* Effect.serviceOption(RuntimePackEagerAcquisition)
    if (Option.isNone(eager)) return
    yield* eager.value
      .updateCheck({ cause: "computer-boot" })
      .pipe(afterGatewayStarted, Effect.forkScoped)
    yield* Effect.forkScoped(eager.value.dailyUpdateChecks)
  })
}
