import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import {
  ServedPortRefSchema,
  ServedPortViewSchema,
} from "@outer/gate/contracts/served-port"

export const SERVED_PORT_PEER_PATH = "/gateway/v1/computers/served-ports"
export const SERVED_PORT_PEER_SCHEMA_VERSION = "served-port-peer.v1"

export const ServedPortPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SERVED_PORT_PEER_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  ref: ServedPortRefSchema,
  via: Schema.NullOr(Schema.String).annotate({
    description:
      "The host the asking computer last reached this computer at, so a web page's one-use link is on an address it reaches; null when it does not know one.",
  }),
}).annotate({
  identifier: "ServedPortPeerRequest",
  description:
    "Another of the person's computers asks the computer a Task thinks on what one of the Task's open ports is for a reader on another device: its tailnet address where its Tailscale device serves the port, otherwise for a web page a one-use link at the address the asking computer reaches it on, otherwise open with why it cannot be opened from elsewhere; closed with its reason.",
})
export type ServedPortPeerRequest = typeof ServedPortPeerRequestSchema.Type

export const ServedPortPeerReplySchema = ServedPortViewSchema
