import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Context, Deferred, Effect, type Scope } from "effect"
import type { GatewayFrontListener } from "#http/entrance.js"

export type GatewayMainListener = {
  readonly host: string
  readonly port: number
}

export type GatewayFrontDoorOpened = {
  readonly port: number | undefined
  readonly close: Effect.Effect<void>
}

type GatewayFrontDoorOpener = {
  readonly main: GatewayMainListener
  readonly open: (
    listener: GatewayFrontListener,
  ) => Effect.Effect<GatewayFrontDoorOpened, GatewayUnknownValue>
}

export type GatewayFrontDoorApi = {
  readonly main: Effect.Effect<GatewayMainListener>
  readonly open: (
    listener: GatewayFrontListener,
  ) => Effect.Effect<
    { readonly port: number | undefined },
    GatewayUnknownValue,
    Scope.Scope
  >
  readonly install: (
    opener: GatewayFrontDoorOpener,
  ) => Effect.Effect<Effect.Effect<void>>
}

function makeGatewayFrontDoor(): GatewayFrontDoorApi {
  let installed = Deferred.makeUnsafe<GatewayFrontDoorOpener>()
  const current = Effect.suspend(() => Deferred.await(installed))
  return {
    main: Effect.map(current, (opener) => opener.main),
    open: (listener) =>
      Effect.gen(function* () {
        const opener = yield* current
        const opened = yield* Effect.acquireRelease(
          opener.open(listener),
          (entrance) => entrance.close,
        )
        return { port: opened.port }
      }),
    install: (opener) =>
      Effect.gen(function* () {
        const held = installed
        yield* Deferred.succeed(held, opener)
        return Effect.sync(() => {
          if (installed === held)
            installed = Deferred.makeUnsafe<GatewayFrontDoorOpener>()
        })
      }),
  }
}

export const GatewayFrontDoor = Context.Reference<GatewayFrontDoorApi>(
  "@outer/gate/GatewayFrontDoor",
  { defaultValue: makeGatewayFrontDoor },
)
