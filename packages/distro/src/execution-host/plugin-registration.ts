import { hostJobGpuDiscovery } from "#outer/execution-host/job-gpu"
import { preparedProviderArtifactContentAddress } from "#outer/execution-host/prepared-provider-identity"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  type PlaceProviderApi,
  type PlaceLaunchInput,
  PlaceLaunchProtocolInputSchema,
  placeError,
  executionReceiptAssuranceFacts,
  validatePlaceSuccessorInput,
  validateExecutionHostReceiptBinding,
} from "@outer/services/place"
import { RuntimeExecutable } from "@outer/services/runtime-executable"
import {
  HostExecServers,
  declaredHostPlaceProvider,
} from "@outer/services/host-process"
import { Effect, Option, Schema } from "effect"
import { makePluginPlaceProvider } from "#outer/execution-host/plugin-provider"
import { PlaceRegistry } from "#outer/execution-host/registry"
import {
  MANAGER_COMPUTER_RUNNER_REGISTRATION_ID,
  managerComputerRunnerProvider,
} from "#outer/execution-host/manager-computer-runner"
import { computerSupportRefusal } from "#outer/plugins/computer-support"
import { type GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import type { PluginArtifactHostApi } from "#outer/runtime/services/plugin-runtime/artifact-host"

function gatewayPlaceProvider(input: {
  readonly base: PlaceProviderApi
  readonly providerId: string
  readonly providerFingerprint: string
  readonly computer: ComputerIdentityRef
}): PlaceProviderApi {
  const catalogedProvider = (declaredProviderFingerprint: string) => ({
    providerId: input.providerId,
    providerFingerprint: input.providerFingerprint,
    declaredProviderFingerprint,
    locus: { computer: input.computer },
  })
  const launch = (
    { request, payload }: PlaceLaunchInput,
    predecessor?: PlaceLaunchInput["request"],
  ) =>
    Effect.gen(function* () {
      const nativeCapabilities = yield* input.base.capabilities
      const provider = catalogedProvider(
        nativeCapabilities.provider.providerFingerprint,
      )
      if (JSON.stringify(request.provider) !== JSON.stringify(provider)) {
        return yield* Effect.fail(
          placeError({
            code: "policy_refused",
            message:
              "Plugin execution-host launch does not bind the cataloged artifact and gateway locus.",
          }),
        )
      }
      const nativeProfile = nativeCapabilities.profiles.find(
        (candidate) =>
          candidate.profileId === request.selectedProfileId &&
          candidate.profileFingerprint === request.selectedProfileFingerprint,
      )
      if (!nativeProfile) {
        return yield* Effect.fail(
          placeError({
            code: "profile_unavailable",
            message:
              "Plugin execution host no longer advertises the selected profile.",
          }),
        )
      }
      const nativeRequest = {
        ...request,
        provider: nativeCapabilities.provider,
      }
      const baseLaunch = input.base.launch
      const native =
        predecessor && input.base.launchSuccessor
          ? yield* input.base.launchSuccessor({
              request: nativeRequest,
              payload,
              predecessor: {
                ...predecessor,
                provider: nativeCapabilities.provider,
              },
            })
          : baseLaunch === undefined
            ? yield* Effect.fail(
                placeError({
                  code: "provider_unavailable",
                  message:
                    "This execution host runs work only in a prepared Task place, not in a cell per Attempt.",
                }),
              )
            : yield* baseLaunch({ request: nativeRequest, payload })
      return yield* Effect.gen(function* () {
        if (
          !Schema.toEquivalence(PlaceLaunchProtocolInputSchema.fields.request)(
            native.request,
            nativeRequest,
          )
        )
          return yield* Effect.fail(
            placeError({
              code: "validation_failed",
              message:
                "Plugin execution host substituted its admitted launch request.",
            }),
          )
        if (nativeProfile.validatorRequirement.independentFromProvider) {
          if (native.receipt !== null) {
            return yield* Effect.fail(
              placeError({
                code: "validation_failed",
                message:
                  "An independently validated execution host must not self-issue a physical receipt.",
              }),
            )
          }
          return {
            ...native,
            request,
            receipt: null,
          }
        }
        if (native.receipt === null) {
          return yield* Effect.fail(
            placeError({
              code: "validation_failed",
              message:
                "Plugin execution host omitted its required provider receipt.",
            }),
          )
        }
        yield* validateExecutionHostReceiptBinding({
          request: nativeRequest,
          receipt: native.receipt,
          profile: nativeProfile,
          validatorFingerprint: nativeCapabilities.validatorFingerprint,
          supportedCustodies: nativeCapabilities.supportedCustodies,
        })
        const receipt = {
          ...native.receipt,
          provider,
          ...executionReceiptAssuranceFacts({
            request,
            profile: nativeProfile,
            validatorFingerprint: nativeCapabilities.validatorFingerprint,
          }),
        }
        yield* validateExecutionHostReceiptBinding({
          request,
          receipt,
          profile: nativeProfile,
          validatorFingerprint: nativeCapabilities.validatorFingerprint,
          supportedCustodies: nativeCapabilities.supportedCustodies,
        })
        return {
          ...native,
          request,
          receipt,
        }
      }).pipe(
        Effect.onError(() =>
          native.shutdown(
            placeError({
              code: "validation_failed",
              message: "place admission validation failed.",
            }),
          ),
        ),
      )
    })

  return {
    capabilities: input.base.capabilities.pipe(
      Effect.map((capabilities) => ({
        ...capabilities,
        provider: catalogedProvider(capabilities.provider.providerFingerprint),
      })),
    ),
    release: ({ request, recoveryHandle, reason }) =>
      Effect.gen(function* () {
        const nativeCapabilities = yield* input.base.capabilities
        if (
          JSON.stringify(request.provider) !==
          JSON.stringify(
            catalogedProvider(nativeCapabilities.provider.providerFingerprint),
          )
        )
          return yield* Effect.fail(
            placeError({
              code: "policy_refused",
              message:
                "Release does not bind the cataloged artifact and gateway locus.",
            }),
          )
        const release = input.base.release
        if (release === undefined)
          return yield* Effect.fail(
            placeError({
              code: "provider_unavailable",
              message:
                "Plugin execution host does not implement release by recovery handle.",
            }),
          )
        yield* release({
          request: {
            ...request,
            provider: nativeCapabilities.provider,
          },
          recoveryHandle,
          reason,
        })
        return yield* Effect.void
      }),
    launch,
    launchSuccessor: (value) =>
      validatePlaceSuccessorInput(value).pipe(
        Effect.flatMap((validated) =>
          launch(
            { request: validated.request, payload: validated.payload },
            validated.predecessor,
          ),
        ),
      ),
  }
}

function registerManagerComputerRunner(computer: ComputerIdentityRef) {
  return Effect.gen(function* () {
    const registry = yield* PlaceRegistry
    if (
      (yield* registry.list).some(
        (entry) =>
          entry.registrationId === MANAGER_COMPUTER_RUNNER_REGISTRATION_ID,
      )
    )
      return 0
    const runtimeExecutable = yield* Effect.serviceOption(RuntimeExecutable)
    const execServers = yield* Effect.serviceOption(HostExecServers)
    if (Option.isNone(runtimeExecutable) || Option.isNone(execServers)) return 0
    yield* registry.register({
      registrationId: MANAGER_COMPUTER_RUNNER_REGISTRATION_ID,
      hostProcess: true,
      jobGpus: hostJobGpuDiscovery,
      provider: yield* managerComputerRunnerProvider({
        runtimeExecutable: runtimeExecutable.value,
        execServers: execServers.value,
        computer,
      }),
      offerPermitted: true,
      presenceLive: true,
      capacityAvailable: true,
    })
    return 1
  })
}

export function registerPluginPlaces(input: {
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly host: PluginArtifactHostApi
  readonly scopeKey: string
  readonly computer: ComputerIdentityRef
}) {
  return Effect.gen(function* () {
    const registry = yield* PlaceRegistry
    const desired = new Set<string>()
    let registered = yield* registerManagerComputerRunner(input.computer)
    for (const source of input.sources) {
      if (source.sourceKind !== "artifact") continue
      if ((yield* computerSupportRefusal(source.pluginId)) !== undefined)
        continue
      for (const capability of sourceProviderCapabilities(source, "place")) {
        const providerId =
          typeof capability.providerId === "string"
            ? capability.providerId.trim()
            : ""
        if (!providerId) continue
        const displayName =
          typeof capability.displayName === "string" &&
          capability.displayName.trim() !== ""
            ? { displayName: capability.displayName.trim() }
            : {}
        const registrationId = `plugin-host:${source.pluginKey}:${providerId}:gateway`
        desired.add(registrationId)
        const current = yield* registry.list
        if (current.some((entry) => entry.registrationId === registrationId)) {
          yield* registry.reported(registrationId)
          continue
        }
        const hostPlaces =
          source.hostPlaces?.providerId === providerId
            ? source.hostPlaces
            : undefined
        if (hostPlaces !== undefined) {
          const runtimeExecutable =
            yield* Effect.serviceOption(RuntimeExecutable)
          const execServers = yield* Effect.serviceOption(HostExecServers)
          if (Option.isNone(runtimeExecutable) || Option.isNone(execServers))
            return yield* Effect.fail(
              new Error(
                `Plugin ${source.pluginId} provides a host place, but this host has no runtime executable and exec server to launch it.`,
              ),
            )
          yield* registry.register({
            registrationId,
            pluginId: source.pluginId,
            ...displayName,
            scopeKey: input.scopeKey,
            hostProcess: true,
            jobGpus: hostJobGpuDiscovery,
            provider: yield* declaredHostPlaceProvider({
              declaration: hostPlaces,
              runtimeExecutable: runtimeExecutable.value,
              execServers: execServers.value,
              computer: input.computer,
              pluginDigest: yield* preparedProviderArtifactContentAddress(
                source.artifactFingerprint,
              ),
            }),
            offerPermitted: true,
            presenceLive: true,
            capacityAvailable: true,
          })
          registered += 1
          continue
        }
        const base = makePluginPlaceProvider({
          host: input.host,
          source,
          providerId,
          scopeKey: input.scopeKey,
          context: {
            executionHostControlPlane: true,
            placeComputerId: input.computer.computerId,
            placeGatewayRef: `gateway-computer:${input.computer.computerId}`,
          },
        })
        yield* registry.register({
          registrationId,
          pluginId: source.pluginId,
          ...displayName,
          scopeKey: input.scopeKey,
          provider: gatewayPlaceProvider({
            base,
            providerId,
            providerFingerprint: yield* preparedProviderArtifactContentAddress(
              source.artifactFingerprint,
            ),
            computer: input.computer,
          }),
          offerPermitted: true,
          presenceLive: true,
          capacityAvailable: true,
        })
        registered += 1
      }
    }
    const current = yield* registry.list
    let unregistered = 0
    for (const registration of current) {
      if (
        registration.scopeKey === input.scopeKey &&
        !desired.has(registration.registrationId)
      ) {
        yield* registry.unregister(registration.registrationId)
        unregistered += 1
      }
    }
    return { registered, unregistered }
  })
}
