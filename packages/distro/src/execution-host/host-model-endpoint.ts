import {
  type ModelEndpointListener,
  startModelEndpointListener,
} from "@outer/invocation-runtime/host/model-transport-endpoint"
import type { PlaceProfile } from "@outer/services/place"
import { Effect } from "effect"

export function servesModelEndpointForNetworkDeniedCell(input: {
  readonly hostProcess: boolean
  readonly profile: Pick<PlaceProfile, "confinementClass" | "claims">
  readonly capabilities:
    | {
        readonly processorExecution?:
          | { readonly harnessId?: string | undefined }
          | undefined
        readonly llmHarnesses?: ReadonlyArray<unknown> | undefined
      }
    | undefined
}) {
  return (
    input.hostProcess &&
    input.profile.confinementClass === "kernel_confined" &&
    input.profile.claims.network.direct === "denied" &&
    (input.capabilities?.processorExecution?.harnessId !== undefined ||
      (input.capabilities?.llmHarnesses?.length ?? 0) > 0)
  )
}

type HeldHostModelEndpoint = {
  readonly listener: ModelEndpointListener
  readonly launches: Map<string, number>
  readonly instance: boolean
}

const openHostModelEndpoints = new Map<number, HeldHostModelEndpoint>()

export function hostModelEndpointOfLaunch(input: {
  readonly port: number | undefined
  readonly launch: string
}) {
  const held =
    input.port === undefined
      ? undefined
      : openHostModelEndpoints.get(input.port)
  return (held?.launches.get(input.launch) ?? 0) > 0
    ? held?.listener
    : undefined
}

function closeHostModelEndpoint(listener: ModelEndpointListener) {
  return Effect.promise(async () => {
    if (openHostModelEndpoints.get(listener.port)?.listener === listener)
      openHostModelEndpoints.delete(listener.port)
    listener.routes.clear()
    await listener.stop()
  })
}

function heldOf(listener: ModelEndpointListener, instance: boolean) {
  const current = openHostModelEndpoints.get(listener.port)
  if (current?.listener === listener) return current
  const held = { listener, launches: new Map<string, number>(), instance }
  openHostModelEndpoints.set(listener.port, held)
  return held
}

export function holdHostModelEndpoint(
  listener: ModelEndpointListener,
  launch: string,
) {
  const held = heldOf(listener, false)
  held.launches.set(launch, (held.launches.get(launch) ?? 0) + 1)
  let released = false
  return {
    port: listener.port,
    close: Effect.suspend(() => {
      if (released) return Effect.void
      released = true
      const holders = (held.launches.get(launch) ?? 1) - 1
      if (holders > 0) held.launches.set(launch, holders)
      else held.launches.delete(launch)
      return held.instance || held.launches.size > 0
        ? Effect.void
        : closeHostModelEndpoint(listener)
    }),
  }
}

export function openInstanceModelEndpoint() {
  return Effect.acquireRelease(
    startModelEndpointListener.pipe(
      Effect.map((listener) => {
        heldOf(listener, true)
        return listener
      }),
    ),
    closeHostModelEndpoint,
  )
}
