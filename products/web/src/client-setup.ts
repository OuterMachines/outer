import type {
  ClientGatewayFetch,
  SocketReads,
} from "@outer/client/gateway-request"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import {
  makeSetupGatewayCommand,
  makeSetupLayer,
  type SetupCommand,
  type SetupLiveSource,
  type SetupResult,
} from "@outer/client/setup-data"
import { Effect } from "effect"

export const makeWebSetupLayer = (input: {
  readonly request: ClientGatewayFetch
  readonly live: SetupLiveSource
  readonly mainHere: boolean
  readonly readExecutionSettings: (
    space: string,
    models?: "all",
  ) => Promise<SpaceExecutionSetup>
}) => {
  const command = makeSetupGatewayCommand({
    request: input.request,
    mainHere: input.mainHere,
    readExecutionSettings: input.readExecutionSettings,
  })
  return makeSetupLayer(
    (value: SetupCommand): Promise<SetupResult> =>
      Effect.runPromise(command(value)),
    input.live,
  )
}

type RuntimeSocketConnection = {
  readonly isConnected: () => boolean
  readonly lastEventAt: () => number | null
  readonly subscribeState: (listener: () => void) => () => void
}

export const runtimeSocketReconnects =
  (connection: RuntimeSocketConnection) => (listener: () => void) => {
    let connected = connection.isConnected()
    let wasConnected = connected || connection.lastEventAt() !== null
    return connection.subscribeState(() => {
      const next = connection.isConnected()
      if (next && !connected && wasConnected) listener()
      wasConnected ||= next
      connected = next
    })
  }

export const runtimeSocketChanges = (
  runtime: {
    readonly subscribe: SetupLiveSource["subscribe"]
    readonly connection: RuntimeSocketConnection
  },
  reads: SocketReads,
): SetupLiveSource => ({
  subscribe: (listener) => runtime.subscribe(listener),
  position: reads.position,
  subscribeReads: reads.subscribeReads,
  subscribeResumed: (listener) => {
    const releaseState = runtimeSocketReconnects(runtime.connection)(listener)
    const focused = () => listener()
    window.addEventListener("focus", focused)
    return () => {
      releaseState()
      window.removeEventListener("focus", focused)
    }
  },
})
