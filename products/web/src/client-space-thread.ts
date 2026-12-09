import type { ClientGatewayFetch } from "@outer/client/gateway-request"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { type SpaceThreadLiveSource } from "@outer/client/space-thread-data"
import {
  makeSpaceThreadGatewayCommand,
  makeSpaceThreadLayer,
  type SpaceThreadCommand,
  type SpaceThreadResult,
} from "@outer/client/space-thread-gateway"
import { Effect, Schema } from "effect"

export const makeWebSpaceThread = (input: {
  readonly request: ClientGatewayFetch
  readonly live: SpaceThreadLiveSource
  readonly gatewayUrl: (path: string) => string
}) => {
  let changesSeen = 0
  let settingsChangesSeen = 0
  let disconnected = false
  let countingChanges = false
  const countChanges = () => {
    if (countingChanges) return
    countingChanges = true
    input.live.open((signal) => {
      changesSeen += 1
      if (
        signal.kind === "catalog" ||
        signal.kind === "places" ||
        signal.kind === "settings" ||
        (signal.kind === "connection" && signal.connected && disconnected)
      )
        settingsChangesSeen += 1
      if (signal.kind === "connection") disconnected = !signal.connected
    })
  }
  const command = makeSpaceThreadGatewayCommand({
    sourceId: "outer-web",
    request: input.request,
    changesSeen: () => changesSeen,
    settingsChangesSeen: () => settingsChangesSeen,
    gatewayUrl: input.gatewayUrl,
  })
  const readExecutionSettings = (space: string, models?: "all") => {
    countChanges()
    return Effect.runPromise(
      Schema.decodeUnknownEffect(OuterNameSchema)(space).pipe(
        Effect.flatMap((name) =>
          command({
            kind: "read_execution_settings",
            space: name,
            ...(models === undefined ? {} : { models }),
          }),
        ),
        Effect.flatMap((result) =>
          result.kind === "setup"
            ? Effect.succeed(result.setup)
            : Effect.fail(result),
        ),
      ),
    )
  }
  const layer = makeSpaceThreadLayer(
    (value: SpaceThreadCommand): Promise<SpaceThreadResult> => {
      countChanges()
      return Effect.runPromise(command(value))
    },
    {
      open: (onSignal) => {
        countChanges()
        return input.live.open(onSignal)
      },
    },
  )
  return { layer, readExecutionSettings, prefetch: command.prefetch }
}
