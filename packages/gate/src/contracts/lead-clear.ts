import { ContextMemberRecordSchema } from "@outer/gate/contracts/context-identity"
import {
  LeadConnectionStatementSchema,
  LeadContentAddressSchema,
  LeadFeedEntrySchema,
  LeadFolderHeadValueSchema,
  LeadHandoffSchema,
  LeadJsonSchema,
  LeadOwnerSchema,
  LeadRecordSchema,
  LeadSpaceAccessSchema,
  LeadSpaceRulesValueSchema,
  LeadTaskHolderSchema,
} from "@outer/gate/contracts/lead"
import { LeadChannelOfferSchema } from "@outer/gate/contracts/lead-channel"
import {
  LEAD_CONNECTION_PART_CHARACTERS,
  LeadConnectionClientFrameSchema,
  LeadConnectionFrameTypeSchema,
  LeadConnectionPutSchema,
  LeadConnectionTailSchema,
} from "@outer/gate/contracts/lead-connection"
import {
  LEAD_MAX_APPEND,
  LeadBackfillSchema,
  LeadGetSchema,
  LeadHelloSchema,
  LeadOpenSchema,
  LeadPutSchema,
  LeadReadSchema,
  LeadWatchSchema,
  LeadWriteRequestSchema,
  LeadAppendSchema,
} from "@outer/gate/contracts/lead-verbs"
import { Schema } from "effect"

export const LEAD_ADMISSION_KIND = "conversation/task.admitted.v1"
export const LEAD_SETTLED_KIND = "conversation/task.settled.v1"
export const LEAD_GRAPH_REVISED_KIND = "conversation/task.graph-revised.v1"
export const LEAD_COMPUTER_ADDED_KIND = "configuration/fleet.computer.added.v1"
export const LEAD_MEMBER_RECORDED_KIND =
  "configuration/fleet.member.recorded.v1"
export const LEAD_COMPUTER_REMOVED_KIND =
  "configuration/fleet.computer.removed.v1"

export const LeadAppendShellSchema = Schema.Struct({
  records: Schema.Array(Schema.Unknown).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(LEAD_MAX_APPEND),
  ),
})

export const LeadConnectionPartSchema = Schema.Struct({
  type: Schema.Literal("part"),
  text: Schema.String.check(
    Schema.isMaxLength(LEAD_CONNECTION_PART_CHARACTERS),
  ),
  last: Schema.Boolean,
})

export const LeadAnyJsonSchema = Schema.fromJsonString(Schema.Unknown)

export const LeadBirthClaimSchema = Schema.Struct({
  item: Schema.Struct({
    record: Schema.Struct({
      body: Schema.Struct({ claim: Schema.NullOr(Schema.String) }),
    }),
  }),
})

export const LeadRecordIdClearSchema = Schema.Struct({ id: Schema.String })

export const LEAD_CLEAR_ENVELOPES = {
  LeadHelloSchema: {
    schema: LeadHelloSchema,
    why: "hello: the protocol, the computer, the owner, and the cursor it holds (revision, chain digest and term), to answer with the newest revision both sides share.",
    paths: [
      "computer",
      "heard.chain",
      "heard.revision",
      "heard.term.from",
      "heard.term.fromChain",
      "heard.term.lead",
      "heard.term.term",
      "owner",
      "protocol.newest",
      "protocol.oldest",
      "direct.version",
      "direct.dial",
      "direct.listen",
      "direct.stream.receiveWindowBytes",
      "direct.stream.maxMessageBytes",
      "direct.stream.probes",
      "direct.stream.migration",
      "declinesHandOff",
      "displaces",
      "terms[*].from",
      "terms[*].fromChain",
      "terms[*].lead",
      "terms[*].term",
    ],
  },
  LeadAppendShellSchema: {
    schema: LeadAppendShellSchema,
    why: "append: how many records come, before each is read on its own.",
    paths: ["records[*]"],
  },
  LeadAppendSchema: {
    schema: LeadAppendSchema,
    why: "append over the connection: the records, each read as LeadRecordSchema.",
    paths: [
      "records[*].body.author",
      "records[*].body.cites[*]",
      "records[*].body.claim",
      "records[*].body.content[*]",
      "records[*].body.kind",
      "records[*].body.log.previous",
      "records[*].body.log.sequence",
      "records[*].body.owner",
      "records[*].body.schema",
      "records[*].body.space",
      "records[*].body.task",
      "records[*].body.value",
      "records[*].body.writtenAt",
      "records[*].id",
      "records[*].signature.keyId",
      "records[*].signature.signature",
    ],
  },
  LeadRecordSchema: {
    schema: LeadRecordSchema,
    why: "a record: its id and signature, and of its body the schema, owner, author, kind, log position, cites, content addresses, Task, claim stamp, Space and when it was written. Its value stays JSON the lead does not read, but for the kinds named in LEAD_CLEAR_VALUES.",
    paths: [
      "body.author",
      "body.cites[*]",
      "body.claim",
      "body.content[*]",
      "body.kind",
      "body.log.previous",
      "body.log.sequence",
      "body.owner",
      "body.schema",
      "body.space",
      "body.task",
      "body.value",
      "body.writtenAt",
      "id",
      "signature.keyId",
      "signature.signature",
    ],
  },
  LeadWriteRequestSchema: {
    schema: LeadWriteRequestSchema,
    why: "write: its id and signature, and of its body the schema, owner, author, key, expected version, the feed revision and chain of a Task claim, content addresses and when it was written. Its value stays JSON the lead does not read, but under the keys named in LEAD_CLEAR_VALUES.",
    paths: [
      "write.body.author",
      "write.body.basis.chain",
      "write.body.basis.revision",
      "write.body.content[*]",
      "write.body.expected",
      "write.body.key",
      "write.body.owner",
      "write.body.schema",
      "write.body.value",
      "write.body.writtenAt",
      "write.id",
      "write.signature.keyId",
      "write.signature.signature",
    ],
  },
  LeadReadSchema: {
    schema: LeadReadSchema,
    why: "read: the keys or prefix asked and the revision it is asked at.",
    paths: ["at", "keys[*]", "prefix"],
  },
  LeadWatchSchema: {
    schema: LeadWatchSchema,
    why: "watch: the starting revision, whether the follower needs a snapshot directly from the lead, tip vs full snapshot mode, recent Tasks per Space, and inline content size limit.",
    paths: [
      "after.chain",
      "after.revision",
      "after.term.from",
      "after.term.fromChain",
      "after.term.lead",
      "after.term.term",
      "inlineContentBytes",
      "mode",
      "recentTasksPerSpace",
      "snapshotFromLead",
    ],
  },
  LeadBackfillSchema: {
    schema: LeadBackfillSchema,
    why: "backfill: newest-first historical Task pages, on-demand Task pull, or cited records below a snapshot cut, with optional inline content limit.",
    paths: [
      "afterRevision",
      "beforeRevision",
      "cut",
      "inlineContentBytes",
      "kind",
      "limitBytes",
      "limitTasks",
      "recordIds[*]",
      "taskId",
    ],
  },
  LeadOpenSchema: {
    schema: LeadOpenSchema,
    why: "open: the computer and the service a channel is opened to.",
    paths: [
      "address.computer",
      "address.offer",
      "use",
      "direct",
      "reverse",
      "relay.channel",
      "relay.opener",
      "relay.generation",
    ],
  },
  LeadPutSchema: {
    schema: LeadPutSchema,
    why: "put: the content address, its size, the offset and bytes of this part, and the Task a carry's piece is put for, kept as a label that grants nothing.",
    paths: ["address", "bytes", "for.kind", "for.task", "offset", "size"],
  },
  LeadConnectionPutSchema: {
    schema: LeadConnectionPutSchema,
    why: "put over the connection: the same as put.",
    paths: ["address", "bytes", "for.kind", "for.task", "offset", "size"],
  },
  LeadGetSchema: {
    schema: LeadGetSchema,
    why: "get: the content address, offset and length.",
    paths: ["address", "length", "offset"],
  },
  LeadConnectionTailSchema: {
    schema: LeadConnectionTailSchema,
    why: "tail: the records and writes a computer carries over a lead change, each read as append and write read them, and the content they name, whose bytes the lead hashes again.",
    paths: [
      "content[*]",
      "contents[*].address",
      "contents[*].bytes",
      "entries[*]",
      "items[*].kind",
      "items[*].record.body.author",
      "items[*].record.body.cites[*]",
      "items[*].record.body.claim",
      "items[*].record.body.content[*]",
      "items[*].record.body.kind",
      "items[*].record.body.log.previous",
      "items[*].record.body.log.sequence",
      "items[*].record.body.owner",
      "items[*].record.body.schema",
      "items[*].record.body.space",
      "items[*].record.body.task",
      "items[*].record.body.value",
      "items[*].record.body.writtenAt",
      "items[*].record.id",
      "items[*].record.signature.keyId",
      "items[*].record.signature.signature",
      "items[*].write.body.author",
      "items[*].write.body.basis.chain",
      "items[*].write.body.basis.revision",
      "items[*].write.body.content[*]",
      "items[*].write.body.expected",
      "items[*].write.body.key",
      "items[*].write.body.owner",
      "items[*].write.body.schema",
      "items[*].write.body.value",
      "items[*].write.body.writtenAt",
      "items[*].write.id",
      "items[*].write.signature.keyId",
      "items[*].write.signature.signature",
      "kind",
    ],
  },
  LeadConnectionClientFrameSchema: {
    schema: LeadConnectionClientFrameSchema,
    why: "a connection frame: its type, id and verb.",
    paths: [
      "authorization",
      "hello.computer",
      "hello.direct.version",
      "hello.direct.dial",
      "hello.direct.listen",
      "hello.direct.stream.receiveWindowBytes",
      "hello.direct.stream.maxMessageBytes",
      "hello.direct.stream.probes",
      "hello.direct.stream.migration",
      "hello.heard.chain",
      "hello.heard.revision",
      "hello.heard.term.from",
      "hello.heard.term.fromChain",
      "hello.heard.term.lead",
      "hello.heard.term.term",
      "hello.owner",
      "hello.protocol.newest",
      "hello.protocol.oldest",
      "hello.declinesHandOff",
      "hello.displaces",
      "hello.terms[*].from",
      "hello.terms[*].fromChain",
      "hello.terms[*].lead",
      "hello.terms[*].term",
      "id",
      "last",
      "payload",
      "received",
      "text",
      "type",
      "verb",
    ],
  },
  LeadConnectionFrameTypeSchema: {
    schema: LeadConnectionFrameTypeSchema,
    why: "a connection frame's type.",
    paths: ["type"],
  },
  LeadConnectionPartSchema: {
    schema: LeadConnectionPartSchema,
    why: "a part of a frame too long for one message.",
    paths: ["last", "text", "type"],
  },
  LeadRecordIdClearSchema: {
    schema: LeadRecordIdClearSchema,
    why: "the id of a record that did not decode as a record, to name it in the refusal.",
    paths: ["id"],
  },
  LeadAnyJsonSchema: {
    schema: LeadAnyJsonSchema,
    why: "a connection message as JSON, before its frame is read.",
    paths: ["."],
  },
  LeadFeedEntrySchema: {
    schema: LeadFeedEntrySchema,
    why: "the lead's own stored feed entries, to send and fold them.",
    paths: [
      "at",
      "chain",
      "previousTaskRevision",
      "item.kind",
      "item.message",
      "item.reason",
      "item.record.body.author",
      "item.record.body.cites[*]",
      "item.record.body.claim",
      "item.record.body.content[*]",
      "item.record.body.kind",
      "item.record.body.log.previous",
      "item.record.body.log.sequence",
      "item.record.body.owner",
      "item.record.body.schema",
      "item.record.body.space",
      "item.record.body.task",
      "item.record.body.value",
      "item.record.body.writtenAt",
      "item.record.id",
      "item.record.signature.keyId",
      "item.record.signature.signature",
      "item.term.from",
      "item.term.fromChain",
      "item.term.lead",
      "item.term.term",
      "item.write.body.author",
      "item.write.body.basis.chain",
      "item.write.body.basis.revision",
      "item.write.body.content[*]",
      "item.write.body.expected",
      "item.write.body.key",
      "item.write.body.owner",
      "item.write.body.schema",
      "item.write.body.value",
      "item.write.body.writtenAt",
      "item.write.id",
      "item.write.signature.keyId",
      "item.write.signature.signature",
      "revision",
      "term.lead",
      "term.term",
    ],
  },
  LeadJsonSchema: {
    schema: LeadJsonSchema,
    why: "a stored object's value, as JSON the lead keeps and does not read.",
    paths: ["."],
  },
  LeadOwnerSchema: {
    schema: LeadOwnerSchema,
    why: "the owner a feed belongs to.",
    paths: ["."],
  },
} as const

export const LEAD_BIRTH_KINDS: ReadonlySet<string> = new Set([
  LEAD_ADMISSION_KIND,
  LEAD_GRAPH_REVISED_KIND,
])

export const LEAD_MEMBER_KINDS: ReadonlySet<string> = new Set([
  LEAD_COMPUTER_ADDED_KIND,
  LEAD_COMPUTER_REMOVED_KIND,
  LEAD_MEMBER_RECORDED_KIND,
])

export const leadTaskOfCarryKey = (key: string) => {
  const match = /^task\/([^/\s]+)\/carry$/u.exec(key)
  return match === null ? undefined : match[1]
}

export const LeadTaskAdmissionClearSchema = Schema.Struct({
  value: Schema.Struct({ rootId: Schema.String }),
})
export const LeadTaskSettlementClearSchema = Schema.Struct({
  value: Schema.Struct({
    outcome: Schema.Literals(["succeeded", "failed", "canceled"]),
  }),
})

export const LeadHolderClearSchema = LeadTaskHolderSchema

export const LeadCarryClearSchema = Schema.Struct({
  manifest: Schema.NullOr(Schema.Struct({ address: LeadContentAddressSchema })),
  pieces: Schema.NullOr(Schema.Struct({ address: LeadContentAddressSchema })),
})

export const LeadCarryPiecesClearSchema = Schema.Struct({
  pieces: Schema.Array(LeadContentAddressSchema),
})

export const LeadFolderHeadClearSchema = LeadFolderHeadValueSchema

export const LeadSpaceRulesClearSchema = Schema.Struct({
  resourceRules: LeadSpaceRulesValueSchema.fields.resourceRules,
  access: LeadSpaceAccessSchema,
})

export const LeadStatusOffersClearSchema = Schema.Struct({
  addresses: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        payload: Schema.Struct({
          addresses: Schema.Array(
            Schema.Struct({
              trust: Schema.Literals([
                "public-certificate",
                "pinned-certificate",
                "none",
              ]),
            }),
          ),
        }),
      }),
    ),
  ),
  offers: Schema.Array(LeadChannelOfferSchema),
})

export const LeadStatementClearSchema = LeadConnectionStatementSchema

export const LeadMembersCarriedClearSchema = Schema.Struct({
  value: Schema.Struct({ members: Schema.Array(ContextMemberRecordSchema) }),
})

export const LEAD_CLEAR_WHOLE = [
  {
    schema: LeadOwnerSchema,
    why: "an owner is read whole: a person or a collective, by id.",
  },
  {
    schema: LeadChannelOfferSchema,
    why: "an offer is the name of a service, read whole.",
  },
  {
    schema: ContextMemberRecordSchema,
    why: "a member record is signed by the person's approver and read whole, to check its signature and learn the member's key.",
  },
  {
    schema: LeadJsonSchema,
    why: "a value the lead keeps as JSON and does not read: it checks only that it is JSON within the depth it allows.",
  },
] as const

export { LeadHandoffSchema }
export const LEAD_CLEAR_VALUES = [
  {
    on: "record",
    where: LEAD_ADMISSION_KIND,
    schema: LeadTaskAdmissionClearSchema,
    paths: ["value.rootId"],
    why: "A tip names the root to which a deferred Task belongs.",
  },
  {
    on: "record",
    where: LEAD_SETTLED_KIND,
    schema: LeadTaskSettlementClearSchema,
    paths: ["value.outcome"],
    why: "A tip describes a deferred Task's outcome at its cut.",
  },
  {
    on: "write",
    where: "lead/handoff",
    schema: LeadHandoffSchema,
    paths: ["to", "term.lead", "term.term", "reason"],
    why: "The outgoing lead names the next computer, the term it hands over and the reason for the move.",
  },
  {
    on: "write",
    where: "task/<task>/holder",
    schema: LeadHolderClearSchema,
    paths: ["computer"],
    why: "The holder names the computer holding the Task, so the lead checks that a claim stamp is current and names its author, and that only the holder, or a taker after the holder's connection ended, writes the holder.",
  },
  {
    on: "write",
    where: "task/<task>/carry",
    schema: LeadCarryClearSchema,
    paths: ["manifest.address", "pieces.address"],
    why: "A carry names its manifest and its list of pieces, so the lead takes it only when both are content of the write and it holds every piece.",
  },
  {
    on: "content",
    where: "the list of pieces a carry names",
    schema: LeadCarryPiecesClearSchema,
    paths: ["pieces[*]"],
    why: "The list of a carry's pieces names their addresses, so the lead takes the carry only when it holds them all, and keeps what the newest carry names.",
  },
  {
    on: "write",
    where: "folder/<folder>/head",
    schema: LeadFolderHeadClearSchema,
    paths: ["entry", "kind", "resourceRules"],
    why: "A Folder's head names the version-bearing record (folder.registered or folder.head-advanced) it moved to, which must be in the feed. The resourceRules flag keeps an older writer from replacing scoped Space settings.",
  },
  {
    on: "write",
    where: "space/<space>/rules",
    schema: LeadSpaceRulesClearSchema,
    paths: ["access.owner", "access.members[*]", "resourceRules"],
    why: "A Space's rules name its owner and members, so a record by an author who is not one of the owner's computers is set aside unless that author may write in the Space. The resourceRules flag keeps an older writer from replacing the matching rules pointer.",
  },
  {
    on: "write",
    where: "computer/<computer>/status",
    schema: LeadStatusOffersClearSchema,
    paths: ["offers[*]", "addresses.payload.addresses[*].trust"],
    why: "A computer's status names the services it offers, so the lead opens a channel only to a service the computer offers.",
  },
  {
    on: "write",
    where: "lead-connection/<computer>",
    schema: LeadStatementClearSchema,
    paths: ["computer", "state", "at", "removal"],
    why: "The lead's own statement of a computer's connection, which it wrote, so it frees what a computer held once its connection ended.",
  },
  {
    on: "feed",
    where: `${LEAD_ADMISSION_KIND} and ${LEAD_GRAPH_REVISED_KIND} records in the lead's own feed`,
    schema: LeadBirthClaimSchema,
    paths: ["item.record.body.claim"],
    why: "The claim stamp of a record that starts a Task, to remember who started it.",
  },
  {
    on: "append",
    where: `${LEAD_COMPUTER_ADDED_KIND}, ${LEAD_COMPUTER_REMOVED_KIND} and ${LEAD_MEMBER_RECORDED_KIND} records`,
    schema: LeadMembersCarriedClearSchema,
    paths: ["value.members[*]"],
    why: "A record that pairs or removes a computer, or approves or revokes a phone, carries its signed member records, so the lead knows each member's key to check signatures and who is removed.",
  },
] as const
