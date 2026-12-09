import { userInfo } from "node:os"
import type { OwnerOsAccountRecord } from "@outer/services/execution-host"
import { Config, Context, Data, Effect, Layer, Option } from "effect"

export class OwnerOsAccountResolutionError extends Data.TaggedError(
  "OwnerOsAccountResolutionError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type OwnerOsAccountResolverApi = {
  readonly current: () => Effect.Effect<
    OwnerOsAccountRecord,
    OwnerOsAccountResolutionError
  >
}

export class OwnerOsAccountResolver extends Context.Service<
  OwnerOsAccountResolver,
  OwnerOsAccountResolverApi
>()("@outer/distro/OwnerOsAccountResolver") {}

export const ownerOsAccountResolverLayer = Layer.succeed(
  OwnerOsAccountResolver,
  OwnerOsAccountResolver.of({
    current: () =>
      Effect.gen(function* () {
        const current = yield* Effect.try({
          try: () => userInfo(),
          catch: (cause) =>
            new OwnerOsAccountResolutionError({
              message: "The owner-local OS account could not be resolved.",
              cause,
            }),
        })
        const configuredHome = yield* Config.option(
          Config.NonEmptyString("HOME"),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new OwnerOsAccountResolutionError({
                message: "The owner-local home directory could not be read.",
                cause,
              }),
          ),
        )
        return {
          username: current.username,
          uid: current.uid,
          gid: current.gid,
          homeDirectory: Option.getOrElse(
            Option.filter(configuredHome, (home) => home.trim() !== ""),
            () => current.homedir,
          ).trim(),
          loginShell: current.shell?.trim() ?? "",
        }
      }),
  }),
)
