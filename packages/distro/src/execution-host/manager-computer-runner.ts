import type { PlaceDeclaration } from "@outer/gate/contracts/place"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import type { PlaceProfile } from "@outer/services/place"
import { placeError } from "@outer/services/place"
import {
  type HostExecServers,
  type HostProcessLaunchWrapper,
  type HostSandboxRules,
  hostProcessEnvironmentProvider,
  hostProcessFingerprint,
  hostProcessSandboxProfile,
  hostSandboxAvailable,
  hostSandboxPrefix,
} from "@outer/services/host-process"
import type { RuntimeExecutableApi } from "@outer/services/runtime-executable"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect } from "effect"

export const MANAGER_COMPUTER_RUNNER_PROVIDER_ID =
  "outer-manager-computer" as const
export const MANAGER_COMPUTER_RUNNER_REGISTRATION_ID =
  "outer-manager-computer:runner" as const

const MANAGER_COMPUTER_RUNNER_PROFILE_KEY = "runner"

export const MANAGER_COMPUTER_RUNNER_WARM_MINUTES = 30

export const MANAGER_COMPUTER_RUNNER_TASK_MEMORY_BYTES = 64 * 1024 * 1024

export const MANAGER_COMPUTER_RUNNER_PROFILE_ID =
  `${MANAGER_COMPUTER_RUNNER_PROVIDER_ID}:${MANAGER_COMPUTER_RUNNER_PROFILE_KEY}:sandbox-network-denied` as const

export function isManagerComputerRunnerProfile(
  profile: Pick<PlaceProfile, "profileId">,
) {
  return profile.profileId.startsWith(`${MANAGER_COMPUTER_RUNNER_PROVIDER_ID}:`)
}

export function placeRunsOutsideRunner(
  declaration: PlaceDeclaration | undefined,
) {
  return (
    declaration !== undefined &&
    !declaration.cannot.some(
      (limit) => limit.feature === "binaries" || limit.feature === "commands",
    )
  )
}

function managerComputerRunnerRules(
  input: Parameters<HostProcessLaunchWrapper>[0],
): HostSandboxRules {
  const { sandbox, confinement } = input
  return {
    profile: "sandboxed",
    taskFolder: sandbox.taskFolder,
    readViews: [],
    sharedWritePaths: [...confinement.writePaths],
    network: "denied",
    modelEndpointPort: confinement.modelEndpointPort,
    localHttpPorts: confinement.localHttpPorts,
    outboundEndpoints: confinement.outboundEndpoints,
    socketPaths: [],
    executablePaths: [
      ...new Set([...confinement.executablePaths, ...confinement.readPaths]),
    ],
    mcpServerPaths: [...confinement.mcpServerReadPaths],
  }
}

const managerComputerSandbox =
  (
    runtimeExecutable: Pick<
      RuntimeExecutableApi,
      "identity" | "environmentProjection" | "internalSpawnSpec"
    >,
  ): HostProcessLaunchWrapper =>
  (input) =>
    hostSandboxPrefix(
      managerComputerRunnerRules(input),
      runtimeExecutable,
      Effect.succeed(input.execServer),
    ).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
      Effect.mapError((cause) =>
        placeError({
          code: "launch_failed",
          message: `The sandbox around this Task's runner on its manager computer could not be built: ${cause.message}`,
          cause,
        }),
      ),
    )

export function managerComputerRunnerProvider(input: {
  readonly runtimeExecutable: Pick<
    RuntimeExecutableApi,
    | "identity"
    | "kernelConfinementAvailable"
    | "internalSpawnSpec"
    | "environmentProjection"
    | "confinementReadPaths"
  >
  readonly execServers: HostExecServers["Service"]
  readonly computer: ComputerIdentityRef
}) {
  return Effect.gen(function* () {
    return yield* hostProcessEnvironmentProvider({
      providerId: MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
      pluginDigest: yield* hostProcessFingerprint({
        provider: MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
        profile: MANAGER_COMPUTER_RUNNER_PROFILE_KEY,
      }),
      trust: "built_in",
      runtimeExecutable: input.runtimeExecutable,
      execServers: input.execServers,
      computer: input.computer,
      wrapLaunch: managerComputerSandbox(input.runtimeExecutable),
      profiles: hostSandboxAvailable(input.runtimeExecutable).pipe(
        Effect.flatMap((confined) =>
          confined
            ? hostProcessSandboxProfile({
                providerId: MANAGER_COMPUTER_RUNNER_PROVIDER_ID,
                profileKey: MANAGER_COMPUTER_RUNNER_PROFILE_KEY,
                place: null,
                networkDenied: true,
              }).pipe(Effect.map((profile) => [profile]))
            : Effect.succeed([]),
        ),
        Effect.provide(NodeFileSystem.layer),
      ),
    })
  })
}
