import type { McpRuntimePackResult } from "@outer/gate/contracts/mcp"
import { Clock, Effect, Exit, Scope } from "effect"
import { RuntimePackAcquisitionPatience } from "#outer/runtime-packs/acquisition"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"

const LOCATE_TIMEOUT = "5 minutes"

type PluginRuntimePackScope = {
  readonly pluginId: string
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly spaceId: string
  readonly operationId: string
}

type PluginRuntimePackRequest = {
  readonly packId: string
  readonly entrypoint: string
}

const heldDuring =
  (use: Scope.Scope) =>
  <A, E, R>(located: Effect.Effect<A, E, R>) =>
    Effect.uninterruptibleMask((restore) =>
      Scope.fork(use).pipe(
        Effect.flatMap((held) =>
          restore(located).pipe(
            Scope.provide(held),
            Effect.onError((cause) => Scope.close(held, Exit.failCause(cause))),
          ),
        ),
      ),
    )

export const capturePluginRuntimePackLocator = Effect.gen(function* () {
  const authority = yield* RuntimePackOperationAuthority
  const localComputer = yield* LocalComputerIdentity
  const locate = (
    scope: PluginRuntimePackScope,
    request: PluginRuntimePackRequest,
    use: Scope.Scope,
  ) =>
    Effect.gen(function* () {
      const requirement = scope.sources
        .find((source) => source.pluginId === scope.pluginId)
        ?.runtimePacks?.find(
          (candidate) =>
            candidate.packId === request.packId &&
            candidate.entrypoint === request.entrypoint,
        )
      if (requirement === undefined)
        return yield* Effect.fail(
          new Error(
            `Plugin "${scope.pluginId}" does not declare runtime pack ${request.packId} with entrypoint ${request.entrypoint}.`,
          ),
        )
      const { computerId } = yield* localComputer.current()
      const locatedAt = yield* Clock.currentTimeNanos
      const lease = yield* Effect.acquireRelease(
        authority
          .open({
            owner: {
              operationKind: "host",
              operationId: `${scope.operationId}.${request.packId}.${request.entrypoint}.${locatedAt}`,
              spaceId: scope.spaceId,
            },
            selectedComputerId: computerId,
            requirements: [requirement],
            environment: yield* runtimePackHostEnvironment,
            trigger: "operation-admission",
          })
          .pipe(
            Effect.provideService(
              RuntimePackAcquisitionPatience,
              "until-retry",
            ),
            Effect.mapError((cause) =>
              cause.code === "acquiring"
                ? new Error(
                    `The download for ${request.packId} was interrupted. Outer is retrying in the background. Try this tool again later.`,
                  )
                : cause,
            ),
          ),
        (opened) => opened.release.pipe(Effect.ignore),
      )
      const member = lease.members.find(
        (candidate) =>
          candidate.packId === request.packId &&
          candidate.entrypoint === request.entrypoint,
      )
      if (member === undefined || lease.selectedComputerId !== computerId)
        return yield* Effect.fail(
          new Error(
            `Runtime pack ${request.packId} was not admitted on this computer.`,
          ),
        )
      const launch = yield* Effect.acquireRelease(
        lease.redeem({
          grantRef: member.grantRef,
          redemptionId: `plugin-pack:${scope.operationId}:${member.grantRef}:${locatedAt}`,
        }),
        (redeemed) => redeemed.release.pipe(Effect.ignore),
      )
      const location: McpRuntimePackResult = {
        path: launch.command,
        version: member.version,
        readPaths: launch.readPaths ?? [launch.command],
      }
      return location
    }).pipe(
      heldDuring(use),
      Effect.timeoutOrElse({
        duration: LOCATE_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new Error(
              `Runtime pack ${request.packId} was not ready within ${LOCATE_TIMEOUT}.`,
            ),
          ),
      }),
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(String(cause)),
      ),
    )
  return locate
})

export type PluginRuntimePackLocator = Effect.Success<
  typeof capturePluginRuntimePackLocator
>
