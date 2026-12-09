import {
  LEAD_CHANNEL_ACK,
  LEAD_CHANNEL_CLOSE,
  LEAD_CHANNEL_DATA,
  LEAD_CHANNEL_END,
  LEAD_CHANNEL_HELLO,
  LEAD_CHANNEL_HELLO_DOMAIN,
  LEAD_CHANNEL_PATH,
  LEAD_CHANNEL_PING,
  LEAD_CHANNEL_REJECT,
  LEAD_CHANNEL_REJECTS,
  LEAD_CHANNEL_RESUME,
  LEAD_CHANNEL_STREAM_VERSION,
  LEAD_CHANNEL_SUITE,
  LEAD_CHANNEL_SYNC,
  LEAD_CHANNEL_WELCOME,
  LeadChannelInviteSchema,
  LeadChannelPeerHelloSchema,
} from "@outer/gate/contracts/lead-channel"
import {
  LEAD_CONNECTION_CLOSE,
  LEAD_CONNECTION_PATH,
  LeadConnectionClientFrameSchema,
  LeadConnectionGotSchema,
  LeadConnectionPutSchema,
  LeadConnectionServerFrameSchema,
  LeadConnectionTailAnswerSchema,
  LeadConnectionTailSchema,
} from "@outer/gate/contracts/lead-connection"
import type { LeadConnectionMessage } from "@outer/gate/contracts/lead-connection-wire"
import {
  LeadAppendAnswerSchema,
  LeadAppendSchema,
  LeadBackfillAnswerSchema,
  LeadBackfillSchema,
  LeadGetAnswerSchema,
  LeadGetSchema,
  LeadHelloAnswerSchema,
  LeadHelloSchema,
  LeadOpenAnswerSchema,
  LeadOpenSchema,
  LeadPutAnswerSchema,
  LeadReadAnswerSchema,
  LeadReadSchema,
  LeadWatchFrameSchema,
  LeadWatchSchema,
  LeadWriteAnswerSchema,
  LeadWriteRequestSchema,
} from "@outer/gate/contracts/lead-verbs"
import { Schema } from "effect"

type LeadWireSides = {
  readonly request: Schema.Top
  readonly response: Schema.Top
}

export const LEAD_VERB_SCHEMAS = {
  hello: { request: LeadHelloSchema, response: LeadHelloAnswerSchema },
  append: { request: LeadAppendSchema, response: LeadAppendAnswerSchema },
  write: { request: LeadWriteRequestSchema, response: LeadWriteAnswerSchema },
  read: { request: LeadReadSchema, response: LeadReadAnswerSchema },
  watch: { request: LeadWatchSchema, response: LeadWatchFrameSchema },
  backfill: { request: LeadBackfillSchema, response: LeadBackfillAnswerSchema },
  put: { request: LeadConnectionPutSchema, response: LeadPutAnswerSchema },
  get: {
    request: LeadGetSchema,
    response: Schema.Union([LeadConnectionGotSchema, LeadGetAnswerSchema]),
  },
  open: { request: LeadOpenSchema, response: LeadOpenAnswerSchema },
  tail: {
    request: LeadConnectionTailSchema,
    response: LeadConnectionTailAnswerSchema,
  },
} as const satisfies Record<LeadConnectionMessage, LeadWireSides>

export const LEAD_FRAME_SCHEMAS = {
  "socket.client": LeadConnectionClientFrameSchema,
  "socket.server": LeadConnectionServerFrameSchema,
  "channel.invite": LeadChannelInviteSchema,
  "channel.hello": LeadChannelPeerHelloSchema,
} as const satisfies Record<string, Schema.Top>

export const LEAD_FRAME_SIGNED = {
  "socket.client": [],
  "socket.server": [],
  "channel.invite": [],
  "channel.hello": [[]],
} as const satisfies Record<
  keyof typeof LEAD_FRAME_SCHEMAS,
  ReadonlyArray<ReadonlyArray<string>>
>

export const LEAD_WIRE_CONSTANTS = {
  connectionPath: LEAD_CONNECTION_PATH,
  connectionClose: LEAD_CONNECTION_CLOSE,
  channelPath: LEAD_CHANNEL_PATH,
  channelStreamVersion: LEAD_CHANNEL_STREAM_VERSION,
  channelFrames: {
    hello: LEAD_CHANNEL_HELLO,
    resume: LEAD_CHANNEL_RESUME,
    welcome: LEAD_CHANNEL_WELCOME,
    reject: LEAD_CHANNEL_REJECT,
    data: LEAD_CHANNEL_DATA,
    ack: LEAD_CHANNEL_ACK,
    sync: LEAD_CHANNEL_SYNC,
    end: LEAD_CHANNEL_END,
    ping: LEAD_CHANNEL_PING,
  },
  channelRejects: LEAD_CHANNEL_REJECTS,
  channelClose: LEAD_CHANNEL_CLOSE,
  channelHelloDomain: LEAD_CHANNEL_HELLO_DOMAIN,
  channelSuite: LEAD_CHANNEL_SUITE,
} as const
