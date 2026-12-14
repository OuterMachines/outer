import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import {
  PlaceHostValidatorBindingSchema,
  placeError,
  type PlaceError,
  type PlaceHostBrokerAdmission,
  type ExecutionEnvironmentHostBrokerDriverAdmission,
  type PlaceHostValidatorBinding,
  type PlaceVmSetupPrebuild,
  type PlaceVmSetupFit,
  type PlaceVmSetupSnapshot,
  type PlacePreparationInput,
  type PlaceHostPreparation,
  type PlaceHostPrepared,
  type PlaceHostSpare,
  type PlaceHostSparePreparation,
  type PlaceStandingSpace,
  type PlaceStandingVm,
} from "@outer/services/place"
import { Context, Effect, Layer, Schema, type Scope, Stream } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  hostPersonPluginAccountSecrets,
  hostPersonFleetSshClientKeys,
} from "#outer/fleet/provider-credentials"
import type { RuntimeExecutableResolvedTargetArtifact } from "@outer/services/runtime-executable"
import {
  PlaceDriverRegistry,
  type PlaceDriverRetiring,
} from "#outer/execution-host/place-driver-registry"

const InspectRequestSchema = Schema.Struct({
  providerId: Schema.NonEmptyString,
})
const refused = (message: string) =>
  placeError({ code: "validation_failed", message })

export class PlaceHostBroker extends Context.Service<
  PlaceHostBroker,
  {
    readonly place?: {
      readonly capacity: (input: {
        readonly binding: PlaceHostValidatorBinding
        readonly preparation: PlacePreparationInput
      }) => Effect.Effect<
        {
          readonly limit: number
          readonly units: number
          readonly active?: number | undefined
        } | null,
        PlaceError
      >
      readonly prepare: (
        input: PlaceHostPreparation,
      ) => Effect.Effect<PlaceHostPrepared, PlaceError, Scope.Scope>
      readonly release: (input: {
        readonly preparation: PlacePreparationInput
        readonly recoveryHandle: unknown
        readonly returnsToTask?: true
      }) => Effect.Effect<{ readonly kept: true } | null, PlaceError>
      readonly spare: (
        input: PlaceHostSparePreparation,
      ) => Effect.Effect<PlaceHostSpare | null, PlaceError, Scope.Scope>
    }
    readonly supportsVmSetup: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<boolean, PlaceError>
    readonly prebuildVmSetup: (
      input: PlaceVmSetupPrebuild,
    ) => Effect.Effect<void, PlaceError, Scope.Scope>
    readonly vmSetupEgress: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<"brokered" | "direct">
    readonly vmSetupSnapshot: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly snapshotRef: string
      readonly fit?: PlaceVmSetupFit
    }) => Effect.Effect<PlaceVmSetupSnapshot | null, PlaceError>
    readonly vmSetupAttachedSpaces: (input: {
      readonly placeId: string
      readonly spaceIds: ReadonlyArray<string>
    }) => Effect.Effect<void>
    readonly standing: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<{ readonly maximum: number } | null>
    readonly keepStanding: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly spaces: ReadonlyArray<PlaceStandingSpace>
    }) => Effect.Effect<ReadonlyArray<string>, PlaceError>
    readonly resetStanding: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly space: PlaceStandingSpace
    }) => Effect.Effect<void, PlaceError>
    readonly standingVms: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly spaceId: string
    }) => Effect.Effect<ReadonlyArray<PlaceStandingVm>>
    readonly standingWait: (input: {
      readonly binding: PlaceHostValidatorBinding
      readonly spaceId: string
      readonly taskId?: string | undefined
    }) => Effect.Effect<string | null>
    readonly standingChanges: Stream.Stream<void>
    readonly retiringDrivers: Stream.Stream<PlaceDriverRetiring>
    readonly placeStopped: (input: {
      readonly placeId: string
      readonly since: number
    }) => Effect.Effect<string | null>
    readonly supportsExecEgress: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<boolean, PlaceError>
    readonly runtimeArtifact: (
      binding: PlaceHostValidatorBinding,
    ) => Effect.Effect<
      RuntimeExecutableResolvedTargetArtifact | null,
      PlaceError
    >
    readonly handle: (input: {
      readonly operation: string
      readonly request: unknown
      readonly admission: PlaceHostBrokerAdmission
    }) => Effect.Effect<GatewayJsonValue, PlaceError>
  }
>()("@outer/distro/PlaceHostBroker") {}

export const placeHostBrokerLayer = Layer.effect(
  PlaceHostBroker,
  Effect.gen(function* () {
    const registry = yield* PlaceDriverRegistry
    const credentialFor = yield* hostPersonPluginAccountSecrets
    const sshClientKeyFor = yield* hostPersonFleetSshClientKeys
    const driverAdmission = (
      admission: PlaceHostBrokerAdmission,
    ): ExecutionEnvironmentHostBrokerDriverAdmission => ({
      ...admission,
      credential: credentialFor(admission.caller.pluginId),
      sshClientKey: sshClientKeyFor(admission.caller.pluginId),
    })
    const decode = <A, I>(schema: Schema.Codec<A, I>, value: unknown) =>
      Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
        value,
      ).pipe(Effect.mapError(() => refused("Host broker request is invalid.")))
    const matchingDrivers = (binding: PlaceHostValidatorBinding) =>
      registry.drivers.pipe(
        Effect.map((drivers) =>
          drivers.filter(
            (driver) =>
              driver.providerId === binding.provider.providerId &&
              driver.validatorFingerprint === binding.validatorFingerprint &&
              driver.accepts(binding),
          ),
        ),
      )
    const environmentDriver = (binding: PlaceHostValidatorBinding) =>
      matchingDrivers(binding).pipe(
        Effect.map((matches) =>
          matches.length === 1 ? matches[0]?.place : undefined,
        ),
      )
    const substitutedBinding = (
      preparation: PlaceHostSparePreparation["preparation"],
      binding: PlaceHostValidatorBinding,
    ) =>
      preparation.provider.providerId !== binding.provider.providerId ||
      preparation.profileId !== binding.profileId ||
      preparation.profileFingerprint !== binding.profileFingerprint
    const substitutedTask = (input: PlaceHostPreparation) =>
      substitutedBinding(input.preparation, input.binding) ||
      input.place.taskId !== input.preparation.taskId ||
      input.runtimeAdmission.authority.kind !== "processor-session" ||
      input.runtimeAdmission.authority.taskId !== input.preparation.taskId ||
      input.runtimeAdmission.authority.identity !== input.preparation.identity
    const substitutionRefused = () =>
      Effect.fail(
        refused(
          "Place preparation substituted its committed Task or host identity.",
        ),
      )
    return PlaceHostBroker.of({
      place: {
        capacity: (input) =>
          Effect.gen(function* () {
            const driver = yield* environmentDriver(input.binding)
            if (driver === undefined) return null
            return yield* driver.capacity(input)
          }),
        prepare: (input) =>
          Effect.gen(function* () {
            const driver = yield* environmentDriver(input.binding)
            if (driver === undefined)
              return yield* Effect.fail(
                refused(
                  "The selected host has no Task place preparation authority.",
                ),
              )
            if (substitutedTask(input)) return yield* substitutionRefused()
            const job = input.preparation.disposableJob
            if (
              job &&
              (input.preparation.networkPosture !== "locked" ||
                input.place.providerId !== input.binding.provider.providerId ||
                input.place.profileId !== input.binding.profileId ||
                input.runtimeAdmission.authority.kind !== "processor-session" ||
                input.runtimeAdmission.authority.spaceId !==
                  input.preparation.spaceId ||
                canonicalJson(
                  input.runtimeAdmission.authority.ownerPrincipal,
                ) !== canonicalJson(input.preparation.ownerPrincipal) ||
                canonicalJson(input.preparation.provider) !==
                  canonicalJson(input.binding.provider) ||
                input.preparation.identity !== input.place.bindingFingerprint ||
                input.preparation.placeSize?.cpuCount !==
                  job.resources.cpuMillis / 1000 ||
                input.preparation.placeSize.memoryBytes !==
                  job.resources.memoryBytes ||
                input.workspace.hostBinding.cwd !== null ||
                input.workspace.hostBinding.allowedExecutablePaths?.length ||
                input.place.workspaceIsolationOwner !== "place_owned" ||
                input.setup ||
                input.guestPackCopies ||
                input.guestPackCopiesWhenNeeded ||
                input.holdsWhileShared ||
                input.preparationEgress ||
                input.workspace.folderExecutionDirectory ||
                input.workspace.initialWorkspaces?.length ||
                input.workspace.logicalWorkspaces.length ||
                input.workspace.hostBinding.mounts.length ||
                input.workspace.hostBinding.allowedReadPaths.length ||
                input.workspace.hostBinding.allowedWritePaths.length ||
                Object.keys(input.workspace.hostBinding.environment).length)
            )
              return yield* substitutionRefused()
            return yield* driver.prepare(input)
          }),
        release: (input) =>
          Effect.gen(function* () {
            const matches = (yield* registry.drivers).filter(
              (driver) =>
                driver.providerId === input.preparation.provider.providerId,
            )
            const driver = matches.length === 1 ? matches[0]?.place : undefined
            if (driver === undefined)
              return yield* Effect.fail(
                refused(
                  "The prepared place's host cleanup authority is unavailable.",
                ),
              )
            return yield* driver.release(input)
          }),
        spare: (input) =>
          Effect.gen(function* () {
            const spare = (yield* environmentDriver(input.binding))?.spare
            if (
              spare === undefined ||
              substitutedBinding(input.preparation, input.binding)
            )
              return null
            const held = yield* spare(input)
            if (held === null) return null
            return {
              claim: (task: PlaceHostPreparation) =>
                substitutedTask(task) ||
                canonicalJson(task.binding) !== canonicalJson(input.binding)
                  ? substitutionRefused()
                  : held.claim(task),
              ...(held.prewarm === undefined ? {} : { prewarm: held.prewarm }),
            }
          }),
      },
      supportsVmSetup: (binding) =>
        Effect.gen(function* () {
          const drivers = yield* matchingDrivers(binding)
          return (
            drivers.length === 1 &&
            drivers[0]?.vmSetup !== undefined &&
            drivers[0]?.attempt !== undefined
          )
        }),
      vmSetupEgress: (binding) =>
        Effect.gen(function* () {
          const drivers = yield* matchingDrivers(binding)
          return drivers.length === 1
            ? (drivers[0]?.vmSetup?.setupEgress ?? "brokered")
            : "brokered"
        }),
      prebuildVmSetup: (input) =>
        Effect.gen(function* () {
          const binding = yield* decode(
            Schema.fromJsonString(PlaceHostValidatorBindingSchema),
            canonicalJson(input.binding),
          )
          const drivers = yield* matchingDrivers(binding)
          const prebuild =
            drivers.length === 1 ? drivers[0]?.vmSetup?.prebuild : undefined
          if (!prebuild)
            return yield* Effect.fail(
              refused("No unique trusted host driver prepares VM setup."),
            )
          yield* prebuild({ ...input, binding })
          return yield* Effect.void
        }),
      vmSetupAttachedSpaces: (input) =>
        Effect.flatMap(registry.driversForPlace(input.placeId), (drivers) =>
          Effect.forEach(
            drivers,
            (driver) => {
              const attachedSpaces = driver.vmSetup?.attachedSpaces
              return attachedSpaces === undefined
                ? Effect.void
                : attachedSpaces(input).pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning(
                        "A VM driver could not keep only the VMs of the Spaces that attach its place; it tries again with the next change.",
                        {
                          providerId: driver.providerId,
                          placeId: input.placeId,
                          cause: cause.message,
                        },
                      ),
                    ),
                  )
            },
            { discard: true },
          ),
        ),
      standing: (binding) =>
        Effect.gen(function* () {
          const standing = (yield* environmentDriver(binding))?.standing
          return standing === undefined ? null : { maximum: standing.maximum }
        }),
      keepStanding: (input) =>
        Effect.flatMap(environmentDriver(input.binding), (driver) => {
          const standing = driver?.standing
          return standing === undefined
            ? Effect.fail(
                refused(
                  "No unique trusted host driver keeps this place running.",
                ),
              )
            : standing.keep(input)
        }),
      resetStanding: (input) =>
        Effect.flatMap(environmentDriver(input.binding), (driver) => {
          const standing = driver?.standing
          return standing === undefined
            ? Effect.fail(
                refused("No unique trusted host driver resets this place."),
              )
            : standing.reset(input)
        }),
      standingVms: (input) =>
        Effect.flatMap(environmentDriver(input.binding), (driver) => {
          const standing = driver?.standing
          return standing === undefined
            ? Effect.succeed([])
            : standing.vms({ spaceId: input.spaceId })
        }),
      standingWait: (input) =>
        Effect.flatMap(environmentDriver(input.binding), (driver) => {
          const standing = driver?.standing
          return standing === undefined
            ? Effect.succeed(null)
            : standing.wait({ spaceId: input.spaceId, taskId: input.taskId })
        }),
      standingChanges: registry.standingChanges,
      placeStopped: registry.placeStopped,
      retiringDrivers: registry.retiring,
      vmSetupSnapshot: (input) =>
        Effect.gen(function* () {
          const binding = yield* decode(
            Schema.fromJsonString(PlaceHostValidatorBindingSchema),
            canonicalJson(input.binding),
          )
          const drivers = yield* matchingDrivers(binding)
          const snapshot =
            drivers.length === 1 ? drivers[0]?.vmSetup?.snapshot : undefined
          if (!snapshot)
            return yield* Effect.fail(
              refused(
                "No unique trusted host driver keeps VM setup snapshots.",
              ),
            )
          return yield* snapshot({
            binding,
            snapshotRef: input.snapshotRef,
            ...(input.fit === undefined ? {} : { fit: input.fit }),
          })
        }),
      supportsExecEgress: (binding) =>
        Effect.gen(function* () {
          const drivers = (yield* registry.drivers).filter(
            (driver) =>
              driver.providerId === binding.provider.providerId &&
              driver.validatorFingerprint === binding.validatorFingerprint &&
              driver.accepts(binding),
          )
          return (
            drivers.length === 1 &&
            drivers[0]?.attempt?.execEgress === "brokered"
          )
        }),
      runtimeArtifact: (binding) =>
        Effect.gen(function* () {
          const drivers = (yield* registry.drivers).filter(
            (driver) =>
              driver.providerId === binding.provider.providerId &&
              driver.validatorFingerprint === binding.validatorFingerprint &&
              driver.accepts(binding),
          )
          if (drivers.length > 1)
            return yield* Effect.fail(
              refused(
                "Multiple native runtime target authorities matched the launch.",
              ),
            )
          const attempt = drivers[0]?.attempt
          return attempt === undefined
            ? null
            : yield* attempt.artifactFor === undefined
                ? attempt.artifact
                : attempt.artifactFor(binding)
        }).pipe(Effect.withSpan("task.invocation.native.runtime-artifact")),
      handle: (input) =>
        Effect.gen(function* () {
          if (input.operation !== "inspectProvider")
            return yield* Effect.fail(
              refused("Host broker operation is not enrolled."),
            )
          const request = yield* decode(InspectRequestSchema, input.request)
          const drivers = (yield* registry.drivers).filter(
            (driver) => driver.providerId === request.providerId,
          )
          const inspect = drivers.length === 1 ? drivers[0]?.inspect : undefined
          if (
            request.providerId !== input.admission.caller.pluginId ||
            !inspect
          )
            return yield* Effect.logWarning(
              "A plugin asked to inspect a place driver Outer does not hold.",
              {
                code: "place_driver_missing",
                providerId: request.providerId,
                drivers: drivers.length,
              },
            ).pipe(
              Effect.andThen(
                Effect.fail(
                  refused(
                    "Host inspection requires the calling provider's unique trusted driver.",
                  ),
                ),
              ),
            )
          return yield* inspect(driverAdmission(input.admission))
        }),
    })
  }),
)
