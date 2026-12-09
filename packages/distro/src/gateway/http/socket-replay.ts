import { GatewayEventBus, type RuntimeEventEnvelope } from "@outer/gate"
import { Effect, Schema } from "effect"
import { appSocketChannelOutboundReplayDeliveries } from "#outer/gateway/http/app-socket-outbound"
import { OuterChannelRepository } from "#outer/runtime/channel-repository"

const SOCKET_REPLAY_SOURCE = "gateway_socket_replay"

function replayEnvelope(input: {
  readonly event: RuntimeEventEnvelope
  readonly requestId: string
}): RuntimeEventEnvelope {
  return {
    ...input.event,
    eventId: `event:${crypto.randomUUID()}`,
    occurredAt: new Date().toISOString(),
    source: SOCKET_REPLAY_SOURCE,
    requestId: input.requestId,
  }
}

function isAppTerminalEvent(event: RuntimeEventEnvelope): boolean {
  return (
    event.type === "runtime.app_event.completed" ||
    event.type === "runtime.app_event.failed"
  )
}

function isAppLifecycleEvent(event: RuntimeEventEnvelope): boolean {
  return (
    event.type === "runtime.app_event.claimed" ||
    isAppTerminalEvent(event) ||
    event.type === "runtime.app_ingress.completed"
  )
}

export function eventIngressEventId(event: RuntimeEventEnvelope) {
  const properties = Schema.decodeUnknownOption(
    Schema.Struct({ ingressEventId: Schema.String }),
  )(event.properties)
  const ingressEventId =
    properties._tag === "Some" ? properties.value.ingressEventId.trim() : ""
  return ingressEventId || null
}

export function replayAppEvents(input: {
  readonly personId: string
  readonly connectionId: string
  readonly ingressEventId: string | null
  readonly requestId: string
}) {
  return Effect.gen(function* () {
    const own = (yield* (yield* GatewayEventBus).replay({
      personId: input.personId,
    })).filter(
      (event) =>
        event.personId === input.personId &&
        event.connectionId === input.connectionId,
    )
    if (input.ingressEventId === null) return own
    return own
      .filter(
        (event) =>
          eventIngressEventId(event) === input.ingressEventId &&
          isAppLifecycleEvent(event),
      )
      .map((event) => replayEnvelope({ event, requestId: input.requestId }))
  })
}

export function replayChannelOutbound(input: {
  readonly personId: string
  readonly connectionId: string
}) {
  return Effect.gen(function* () {
    const events = yield* (yield* GatewayEventBus).replay({
      personId: input.personId,
    })
    const acked =
      yield* (yield* OuterChannelRepository).listChannelOutboundAcks(input)
    return appSocketChannelOutboundReplayDeliveries({
      events,
      personId: input.personId,
      connectionId: input.connectionId,
      ackedOutboundIds: new Set(acked.map((ack) => ack.outboundId)),
    })
  })
}
