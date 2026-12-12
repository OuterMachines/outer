import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { LeadOwnerSchema } from "@outer/gate/contracts/lead"
import { Schema } from "effect"

export const LEAD_CHANNEL_PATH = "/gateway/v1/lead/channel"
export const LEAD_CHANNEL_TICKET_BYTES = 16
export const LEAD_CHANNEL_TOKEN_BYTES = 16
export const LEAD_CHANNEL_HELLO_WITHIN_MILLIS = 5_000
export const LEAD_CHANNEL_JOIN_WITHIN_MILLIS = 10_000
export const LEAD_CHANNEL_RESUME_WITHIN_MILLIS = 60_000
export const LEAD_CHANNEL_PING_EVERY_MILLIS = 10_000
export const LEAD_CHANNEL_SILENT_AFTER_MILLIS = 30_000
export const LEAD_CHANNEL_MESSAGE_BYTES = 65_536
export const LEAD_CHANNEL_WINDOW_BYTES = 2_097_152
export const LEAD_CHANNELS_PER_COMPUTER = 64
export const LEAD_PORT_CHANNELS_EACH_WAY = 48
export const LEAD_PORT_CHANNELS_PER_COMPUTER = 2 * LEAD_PORT_CHANNELS_EACH_WAY

export const LEAD_CHANNEL_STREAM_VERSION = 1

export const LEAD_CHANNEL_HELLO = 0x01
export const LEAD_CHANNEL_RESUME = 0x02
export const LEAD_CHANNEL_WELCOME = 0x81
export const LEAD_CHANNEL_REJECT = 0x82

export const LEAD_CHANNEL_REJECTS = {
  unknown: 0x01,
  taken: 0x02,
  unavailable: 0x03,
  malformed: 0x05,
  version: 0x07,
} as const
export type LeadChannelReject = keyof typeof LEAD_CHANNEL_REJECTS

export const LEAD_CHANNEL_DATA = 0x10
export const LEAD_CHANNEL_ACK = 0x11
export const LEAD_CHANNEL_SYNC = 0x12
export const LEAD_CHANNEL_END = 0x13
export const LEAD_CHANNEL_PING = 0x14

export const LEAD_CHANNEL_CLOSE = {
  ended: { code: 1000, reason: "channel ended" },
  silent: { code: 1001, reason: "keepalive timeout" },
  protocol: { code: 1002, reason: "protocol error" },
  window: { code: 1008, reason: "window exceeded" },
  resume: { code: 4100, reason: "other side dropped; resume" },
  gone: { code: 4101, reason: "channel ended" },
  stopping: { code: 4102, reason: "lead stopping" },
} as const

export const LeadChannelIdSchema = Schema.String.check(
  Schema.isPattern(/^ch_[A-Za-z0-9_-]{22}$/u),
)

export const LeadChannelTicketSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{22}$/u),
).annotate({
  description:
    "A one-time ticket of 16 bytes as 22 base64url characters. It opens one leg of one channel once, within 10 seconds, and only on a data connection made by the computer it was issued to.",
})

export const LeadChannelOfferSchema = Schema.Literals([
  "places",
  "services",
  "content",
  "history",
]).annotate({
  description:
    "A service a computer offers through its lead and names in its status: places carries the place operations to every place this computer hosts (calls, output, copies, ports, terminals, app places and VMs) and the notices a place sends back to the computer its Task thinks on; services carries what this computer does for another computer of the same person, named in its services part (setup, network options, device pairing, transcription, a place's administrator password, a VM rebuild, storage measured now, call media and the password check), so a password or setup secret crosses only inside a channel; content puts content at the lead and gets it from the lead or from a computer that holds it, by address, in binary; history sends consecutive older feed entries between the owner's computers for verification against the lead's chain digest. Only the lead supplies snapshots.",
})
export type LeadChannelOffer = Schema.Schema.Type<typeof LeadChannelOfferSchema>

export const LeadChannelStreamLimitsSchema = Schema.Struct({
  probes: Schema.optionalKey(Schema.Boolean),
  migration: Schema.optionalKey(Schema.Boolean),
  receiveWindowBytes: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(LEAD_CHANNEL_MESSAGE_BYTES)),
  ),
  maxMessageBytes: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ),
})

export const LeadDirectSchema = Schema.Struct({
  version: Schema.Literal(1),
  dialer: ComputerIdSchema,
  use: Schema.Literals(["calls", "port"]),
  reverse: Schema.Boolean,
  only: Schema.Boolean,
  stream: Schema.optionalKey(LeadChannelStreamLimitsSchema),
})
export type LeadDirect = typeof LeadDirectSchema.Type

export const LeadChannelInviteSchema = Schema.Struct({
  channel: LeadChannelIdSchema,
  ticket: LeadChannelTicketSchema,
  from: ComputerIdSchema,
  direct: Schema.optionalKey(LeadDirectSchema),
  reverse: Schema.optionalKey(Schema.Literal(true)),
  resume: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ),
  offer: LeadChannelOfferSchema,
}).annotate({
  identifier: "LeadChannelInvite",
  description:
    "The lead telling a computer, over that computer's own connection to it, that another computer of the owner opened a channel to one of its offers: the computer dials the lead's channel path and says hello with the ticket within 10 seconds.",
})
export type LeadChannelInvite = Schema.Schema.Type<
  typeof LeadChannelInviteSchema
>

export const LEAD_CHANNEL_HELLO_DOMAIN = "outer-lead-channel-hello-v2"

export const LEAD_CHANNEL_SUITE = "outer-channel-x25519-aes256gcm-v2"

export const LEAD_CHANNEL_SEAL_TAG_BYTES = 16

export const LeadChannelPeerHelloSchema = Schema.Struct({
  channel: LeadChannelIdSchema,
  computer: ComputerIdSchema,
  peer: ComputerIdSchema,
  owner: LeadOwnerSchema,
  protocol: Schema.Struct({
    oldest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    newest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  }),
  offer: LeadChannelOfferSchema,
  opener: ComputerIdSchema,
  suite: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  ephemeral: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  nonce: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/u)),
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  signature: Schema.Struct({
    keyId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    signature: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(512),
    ),
  }),
}).annotate({
  description:
    "The first message each end of a channel sends inside it, after the lead joined them: who it is, whom it meant to reach, for which owner, which service was opened and by which of the two, the peer protocols it speaks, the suite that seals the channel, a fresh X25519 public key and a fresh nonce for it, and at, its own clock in milliseconds since 1970 as it sends the hello, signed with its computer key over all of them and the channel id. The other end checks the signature against the owner's computers it knows, so it trusts the lead to join the channel and not to say who is on it, and both use the newest peer protocol they share. Each end learns from at how far the other's clock is ahead of its own, less the hello's transit, and judges a time the other stamped by its own clock with that offset. Under outer-channel-x25519-aes256gcm-v2 every later message is sealed with AES-256-GCM under a key for its direction, derived with HKDF-SHA256 from the two fresh keys' X25519 secret, the channel id, the service, the opener, both computers, both fresh keys and both nonces, with a nonce counting that direction's messages, so the lead reads none of them. The first sealed byte is the message's kind: a frame, the end, after which the sender sends nothing more and everything it sent arrived, or an abort, after which the sender sends nothing more and what it sent is incomplete, so the reader fails.",
})
export type LeadChannelPeerHello = Schema.Schema.Type<
  typeof LeadChannelPeerHelloSchema
>
