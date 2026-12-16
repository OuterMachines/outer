import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  LeadClaimBasisSchema,
  LeadContentAddressSchema,
  LeadCursorSchema,
  LeadFeedEntrySchema,
  LeadObjectKeySchema,
  LeadObjectSchema,
  LeadOwnerSchema,
  LeadRecordIdSchema,
  LeadRecordSchema,
  LeadRevisionSchema,
  LeadSetAsideReasonSchema,
  LeadTermSchema,
  LeadVersionSchema,
  LeadWriteSchema,
} from "@outer/gate/contracts/lead"
import {
  LeadDirectSchema,
  LeadChannelStreamLimitsSchema,
  LeadChannelIdSchema,
  LeadChannelOfferSchema,
  LeadChannelTicketSchema,
} from "@outer/gate/contracts/lead-channel"
import { Schema } from "effect"

export const LEAD_MAX_APPEND = 256
export const LEAD_MAX_READ_KEYS = 512
export const LEAD_MAX_WATCH_ENTRIES = 256
export const LEAD_MAX_WATCH_FRAME_BYTES = 4_194_304
export const LEAD_WATCH_INLINE_CONTENT_BYTES = 262_144
export const LEAD_WATCH_INLINE_TOTAL_BYTES = 4_194_304
export const LEAD_WATCH_MAX_RECENT_TASKS = 200
export const LEAD_WATCH_DEFAULT_RECENT_TASKS = 25
export const LEAD_BACKFILL_MAX_TASKS = 64
export const LEAD_BACKFILL_MAX_RECORDS = 256
export const LEAD_BACKFILL_MAX_BYTES = 4_194_304
export const LEAD_MAX_CHUNK_BYTES = 4_194_304
export const LEAD_MAX_CONTENT_BYTES = 1_099_511_627_776

export const LeadVerbSchema = Schema.Literals([
  "hello",
  "append",
  "write",
  "read",
  "watch",
  "backfill",
  "open",
  "put",
  "get",
])
export type LeadVerb = Schema.Schema.Type<typeof LeadVerbSchema>

const LeadInvalidSchema = Schema.Struct({
  outcome: Schema.Literal("refused"),
  reason: Schema.Literal("invalid"),
  message: Schema.String,
}).annotate({
  description:
    "The request does not decode as this verb's request, or breaks one of its bounds; nothing of it was done.",
})

const LeadNotServedSchema = Schema.Struct({
  outcome: Schema.Literal("refused"),
  reason: Schema.Literal("not_served"),
  message: Schema.String,
}).annotate({
  description:
    "The calling computer is not one of the computers of the owner whose feed it called, so this lead does not serve it there; nothing was done.",
})

const LeadRemovedSchema = Schema.Struct({
  outcome: Schema.Literal("refused"),
  reason: Schema.Literal("removed"),
  message: Schema.String,
}).annotate({
  description:
    "The person's members removed the calling computer, so this lead serves it nothing for that owner. The computer reads it as its removal, never as a lead out of reach: it stops its work for the person and dials no lead for them again.",
})

const LeadProtocolRangeSchema = Schema.Struct({
  oldest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  newest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})

export const LEAD_MAX_HELLO_TERMS = 64

export const LeadHelloSchema = Schema.Struct({
  protocol: LeadProtocolRangeSchema,
  direct: Schema.optionalKey(
    Schema.Struct({
      version: Schema.Int,
      dial: Schema.Boolean,
      listen: Schema.Boolean,
      stream: Schema.optionalKey(LeadChannelStreamLimitsSchema),
    }),
  ),
  computer: ComputerIdSchema,
  owner: LeadOwnerSchema,
  heard: LeadCursorSchema,
  terms: Schema.optionalKey(
    Schema.Array(LeadTermSchema).check(
      Schema.isMaxLength(LEAD_MAX_HELLO_TERMS),
    ),
  ),
  declinesHandOff: Schema.optionalKey(Schema.Boolean),
  displaces: Schema.optionalKey(Schema.Boolean),
}).annotate({
  identifier: "LeadHello",
  description: `A computer's hello for one owner's feed: the lead protocols it speaks, which computer it is, whose feed, how far it holds that feed, as a revision with its term, the terms it holds below that one, newest first, at most ${LEAD_MAX_HELLO_TERMS}, so a lead whose history parted from the computer's finds the newest term both hold, and declinesHandOff when the computer it greets handed it the lead and it did not take every record up to the hand-off with its content, so that computer does not count the hello as the hand-off held and takes the lead back, and displaces when the computer leads in a standing term that took the lead from the computer it greets, or from a term that one led, without a hand-off, so that computer stops leading and asks who leads. Every later call on the connection is for that owner.`,
})
export type LeadHello = Schema.Schema.Type<typeof LeadHelloSchema>

export const LeadHelloAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("welcome"),
    protocol: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    term: LeadTermSchema,
    revision: LeadRevisionSchema,
    oldest: LeadRevisionSchema,
    shared: LeadCursorSchema,
    log: Schema.Struct({
      sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      record: Schema.NullOr(LeadRecordIdSchema),
    }),
    provisional: Schema.optionalKey(Schema.Boolean),
    keeps: Schema.optionalKey(
      Schema.Struct({
        files: Schema.Boolean,
        history: Schema.optionalKey(
          Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
        ),
      }),
    ),
  }).annotate({
    description:
      "The lead's welcome: the one protocol for the connection, its current term, the newest revision of the owner's feed, the oldest revision watch streams from without a snapshot, a cursor both sides hold alike (shared: the heard revision when the lead's chain digest there equals the heard one; otherwise, of the terms the computer named, the newest one the lead holds alike, judged by its number, lead, from and chain digest at from, taken up to where that term ends in the lead's history or in the computer's, whichever is earlier, since a term's entries are written by its one lead and never rewritten; otherwise revision 0), how far it holds the computer's own log for this owner, and whether its term is provisional: begun for a person before the grace had passed without a lead, so it yields to any standing lead it meets. A computer that leads in a standing term, or whose copy holds entries a provisional lead lacks, does not follow it.",
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals(["protocol_unsupported", "not_lead"]),
    message: Schema.String,
    follows: Schema.optionalKey(ComputerIdSchema),
    protocol: Schema.optionalKey(LeadProtocolRangeSchema),
    held: Schema.optionalKey(LeadCursorSchema),
    cannotLead: Schema.optionalKey(Schema.Boolean),
  }).annotate({
    description:
      "The computer does not answer as the lead: it speaks no lead protocol both share (protocol_unsupported, with its range), or it does not lead that owner's feed (not_lead, with the computer it follows if it follows one, held, how far its own copy of the feed goes, so a computer that finds no lead knows whose copy is newest, and cannotLead while its store takes no write or it is going to sleep, so no computer waits for it to lead or counts its copy, and the computers that followed it lead without it).",
  }),
  LeadRemovedSchema,
  LeadNotServedSchema,
  LeadInvalidSchema,
]).annotate({ identifier: "LeadHelloAnswer" })
export type LeadHelloAnswer = Schema.Schema.Type<typeof LeadHelloAnswerSchema>

export const LeadAppendSchema = Schema.Struct({
  records: Schema.Array(LeadRecordSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(LEAD_MAX_APPEND),
  ),
}).annotate({
  description:
    "Records to add to the owner's feed, each in its author's log order. A computer appends its own records, and may pass on records other computers of the owner signed.",
})
export type LeadAppend = Schema.Schema.Type<typeof LeadAppendSchema>

export const LeadRecordRefusalSchema = Schema.Literals([
  "invalid",
  "signature_invalid",
  "unknown_author",
  "out_of_order",
  "log_conflict",
  "cites_missing",
  "content_missing",
  "not_lead",
])
export type LeadRecordRefusal = Schema.Schema.Type<
  typeof LeadRecordRefusalSchema
>

export const LeadRecordOutcomeSchema = Schema.Union([
  Schema.Struct({
    id: Schema.String,
    outcome: Schema.Literal("accepted"),
    revision: LeadRevisionSchema,
  }),
  Schema.Struct({
    id: Schema.String,
    outcome: Schema.Literal("set_aside"),
    revision: LeadRevisionSchema,
    reason: LeadSetAsideReasonSchema,
    message: Schema.String,
  }),
  Schema.Struct({
    id: Schema.String,
    outcome: Schema.Literal("refused"),
    reason: LeadRecordRefusalSchema,
    message: Schema.String,
    follows: Schema.optionalKey(ComputerIdSchema),
    expected: Schema.optionalKey(
      Schema.Struct({
        sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
        previous: Schema.NullOr(LeadRecordIdSchema),
      }),
    ),
  }),
  Schema.Struct({
    id: Schema.String,
    outcome: Schema.Literal("not_tried"),
  }),
]).annotate({
  description:
    "What became of one appended record, in the order sent. accepted and set_aside give its revision: a set-aside record holds its place in its author's log and in the feed, with the reason, and is not to be folded. refused leaves the log where it was: the record may be sent again once the cause is gone (cites_missing, content_missing, not_lead), or never (invalid, signature_invalid, unknown_author, log_conflict); out_of_order says which position the lead expects. A record after a refused one from the same author is not_tried; not_lead with follows names the computer the lead was handed to, where the record is to be sent. The same record sent again gets the same answer.",
})
export type LeadRecordOutcome = Schema.Schema.Type<
  typeof LeadRecordOutcomeSchema
>

export const LeadAppendAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("appended"),
    outcomes: Schema.Array(LeadRecordOutcomeSchema),
  }),
  LeadNotServedSchema,
  LeadInvalidSchema,
])
export type LeadAppendAnswer = Schema.Schema.Type<typeof LeadAppendAnswerSchema>

export const LeadWriteRequestSchema = Schema.Struct({
  write: LeadWriteSchema,
}).annotate({
  description:
    "Set an object of the owner's feed if its version is still the one the write names.",
})
export type LeadWriteRequest = Schema.Schema.Type<typeof LeadWriteRequestSchema>

const OrdinaryWriteRefusalSchema = Schema.Literals([
  "invalid",
  "not_served",
  "signature_invalid",
  "unknown_author",
  "not_permitted",
  "version_moved",
  "content_missing",
  "not_lead",
])
export const LeadWriteRefusalSchema = Schema.Union([
  OrdinaryWriteRefusalSchema,
  Schema.Literal("stale_basis"),
])
export type LeadWriteRefusal = Schema.Schema.Type<typeof LeadWriteRefusalSchema>

export const LeadWriteAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("written"),
    revision: LeadRevisionSchema,
    version: LeadVersionSchema,
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: OrdinaryWriteRefusalSchema,
    message: Schema.String,
    current: Schema.optionalKey(LeadObjectSchema),
    follows: Schema.optionalKey(ComputerIdSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literal("stale_basis"),
    message: Schema.String,
    head: LeadClaimBasisSchema,
    current: LeadObjectSchema,
  }),
]).annotate({
  description:
    "written gives the revision and the object's new version, the write's id; the same write sent again answers written with the same revision. version_moved gives the object as it now is. stale_basis gives the head through which the claimant must take this Task and the current holder object. not_lead with follows names the computer the lead was handed to, where the same signed write is to be sent.",
})
export type LeadWriteAnswer = Schema.Schema.Type<typeof LeadWriteAnswerSchema>

export const LeadReadSchema = Schema.Union([
  Schema.Struct({
    keys: Schema.Array(LeadObjectKeySchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(LEAD_MAX_READ_KEYS),
    ),
    at: Schema.optionalKey(LeadRevisionSchema),
  }),
  Schema.Struct({
    prefix: Schema.String.check(
      Schema.isMaxLength(512),
      Schema.isPattern(/^[a-z][a-z0-9-]*\/(?:[^/\s]+\/)?$/u),
    ),
    at: Schema.optionalKey(LeadRevisionSchema),
  }),
]).annotate({
  description:
    "Read objects of the owner's feed by name, or every object whose name starts with a prefix such as computer/, all as of one revision (the newest when left out).",
})
export type LeadRead = Schema.Schema.Type<typeof LeadReadSchema>

export const LeadReadAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("read"),
    revision: LeadRevisionSchema,
    objects: Schema.Array(LeadObjectSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals(["revision_ahead", "revision_compacted"]),
    message: Schema.String,
  }),
  LeadNotServedSchema,
  LeadInvalidSchema,
])
export type LeadReadAnswer = Schema.Schema.Type<typeof LeadReadAnswerSchema>

export const LeadWatchModeSchema = Schema.Literals(["full", "tip"])
export type LeadWatchMode = Schema.Schema.Type<typeof LeadWatchModeSchema>

export const LeadInlineContentSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  bytes: Schema.String,
})
export type LeadInlineContent = Schema.Schema.Type<
  typeof LeadInlineContentSchema
>

export const LeadWatchSchema = Schema.Struct({
  after: LeadCursorSchema,
  snapshotFromLead: Schema.optionalKey(Schema.Literal(true)),
  mode: Schema.optionalKey(LeadWatchModeSchema),
  recentTasksPerSpace: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(LEAD_WATCH_MAX_RECENT_TASKS),
    ),
  ),
  inlineContentBytes: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(LEAD_WATCH_INLINE_CONTENT_BYTES),
    ),
  ),
}).annotate({
  description:
    "Stream entries of the owner's feed after a cursor, in order. A computer that cannot verify the missing history from a peer asks from zero with snapshotFromLead for the lead's own snapshot. With mode tip, a snapshot from zero streams control-plane records, compacted objects, per-author log tips, open Tasks and recent Tasks per Space first so the computer reaches live state quickly and backfills older settled Tasks afterward; inlineContentBytes asks the lead to include small record content inline on entry frames.",
})
export type LeadWatch = Schema.Schema.Type<typeof LeadWatchSchema>

export const LeadWatchRefusalSchema = Schema.Literals([
  "invalid",
  "not_served",
  "revision_ahead",
  "diverged",
  "revision_compacted",
])

const taskLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
export const LeadTaskHeadSchema = Schema.Struct({
  task: taskLabel,
  head: LeadRevisionSchema,
  chain: LeadFeedEntrySchema.fields.chain,
  records: Schema.Int.check(Schema.isGreaterThan(0)),
  space: Schema.NullOr(taskLabel),
  rootId: Schema.NullOr(taskLabel),
  stateKnown: Schema.Boolean,
  settled: Schema.Boolean,
  outcome: Schema.NullOr(Schema.Literals(["succeeded", "failed", "canceled"])),
  holder: Schema.NullOr(ComputerIdSchema),
})
export type LeadTaskHead = Schema.Schema.Type<typeof LeadTaskHeadSchema>

export const LeadWatchFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("task_heads"),
    heads: Schema.Array(LeadTaskHeadSchema).check(
      Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("entries"),
    entries: Schema.Array(LeadFeedEntrySchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES),
    ),
    contents: Schema.optionalKey(
      Schema.Array(LeadInlineContentSchema).check(
        Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES * 4),
      ),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    cursor: LeadCursorSchema,
    checkpoint: Schema.optionalKey(
      Schema.NullOr(LeadContentAddressSchema),
    ).annotate({
      description:
        "The publishing computer’s canonical Task fingerprint at this cut. Null means its Task materializer is still catching up and will publish the proof at computer/<computerId>/checkpoint-<revision>.",
    }),
    mode: Schema.optionalKey(LeadWatchModeSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("caught_up"),
    revision: LeadRevisionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    reason: LeadWatchRefusalSchema,
    message: Schema.String,
    oldest: Schema.optionalKey(LeadCursorSchema),
  }),
]).annotate({
  identifier: "LeadWatchFrame",
  description: `entries carry the next feed entries in revision order, at most ${LEAD_MAX_WATCH_ENTRIES} and about ${LEAD_MAX_WATCH_FRAME_BYTES} bytes a frame (one entry larger than that comes alone), with optional inline base64 content for small blobs named by those entries. A watch behind the configured history window receives revision_compacted so the computer can request consecutive entries from a peer. A watch from zero with snapshotFromLead, or from a cursor with holes above it in the lead's feed, starts with a snapshot frame naming the cursor it is cut at and whether it is a full or tip snapshot, followed in revision order by the snapshot entries and the entry at the cut, then the entries after it. caught_up says the stream has reached the feed's newest revision; entries go on as the lead accepts them.`,
})
export type LeadWatchFrame = Schema.Schema.Type<typeof LeadWatchFrameSchema>

export const LeadBackfillSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    cut: LeadRevisionSchema,
    beforeRevision: LeadRevisionSchema,
    afterRevision: Schema.optionalKey(LeadRevisionSchema),
    limitTasks: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(LEAD_BACKFILL_MAX_TASKS),
    ),
    limitBytes: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(LEAD_BACKFILL_MAX_BYTES),
    ),
    inlineContentBytes: Schema.optionalKey(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(LEAD_WATCH_INLINE_CONTENT_BYTES),
      ),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    cut: LeadRevisionSchema,
    taskId: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    afterRevision: Schema.optionalKey(LeadRevisionSchema),
    inlineContentBytes: Schema.optionalKey(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(LEAD_WATCH_INLINE_CONTENT_BYTES),
      ),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("records"),
    cut: LeadRevisionSchema,
    recordIds: Schema.Array(LeadRecordIdSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(LEAD_BACKFILL_MAX_RECORDS),
    ),
    inlineContentBytes: Schema.optionalKey(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(0),
        Schema.isLessThanOrEqualTo(LEAD_WATCH_INLINE_CONTENT_BYTES),
      ),
    ),
  }),
]).annotate({
  identifier: "LeadBackfill",
  description:
    "Request historical feed entries at or below a tip snapshot cut: either the next newest-first page of settled Tasks before beforeRevision, a single Task's entries on demand, or specific cited records by id, optionally inlining small content blobs.",
})
export type LeadBackfill = Schema.Schema.Type<typeof LeadBackfillSchema>

export const LeadBackfillAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("batch"),
    entries: Schema.Array(LeadFeedEntrySchema).check(
      Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES * 4),
    ),
    contents: Schema.optionalKey(
      Schema.Array(LeadInlineContentSchema).check(
        Schema.isMaxLength(LEAD_MAX_WATCH_ENTRIES * 4),
      ),
    ),
    nextBeforeRevision: Schema.NullOr(LeadRevisionSchema),
    nextAfterRevision: Schema.optionalKey(LeadRevisionSchema),
    done: Schema.Boolean,
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals([
      "revision_ahead",
      "revision_compacted",
      "not_lead",
    ]),
    message: Schema.String,
  }),
  LeadNotServedSchema,
  LeadInvalidSchema,
]).annotate({ identifier: "LeadBackfillAnswer" })
export type LeadBackfillAnswer = Schema.Schema.Type<
  typeof LeadBackfillAnswerSchema
>

export const LeadChannelAddressSchema = Schema.Struct({
  computer: ComputerIdSchema,
  offer: LeadChannelOfferSchema,
}).annotate({
  description:
    "A service a computer offers in its status, which another computer of the owner may open a byte channel to through the lead.",
})
export type LeadChannelAddress = Schema.Schema.Type<
  typeof LeadChannelAddressSchema
>

export const LeadOpenSchema = Schema.Struct({
  address: LeadChannelAddressSchema,
  direct: Schema.optionalKey(Schema.Literals(["prefer", "only"])),
  reverse: Schema.optionalKey(LeadChannelIdSchema),
  relay: Schema.optionalKey(
    Schema.Struct({
      channel: LeadChannelIdSchema,
      opener: ComputerIdSchema,
      generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ),
  use: Schema.Literals(["calls", "port"]),
}).annotate({
  description:
    "A request for a channel. Protocol 6 can prefer or require a direct connection. When the first dial fails the opener can pass the turn to the other computer early with reverse. Its relay operation rejoins an existing channel by original opener, provider, use and generation. The address names the provider, and what the channel is for: calls, a lane many calls share, or port, one connection to a port. The lead counts the two apart, so ports never use up the room call lanes need.",
})
export type LeadOpen = Schema.Schema.Type<typeof LeadOpenSchema>

export const LeadOpenAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("opened"),
    channel: LeadChannelIdSchema,
    ticket: LeadChannelTicketSchema,
    direct: Schema.optionalKey(LeadDirectSchema),
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals([
      "not_offered",
      "unreachable",
      "not_lead",
      "too_many",
    ]),
    message: Schema.String,
  }),
  LeadNotServedSchema,
  LeadInvalidSchema,
]).annotate({
  description:
    "opened names the channel and the caller's one-time ticket: the caller dials the lead's channel path with it, the lead has told the target over the target's own connection, and the lead joins the two once both have said hello. A channel resumes on a new data connection with the token of its last welcome, never through open. refused: the target does not offer that service in its status (not_offered), holds no connection to this lead now (unreachable), this computer is not the owner's lead (not_lead), or the caller or the target already has as many channels as a computer may (too_many).",
})
export type LeadOpenAnswer = Schema.Schema.Type<typeof LeadOpenAnswerSchema>

export const LeadPutSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  size: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(LEAD_MAX_CONTENT_BYTES),
  ),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  bytes: Schema.Uint8Array,
  for: Schema.optional(
    Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("carry"),
        task: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
      }),
      Schema.Struct({
        kind: Schema.Literal("folder"),
      }),
    ]),
  ).annotate({
    description:
      "What the content is put for, when it is a piece of a Task's carry or a Folder's files: the lead uses it to refuse puts when configured to keep no files and to decide what to let go of for carries. It grants nothing and is never trusted for access.",
  }),
}).annotate({
  description:
    "Upload content by address for the owner, a piece at a time: offset must equal the bytes the lead holds of this owner's own upload of it. The owner holds the address only once it has sent every byte itself and their sha256 is the address; nothing it can observe depends on what another owner put.",
})
export type LeadPut = Schema.Schema.Type<typeof LeadPutSchema>

export const LeadPutAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("held"),
    held: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    complete: Schema.Boolean,
  }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals([
      "invalid",
      "not_served",
      "offset_mismatch",
      "digest_mismatch",
      "too_large",
      "not_lead",
      "not_kept",
    ]),
    message: Schema.String,
    held: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    ),
  }),
]).annotate({
  description:
    "held is the exact count the lead now holds of this owner's upload; complete once all size bytes are held and their sha256 is the address. offset_mismatch gives the count to continue from.",
})
export type LeadPutAnswer = Schema.Schema.Type<typeof LeadPutAnswerSchema>

export const LeadGetSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  length: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(LEAD_MAX_CHUNK_BYTES),
    ),
  ),
})
export type LeadGet = Schema.Schema.Type<typeof LeadGetSchema>

export const LeadGetAnswerSchema = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("content"),
    size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    bytes: Schema.Uint8Array,
  }),
  Schema.Struct({
    outcome: Schema.Literal("missing"),
    message: Schema.String,
  }),
  Schema.Struct({
    outcome: Schema.Literal("not_kept"),
    message: Schema.String,
  }),
  LeadNotServedSchema,
  LeadInvalidSchema,
]).annotate({
  description:
    "content serves bytes of an address this owner holds; missing when the owner does not hold it complete.",
})
export type LeadGetAnswer = Schema.Schema.Type<typeof LeadGetAnswerSchema>
