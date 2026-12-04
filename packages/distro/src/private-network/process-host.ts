import { Context, Effect, Scope } from "effect"
import { makeRuntimeExecutableEnvironmentProjection } from "@outer/process-environment"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { PrivateNetworkError } from "@outer/services/private-network"
import * as BunServices from "@outer/utils/bun-services"

export class PrivateNetworkProcessHost extends Context.Service<
  PrivateNetworkProcessHost,
  {
    readonly spawn: (
      executable: string,
      args: ReadonlyArray<string>,
    ) => Effect.Effect<void, PrivateNetworkError, Scope.Scope>
  }
>()("@outer/distro/PrivateNetworkProcessHost") {}

export const spawnPrivateNetworkProcess = (
  executable: string,
  args: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const environmentProjection =
      yield* makeRuntimeExecutableEnvironmentProjection({
        projectionClass: "sidecar",
      })
    yield* spawnProjectedCommand(
      makeProjectedCommand(executable, args, {
        environmentProjection,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        forceKillAfter: "5 seconds",
      }),
    )
  }).pipe(
    Effect.provide(BunServices.layer),
    Effect.mapError(
      () =>
        new PrivateNetworkError({
          code: "transport",
          message: "The private network helper could not start.",
        }),
    ),
  )
