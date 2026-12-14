import { RecipientPublicKeySchema } from "@outer/gate/contracts/recipient-envelope"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import {
  ComputerIdSchema,
  ComputerIdentitySchema,
} from "@outer/gate/contracts/computer-identity"
import {
  LeadContentAddressSchema,
  LeadCursorSchema,
  LeadRecordSchema,
  LeadRevisionSchema,
  LeadTermRefSchema,
  LeadWriteSchema,
} from "@outer/gate/contracts/lead"
import { LeadChannelInviteSchema } from "@outer/gate/contracts/lead-channel"
import {
  LeadHelloAnswerSchema,
  LeadHelloSchema,
  LeadRecordOutcomeSchema,
  LeadPutSchema,
  LeadWatchFrameSchema,
  LeadWriteAnswerSchema,
} from "@outer/gate/contracts/lead-verbs"
import { Schema } from "effect"

export const LEAD_CONNECTION_PATH = "/gateway/v1/lead/connection"
export const LEAD_CONNECTION_HELLO_WITHIN_MILLIS = 5_000
export const LEAD_CONNECTION_PING_EVERY_MILLIS = 10_000
export const LEAD_CONNECTION_SILENT_AFTER_MILLIS = 30_000
export const LEAD_CONNECTION_PROOF_EVERY_MILLIS = 150_000
export const LEAD_CONNECTION_MAX_MESSAGE_BYTES = 8_388_608
export const LEAD_CONNECTION_WINDOW_BYTES = 8_388_608
export const LEAD_CONNECTION_REQUESTS_AT_ONCE = 4
export const LEAD_CONNECTION_REQUESTS_WAITING = 64
export const LEAD_CONNECTION_REQUEST_WITHIN_MILLIS = 60_000
export const LEAD_CONNECTION_INBOUND_BYTES = 33_554_432
export const LEAD_CONNECTION_PART_CHARACTERS = 16_384
export const LEAD_CONNECTION_INBOUND_FRAMES =
  LEAD_CONNECTION_INBOUND_BYTES / LEAD_CONNECTION_PART_CHARACTERS
export const LEAD_CONNECTION_SLOWEST_BYTES_PER_SECOND = 8_192

export const LEAD_CONNECTION_CLOSE = {
  protocol: { code: 1002, reason: "protocol error" },
  silent: { code: 1001, reason: "keepalive timeout" },
  stopping: { code: 1001, reason: "lead stopping" },
  backlog: { code: 1008, reason: "request backlog exceeded" },
  tooLarge: { code: 1009, reason: "message too large" },
  proof: { code: 4401, reason: "computer proof expired" },
  refused: { code: 4409, reason: "hello refused" },
  removed: { code: 4403, reason: "computer removed" },
  stopped: { code: 4411, reason: "removed computer stopped" },
  sleeping: { code: 4410, reason: "computer going to sleep" },
} as const

const LeadRequestIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
)

export const LeadConnectionVerbSchema = Schema.Literals([
  "append",
  "write",
  "read",
  "watch",
  "backfill",
  "put",
  "get",
  "open",
  "tail",
]).annotate({
  description:
    "The verbs a computer calls over its connection to the lead. put and get carry content in pieces of at most LEAD_MAX_CHUNK_BYTES, their bytes as base64 in the JSON frame; open answers a ticket for a byte channel, whose bytes go over a data connection of their own at the lead's channel path. tail passes on, in order, the entries of a term the lead does not hold, and is used only for that.",
})

export const LEAD_MAX_TAIL_ITEMS = 1_024

export const LeadConnectionTailItemSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("record"), record: LeadRecordSchema }),
  Schema.Struct({ kind: Schema.Literal("write"), write: LeadWriteSchema }),
])

export const LEAD_TAIL_INLINE_CONTENT_BYTES = 262_144
export const LEAD_TAIL_INLINE_TOTAL_BYTES = 4_194_304
export const LEAD_MAX_TAIL_CONTENT = 4_096

const LeadTailIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
)

export const LeadConnectionTailSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lacks"),
    entries: Schema.Array(LeadTailIdSchema).check(
      Schema.isMaxLength(LEAD_MAX_TAIL_ITEMS),
    ),
    content: Schema.Array(LeadContentAddressSchema).check(
      Schema.isMaxLength(LEAD_MAX_TAIL_CONTENT),
    ),
  }).annotate({
    description:
      "tail, asking first: the ids of a batch's entries and the content they name. The lead answers which of them it lacks; entries it holds are not sent.",
  }),
  Schema.Struct({
    kind: Schema.Literal("take"),
    items: Schema.Array(LeadConnectionTailItemSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(LEAD_MAX_TAIL_ITEMS),
    ),
    contents: Schema.optional(
      Schema.Array(
        Schema.Struct({
          address: LeadContentAddressSchema,
          bytes: Schema.String,
        }),
      ).check(Schema.isMaxLength(LEAD_MAX_TAIL_CONTENT)),
    ),
  }).annotate({
    description:
      "tail, taking: entries of a term the lead does not hold, records and object writes in their own order, and the content they name that the lead lacks, each at most LEAD_TAIL_INLINE_CONTENT_BYTES and together at most LEAD_TAIL_INLINE_TOTAL_BYTES, as base64. The lead keeps the content in one step and then takes the entries in that order with the same checks as append and write one at a time; larger content is put first.",
  }),
])
export type LeadConnectionTail = Schema.Schema.Type<
  typeof LeadConnectionTailSchema
>

export const LeadConnectionTailAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lacks"),
    entries: Schema.Array(LeadTailIdSchema),
    content: Schema.Array(LeadContentAddressSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("taken"),
    results: Schema.Array(
      Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("record"),
          outcome: LeadRecordOutcomeSchema,
        }),
        Schema.Struct({
          kind: Schema.Literal("write"),
          answer: LeadWriteAnswerSchema,
        }),
      ]),
    ),
    stopped: Schema.optional(
      Schema.Struct({ reason: Schema.String, message: Schema.String }),
    ),
  }),
]).annotate({
  description:
    "tail's answer: to lacks, the entries and content the lead lacks; to take, one result per item taken, in order, and stopped when the lead took no more of the items after the last result, saying why, so the computer sends the rest again.",
})
export type LeadConnectionTailAnswer = Schema.Schema.Type<
  typeof LeadConnectionTailAnswerSchema
>

export const LeadConnectionPutSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  bytes: Schema.String,
  for: LeadPutSchema.fields.for,
}).annotate({
  description:
    "put over the connection: the same request as the lead's put, its bytes as base64.",
})
export type LeadConnectionPut = Schema.Schema.Type<
  typeof LeadConnectionPutSchema
>

export const LeadConnectionGotSchema = Schema.Struct({
  outcome: Schema.Literal("content"),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  bytes: Schema.String,
}).annotate({
  description:
    "get's content answer over the connection, its bytes as base64; every other get answer is sent as the lead gives it.",
})
export type LeadConnectionGot = Schema.Schema.Type<
  typeof LeadConnectionGotSchema
>
export type LeadConnectionVerb = Schema.Schema.Type<
  typeof LeadConnectionVerbSchema
>

export const LeadConnectionClientFrameSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("hello"),
    hello: LeadHelloSchema,
  }).annotate({
    description:
      "The first frame, within 5 seconds of the socket opening: which owner's feed this connection is for, the lead protocols the computer speaks and how far it holds that feed. A connection says hello once.",
  }),
  Schema.Struct({
    type: Schema.Literal("request"),
    id: LeadRequestIdSchema,
    verb: LeadConnectionVerbSchema,
    payload: Schema.Unknown,
  }).annotate({
    description:
      "A call of one verb with that verb's request as payload. The id is the caller's and differs from every request still waiting for its response.",
  }),
  Schema.Struct({
    type: Schema.Literal("ack"),
    received: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }).annotate({
    description:
      "How many bytes of the lead's frames, counted as UTF-8 text from the welcome on, the computer has handled. The lead writes a frame only while what it wrote and what was handled differ by less than the window.",
  }),
  Schema.Struct({ type: Schema.Literal("ping") }),
  Schema.Struct({
    type: Schema.Literal("part"),
    text: Schema.String.check(
      Schema.isMaxLength(LEAD_CONNECTION_PART_CHARACTERS),
    ),
    last: Schema.Boolean,
  }).annotate({
    description:
      "One part of a frame that is longer than LEAD_CONNECTION_PART_CHARACTERS characters as JSON text: the frame's text is cut into parts of at most that many characters, sent in order with nothing of another long frame between them, and joined when the part marked last arrives. Pings, pongs and short frames may come between the parts. Each part counts as heard, so a slow link that keeps delivering parts is never closed as silent; a joined frame longer than the connection's maxMessageBytes closes the connection 1009.",
  }),
  Schema.Struct({
    type: Schema.Literal("proof"),
    authorization: Schema.String.check(Schema.isMaxLength(8192)),
  }).annotate({
    description:
      "A fresh computer proof for the same pairing, sent before the last one expires; the lead closes the connection when its last proof has expired.",
  }),
])
export type LeadConnectionClientFrame = Schema.Schema.Type<
  typeof LeadConnectionClientFrameSchema
>

export const LeadConnectionErrorCodeSchema = Schema.Literals([
  "invalid",
  "conflict",
  "too_large",
  "failed",
])

const LeadFollowedComputerSchema = Schema.Struct({
  identity: ComputerIdentitySchema,
  computerKey: Schema.Struct({
    keyId: GatewayNonEmptyStringSchema,
    publicKeyMultibase: GatewayNonEmptyStringSchema,
  }),
  recipientKey: RecipientPublicKeySchema,
  gatewayUrl: Schema.NullOr(Schema.String),
}).annotate({
  description:
    "The computer a not_lead refusal says this computer follows, as this computer is paired with it: its identity, keys and gateway address, so a computer that joined through this one can reach its lead.",
})

export const LeadConnectionServerFrameSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("welcome"),
    answer: LeadHelloAnswerSchema,
    followed: Schema.optionalKey(LeadFollowedComputerSchema),
    limits: Schema.Struct({
      maxMessageBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(65_536)),
      windowBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(65_536)),
      requestsWaiting: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)).annotate({
          description:
            "How many requests from this computer the lead holds at once, answering or waiting to answer; one more closes the connection 1008. A computer keeps at most half of it unanswered, since the lead counts a request until just after its answer is sent, and at most half of that for put and get, so content never takes every place; it waits for a place before it sends. A welcome without it means LEAD_CONNECTION_REQUESTS_WAITING.",
        }),
      ),
    }),
  }).annotate({
    description:
      "The lead's answer to the hello, always its first frame. A welcome fixes the one lead protocol of the connection, the newest both sides speak. A refusal is followed by the lead closing the socket, and its reasons are checked in this order: not_lead (this computer does not lead that owner; follows names the computer it follows, and followed describes it as this computer is paired with it), then removed (the person's members removed the caller: it stops on reading it, and the lead closes the socket 4403 rather than 4409), then not_served (the caller is not one of the owner's computers, or proved itself for another person), then protocol_unsupported (with the lead's range and which computer to update). A lead also closes a connection it serves 4403 once the person's members remove that computer.",
  }),
  Schema.Struct({
    type: Schema.Literal("response"),
    id: LeadRequestIdSchema,
    seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    payload: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(
      Schema.Struct({
        code: LeadConnectionErrorCodeSchema,
        message: Schema.String,
      }),
    ),
  }).annotate({
    description:
      "The answer to one request, with the seq of the last event the lead had queued for this connection when it started the request, or 0: events with a higher seq happened after it started.",
  }),
  Schema.Struct({
    type: Schema.Literal("event"),
    seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    payload: Schema.Struct({
      type: Schema.Literal("watch"),
      id: LeadRequestIdSchema,
      frame: LeadWatchFrameSchema,
    }),
  }).annotate({
    description:
      "An event, numbered from 1 on each connection with no gaps: here a frame of the watch the request id started.",
  }),
  Schema.Struct({ type: Schema.Literal("pong") }).annotate({
    description:
      "The answer to a ping, and sent by the lead on its own every 10 seconds, so a computer whose own frames wait on a slow link still hears the lead.",
  }),
  Schema.Struct({
    type: Schema.Literal("part"),
    text: Schema.String.check(
      Schema.isMaxLength(LEAD_CONNECTION_PART_CHARACTERS),
    ),
    last: Schema.Boolean,
  }).annotate({
    description:
      "One part of a frame that is longer than LEAD_CONNECTION_PART_CHARACTERS characters as JSON text: the frame's text is cut into parts of at most that many characters, sent in order with nothing of another long frame between them, and joined when the part marked last arrives. Pings, pongs and short frames may come between the parts. Each part counts as heard, so a slow link that keeps delivering parts is never closed as silent; a joined frame longer than the connection's maxMessageBytes closes the connection 1009.",
  }),
  Schema.Struct({
    type: Schema.Literal("channel"),
    invite: LeadChannelInviteSchema,
  }).annotate({
    description:
      "Another computer of the owner opened a byte channel to a service this computer offers: dial the lead's channel path and say hello with the invite's ticket. Sent at once, outside the window, and never numbered as an event.",
  }),
])
export type LeadConnectionServerFrame = Schema.Schema.Type<
  typeof LeadConnectionServerFrameSchema
>

export const LeadConnectionFrameTypeSchema = Schema.Struct({
  type: Schema.String,
})

export const LeadConnectionStateSchema = Schema.Literals([
  "leading",
  "undecided",
  "connecting",
  "following",
  "away",
])
export type LeadConnectionState = Schema.Schema.Type<
  typeof LeadConnectionStateSchema
>

const faultTasks = {
  tasks: Schema.Array(Schema.String),
  message: Schema.String,
}
export const LeadComputerSyncFaultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task_sync_stalled"),
    taskCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    since: Schema.String,
    ...faultTasks,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_checkpoint_mismatch"),
    taskCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    revision: LeadRevisionSchema,
    computer: Schema.String,
    ...faultTasks,
  }),
])
export type LeadComputerSyncFault = typeof LeadComputerSyncFaultSchema.Type

export const LeadComputerSyncCatchingUpSchema = Schema.Struct({
  taskCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  since: Schema.String,
}).annotate({
  description:
    "Open Tasks on this computer still catching up on feed history while sync is actively making progress.",
})
export type LeadComputerSyncCatchingUp =
  typeof LeadComputerSyncCatchingUpSchema.Type

const NonNegative = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

const LeadChannelViewSchema = Schema.Struct({
  peer: ComputerIdSchema,
  offer: Schema.String,
  transport: Schema.Literals(["direct", "relay", "reconnecting"]),
  route: Schema.String,
  sent: Schema.Number,
  received: Schema.Number,
  resumes: Schema.Number,
  latencyMs: Schema.NullOr(Schema.Number),
  channel: Schema.optional(Schema.String),
  generation: Schema.optional(NonNegative),
  traffic: Schema.optional(Schema.String),
  candidate: Schema.optional(Schema.String),
  rttMs: Schema.optional(NonNegative),
  jitterMs: Schema.optional(NonNegative),
  queueMs: Schema.optional(NonNegative),
  queuedBytes: Schema.optional(NonNegative),
  acknowledged: Schema.optional(NonNegative),
  goodputBps: Schema.optional(NonNegative),
  retransmitted: Schema.optional(NonNegative),
  stalls: Schema.optional(NonNegative),
}).annotate({
  description:
    "One logical channel to this person's computer. The channel stays the same across path changes. latencyMs measures setup. rttMs and jitterMs measure active probes. goodputBps counts acknowledged bytes per second. Retransmissions are reported separately.",
})

const LeadRouteDecisionSchema = Schema.Struct({
  peer: ComputerIdSchema,
  at: Schema.Number,
  route: Schema.String,
  reason: Schema.String,
}).annotate({
  description:
    "Why a path was chosen or kept, with the time in milliseconds since the epoch. Recent decisions can outlive the channel.",
})

export const LeadConnectionViewSchema = Schema.Struct({
  state: LeadConnectionStateSchema,
  lead: Schema.NullOr(ComputerIdSchema),
  since: Schema.String,
  cursor: LeadCursorSchema,
  caughtUp: Schema.Boolean,
  resumedFrom: Schema.NullOr(LeadRevisionSchema),
  received: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  connected: Schema.Array(ComputerIdSchema),
  channels: Schema.optionalKey(Schema.Array(LeadChannelViewSchema)),
  routeDecisions: Schema.optionalKey(Schema.Array(LeadRouteDecisionSchema)),
  lastSyncedAt: Schema.optionalKey(Schema.String).annotate({
    description:
      "When this Gateway last reached the host's feed tip during this run.",
  }),
  waitingWrites: Schema.optionalKey(NonNegative).annotate({
    description:
      "Pending updates to shared objects, in addition to waitingRecords.",
  }),
  message: Schema.optionalKey(Schema.String),
  syncFaults: Schema.optionalKey(Schema.Array(LeadComputerSyncFaultSchema)),
  syncCatchingUp: Schema.optionalKey(LeadComputerSyncCatchingUpSchema),
  waitingRecords: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  blocked: Schema.optionalKey(Schema.String),
  behind: Schema.optionalKey(
    Schema.Struct({
      records: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      why: Schema.String,
      since: Schema.String,
      updateRequired: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  term: Schema.optionalKey(LeadTermRefSchema),
  provisionalUntil: Schema.optionalKey(Schema.String),
  canTakeOver: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "True when this computer cannot currently reach its lead and can take over as lead immediately if asked.",
  }),
  autoTakeOverAt: Schema.optionalKey(Schema.String).annotate({
    description:
      "When this computer will take over as lead automatically if the lead does not reconnect first.",
  }),
}).annotate({
  description:
    "How this computer stands with the asking person's lead: leading (this computer is the lead; connected lists the computers holding a connection to it now), undecided (it does not know yet which computer leads: it neither leads nor sends, and its records wait), connecting, following (a connection to lead is open; caughtUp once it has reached the feed's newest revision) or away (no lead in reach: reads come from this computer's copy and writes are refused until one is). cursor is how far this computer holds the person's feed, resumedFrom the revision its current or last watch started after, and received how many entries that watch has brought. waitingRecords counts this computer's own records the lead has not yet placed in the feed this computer holds, blocked says why the lead refuses them for good until the cause is gone, behind says how many records of the feed this computer holds but has not taken yet, the commonest reason and since when, with updateRequired when this build does not know a held record kind (it tries them again when its lead changes, when its connection returns and on a timer), term is the newest term of the person's feed this computer holds: its number and the computer that leads it, and provisionalUntil, while this computer leads for a person before the grace has passed, is when its term stands: until then it yields to any standing lead it meets.",
})
export type LeadConnectionView = Schema.Schema.Type<
  typeof LeadConnectionViewSchema
>
