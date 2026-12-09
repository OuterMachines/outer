import { BunFileSystem, BunPath } from "@effect/platform-bun"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { ExecutionConfinementClaims } from "@outer/gate/contracts/execution-host"
import {
  PlaceFeatureSchema,
  type PlaceDeclaration,
} from "@outer/gate/contracts/place"
import { placeRunsNothing } from "@outer/gate/contracts/space-places"
import { Effect, Layer } from "effect"
import type { HostExecServers } from "#services/host-process/exec-server"
import {
  hostProcessEnvironmentProvider,
  type HostProcessLaunchWrapper,
} from "#services/host-process/launcher"
import {
  hostPlaceTarget,
  hostProcessProfile,
  hostProcessSandboxProfile,
} from "#services/host-process/profile"
import {
  directNetworkSandboxRefusal,
  hostDesktopRunning,
  hostLoginShellRefusal,
  hostSandboxAvailable,
  hostSandboxPrefix,
  sandboxedHostRules,
  type HostSandboxRules,
} from "#services/host-process/sandbox"
import type {
  HostPlace,
  HostPlacesDeclaration,
} from "#services/place/host-place-declaration"
import { placeError } from "#services/place/service"
import type { RuntimeExecutableApi } from "#services/runtime-executable/service"

type DeclaredRuntimeExecutable = Pick<
  RuntimeExecutableApi,
  | "identity"
  | "kernelConfinementAvailable"
  | "internalSpawnSpec"
  | "environmentProjection"
  | "confinementReadPaths"
>

type OfferedPlace = {
  readonly place: HostPlace
  readonly declaration: PlaceDeclaration
}

export type HostPlaceConditions = {
  readonly sandboxAvailable: boolean
  readonly loginShellRefusal: string | null
  readonly desktopRunning: boolean
  readonly directNetworkRefusal: string | null
}

const platform = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const loginShellClaims: ExecutionConfinementClaims = {
  filesystem: "ambient",
  network: { direct: "ambient", hostCalls: "brokered" },
  process: "ambient",
  resources: "observed",
  transport: "local_authenticated",
}

const withTarget = (place: HostPlace): PlaceDeclaration => ({
  ...place.declaration,
  target: hostPlaceTarget(),
})

const offeredDeclaration = (
  place: HostPlace,
  conditions: HostPlaceConditions,
): PlaceDeclaration => {
  const declaration = withTarget(place)
  const screen = place.screen
  const shown =
    screen === undefined || conditions.desktopRunning
      ? declaration
      : {
          ...declaration,
          cannot: [
            ...declaration.cannot,
            { feature: "screen" as const, sentence: screen.sentence },
          ],
        }
  return place.whenLoginShellRefused === "sandbox_only" &&
    conditions.loginShellRefusal !== null &&
    !placeRunsNothing(shown)
    ? {
        ...shown,
        cannot: PlaceFeatureSchema.literals.map((feature) => ({
          feature,
          sentence: conditions.loginShellRefusal ?? "",
        })),
      }
    : shown
}

export const declaredHostPlaceProfiles = (input: {
  readonly declaration: HostPlacesDeclaration
  readonly conditions: HostPlaceConditions
}) =>
  Effect.forEach(
    input.declaration.places.flatMap((place) => {
      if (
        place.offeredWhen === "sandbox_available" &&
        !input.conditions.sandboxAvailable
      )
        return []
      const offered: OfferedPlace = {
        place,
        declaration: offeredDeclaration(place, input.conditions),
      }
      return place.process === "sandbox"
        ? (input.conditions.directNetworkRefusal === null
            ? [true, false]
            : [true]
          ).map((networkDenied) => ({ offered, networkDenied }))
        : [{ offered, networkDenied: false }]
    }),
    ({ offered, networkDenied }) =>
      offered.place.process === "sandbox"
        ? hostProcessSandboxProfile({
            providerId: input.declaration.providerId,
            profileKey: offered.declaration.placeId,
            place: offered.declaration,
            networkDenied,
          })
        : hostProcessProfile({
            providerId: input.declaration.providerId,
            profileKey: offered.declaration.placeId,
            place: offered.declaration,
            variant: "owner-login-shell",
            confinementClass: "unconfined",
            claims: loginShellClaims,
            enforcementMechanism: "none",
            egress: "cooperative",
            projection: "ambient_login_shell_bootstrap",
          }),
  )

const launchRules = (
  declaration: HostPlacesDeclaration,
  input: Parameters<HostProcessLaunchWrapper>[0],
): HostSandboxRules | null => {
  const kind = declaration.places.find(
    (place) => place.declaration.placeId === input.profile.place?.placeId,
  )?.process
  if (kind === undefined) return null
  if (kind === "sandbox")
    return declaration.sandboxLaunch === "linux" && process.platform !== "linux"
      ? null
      : sandboxedHostRules(input)
  const { sandbox } = input
  return {
    profile: "yours",
    taskFolder: sandbox.taskFolder,
    readViews: [...sandbox.readViews],
    sharedWritePaths: [...sandbox.sharedWritePaths],
    network: "allowed",
    modelEndpointPort: null,
    socketPaths: [],
    executablePaths: [],
    readOnly: sandbox.readOnly,
  }
}

const declaredLaunch =
  (
    declaration: HostPlacesDeclaration,
    runtimeExecutable: DeclaredRuntimeExecutable,
  ): HostProcessLaunchWrapper =>
  (input) => {
    const rules = launchRules(declaration, input)
    const widerPlaceId = declaration.places.find(
      (place) => place.process === "login_shell",
    )?.declaration.placeId
    return rules === null
      ? Effect.succeed(null)
      : hostSandboxPrefix(
          rules,
          runtimeExecutable,
          Effect.succeed(input.execServer),
        ).pipe(
          Effect.map((command) =>
            command.reach === undefined || widerPlaceId === undefined
              ? command
              : { ...command, reach: { ...command.reach, widerPlaceId } },
          ),
          Effect.provide(platform),
          Effect.mapError((cause) =>
            placeError({
              code: "launch_failed",
              message: `The sandbox around this place's process could not be built: ${cause.message}`,
              cause,
            }),
          ),
        )
  }

export const hostDirectNetworkRefusal = directNetworkSandboxRefusal.pipe(
  Effect.provide(platform),
)

export const hostPlaceConditions = (
  runtimeExecutable: Pick<RuntimeExecutableApi, "kernelConfinementAvailable">,
) =>
  Effect.all({
    sandboxAvailable: hostSandboxAvailable(runtimeExecutable),
    loginShellRefusal: hostLoginShellRefusal,
    desktopRunning: hostDesktopRunning,
    directNetworkRefusal: hostDirectNetworkRefusal,
  }).pipe(Effect.provide(platform))

export const declaredHostPlaceProvider = (input: {
  readonly declaration: HostPlacesDeclaration
  readonly runtimeExecutable: DeclaredRuntimeExecutable
  readonly execServers: HostExecServers["Service"]
  readonly computer: ComputerIdentityRef
  readonly pluginDigest: string
}) =>
  hostProcessEnvironmentProvider({
    providerId: input.declaration.providerId,
    pluginDigest: input.pluginDigest,
    trust: "verified_host_extension",
    runtimeExecutable: input.runtimeExecutable,
    execServers: input.execServers,
    computer: input.computer,
    wrapLaunch: declaredLaunch(input.declaration, input.runtimeExecutable),
    profiles: hostPlaceConditions(input.runtimeExecutable).pipe(
      Effect.flatMap((conditions) =>
        declaredHostPlaceProfiles({
          declaration: input.declaration,
          conditions,
        }),
      ),
    ),
  }).pipe(
    Effect.map((provider) =>
      input.declaration.readOnlyProcesses
        ? provider
        : {
            ...provider,
            prepare: (request: Parameters<typeof provider.prepare>[0]) =>
              provider.prepare(request).pipe(
                Effect.map((resource) => ({
                  ...resource,
                  startReadOnlyProcess: undefined,
                })),
              ),
          },
    ),
  )
