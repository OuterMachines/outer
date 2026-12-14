import type { Effect, Schema } from "effect"
import type { GatewayUnknownValue } from "@outer/gate"
import {
  encodePeerMessage,
  type PeerWireMessage,
  type PeerWireType,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"

export function encodePeerReply<N extends PeerWireMessage>(
  name: N,
  reply: PeerWireType<N>,
  headers: Readonly<Record<string, string | undefined>>,
): Effect.Effect<GatewayUnknownValue, Schema.SchemaError> {
  return encodePeerMessage(name)(reply, askedPeerProtocol(headers))
}

export function peerReplyForOlder(
  name: PeerWireMessage,
  reply: GatewayUnknownValue,
  headers: Readonly<Record<string, string | undefined>>,
) {
  return peerWireForOlder(name, askedPeerProtocol(headers), reply)
}
