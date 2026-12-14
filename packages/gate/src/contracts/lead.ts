import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import { canonicalJson } from "@outer/utils/canonical-json"
import { CollectiveContextRefSchema } from "@outer/gate/contracts/collective-context"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { Predicate, Result, Schema } from "effect"

export const leadComputerStatusKey = (computerId: string) =>
  `computer/${computerId}/status`

export const leadComputerFolderMirrorsKey = (computerId: string) =>
  `computer/${computerId}/folder-mirrors`

export const LEAD_PROTOCOL = 7
export const LEAD_RECORD_SCHEMA = "lead-record.v1" as const
export const LEAD_WRITE_SCHEMA = "lead-write.v1" as const
export const LEAD_RECORD_SIGNATURE_DOMAIN = "outer.lead-record.v1" as const
export const LEAD_WRITE_SIGNATURE_DOMAIN = "outer.lead-write.v1" as const
export const LEAD_MAX_RECORD_BYTES = 1_048_576
export const LEAD_MAX_WRITE_BYTES = 262_144
export const LEAD_MAX_JSON_DEPTH = 64
export const LEAD_MAX_CITES = 256
export const LEAD_MAX_CONTENT = 256
export const LEAD_MAX_LABEL_LENGTH = 512

export type LeadJson =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<LeadJson>
  | { readonly [key: string]: LeadJson }

export const leadJsonDepthWithin = (value: LeadJson, limit: number) => {
  const pending: Array<readonly [LeadJson, number]> = [[value, 1]]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [held, depth] = next
    if (!Predicate.isObject(held)) continue
    if (depth > limit) return false
    for (const member of Array.isArray(held) ? held : Object.values(held))
      pending.push([member, depth + 1])
  }
  return true
}

export const LeadJsonSchema: Schema.Codec<LeadJson> = Schema.suspend(() =>
  Schema.Union([
    Schema.Null,
    Schema.Boolean,
    Schema.Number.check(Schema.isFinite()),
    Schema.String,
    Schema.Array(LeadJsonSchema),
    Schema.Record(Schema.String, LeadJsonSchema),
  ]),
).annotate({
  identifier: "LeadJson",
  description: `A JSON value; a lead refuses one more than ${LEAD_MAX_JSON_DEPTH} levels deep before decoding it.`,
})

const LeadDigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export const LeadRecordIdSchema = LeadDigestSchema.annotate({
  description:
    "A record's id: the sha256 of its canonical body, so the same record has the same id under every lead.",
})
export type LeadRecordId = Schema.Schema.Type<typeof LeadRecordIdSchema>

export const LeadVersionSchema = LeadDigestSchema.annotate({
  description:
    "An object's version: the id of the write that produced its value, so a version stays the same when that write is replayed under another lead.",
})
export type LeadVersion = Schema.Schema.Type<typeof LeadVersionSchema>

export const LeadContentAddressSchema = LeadDigestSchema.annotate({
  description: "Content by address: the sha256 of its bytes.",
})
export type LeadContentAddress = Schema.Schema.Type<
  typeof LeadContentAddressSchema
>

export const LeadRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
).annotate({
  description:
    "A position in one owner's feed. Revision 0 is before the first entry.",
})
export type LeadRevision = Schema.Schema.Type<typeof LeadRevisionSchema>

export const LeadTermRefSchema = Schema.Struct({
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  lead: ComputerIdSchema,
}).annotate({
  description:
    "Which term: its number and its lead together, since two computers that each lead alone can both start a term of the same number.",
})
export type LeadTermRef = Schema.Schema.Type<typeof LeadTermRefSchema>

const LeadChainSchema = LeadDigestSchema.annotate({
  description:
    "A feed's chain digest at a revision: the sha256 of the chain digest before it and the whole entry but its chain: its revision, term, time and item, where a record or write is covered by its id, which is the sha256 of its body, and its signature, so two feeds that hold the same digest at a revision hold the same entries up to it.",
})
export type LeadChain = Schema.Schema.Type<typeof LeadChainSchema>

export const LeadTermSchema = Schema.Struct({
  term: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  lead: ComputerIdSchema,
  from: LeadRevisionSchema,
  fromChain: Schema.NullOr(LeadChainSchema),
})
  .check(
    Schema.makeFilter((term) =>
      (term.from === 0) === (term.fromChain === null)
        ? undefined
        : "A term names the chain digest at its from exactly when from is above 0.",
    ),
  )
  .annotate({
    description:
      "A lead's time in charge of one owner's feed: its number, the computer leading, the last revision of the term before it, which this term's first entry follows, and the feed's chain digest at that revision, so two computers holding the same term also agree on everything before it.",
  })
export type LeadTerm = Schema.Schema.Type<typeof LeadTermSchema>

export const LeadCursorSchema = Schema.Struct({
  revision: LeadRevisionSchema,
  term: Schema.NullOr(LeadTermSchema),
  chain: Schema.NullOr(LeadChainSchema),
})
  .check(
    Schema.makeFilter((cursor) =>
      (cursor.revision === 0) === (cursor.term === null) &&
      (cursor.revision === 0) === (cursor.chain === null)
        ? undefined
        : "A cursor names a term and a chain digest exactly when its revision is above 0.",
    ),
  )
  .annotate({
    description:
      "A place in one owner's feed: a revision, the term of the entry at it and the feed's chain digest there, so a computer that followed another lead's feed, or a feed the lead rolled back, is told apart from one that holds the same entries. Revision 0 has no term and no chain.",
  })
export type LeadCursor = Schema.Schema.Type<typeof LeadCursorSchema>

export const LeadOwnerSchema = Schema.Union([
  ContextIdentityRefSchema,
  CollectiveContextRefSchema,
]).annotate({
  description:
    "Whose a feed is: a person, or a collective. Every record, object and revision belongs to one owner's feed, and a lead checks an author against that owner's computers. A person's id starts ctx_ and a collective's col_, so an owner's id alone names its kind wherever it is stored as a key.",
})
export type LeadOwner = Schema.Schema.Type<typeof LeadOwnerSchema>

export const leadOwnerId = (owner: LeadOwner) =>
  owner.kind === "context_identity"
    ? owner.contextIdentityId
    : owner.collectiveContextId

export const sameLeadOwner = (left: LeadOwner, right: LeadOwner) =>
  left.kind === right.kind && leadOwnerId(left) === leadOwnerId(right)

const LeadLabelSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(LEAD_MAX_LABEL_LENGTH),
)

export const LeadObjectKeySchema = Schema.String.check(
  Schema.isMaxLength(LEAD_MAX_LABEL_LENGTH),
  Schema.isPattern(/^[a-z][a-z0-9-]*\/[^/\s]+(?:\/[a-z][a-z0-9-]*)?$/u),
).annotate({
  description:
    "An object's name within its owner's feed, kind/id or kind/id/part, such as computer/<computerId>/status, task/<taskId>/holder, folder/<folderId>/head or space/<spaceId>/rules.",
})
export type LeadObjectKey = Schema.Schema.Type<typeof LeadObjectKeySchema>

export const LeadSignatureSchema = Schema.Struct({
  keyId: LeadLabelSchema,
  signature: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(LEAD_MAX_LABEL_LENGTH),
  ),
}).annotate({
  description:
    "The author computer's Ed25519 signature, by its computer key, over the signature domain and the id.",
})
export type LeadSignature = Schema.Schema.Type<typeof LeadSignatureSchema>

export const LeadLogPositionSchema = Schema.Struct({
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  previous: Schema.NullOr(LeadRecordIdSchema),
}).annotate({
  description:
    "Where a record sits in its author's own numbered log for one owner: its sequence, from 1, and the id of the record before it, null only at sequence 1.",
})
export type LeadLogPosition = Schema.Schema.Type<typeof LeadLogPositionSchema>

export const LeadRecordBodySchema = Schema.Struct({
  schema: Schema.Literal(LEAD_RECORD_SCHEMA),
  author: ComputerIdSchema,
  owner: LeadOwnerSchema,
  log: LeadLogPositionSchema,
  space: Schema.NullOr(LeadLabelSchema),
  task: Schema.NullOr(LeadLabelSchema),
  kind: LeadLabelSchema,
  cites: Schema.Array(LeadRecordIdSchema).check(
    Schema.isMaxLength(LEAD_MAX_CITES),
  ),
  claim: Schema.NullOr(LeadVersionSchema),
  content: Schema.Array(LeadContentAddressSchema).check(
    Schema.isMaxLength(LEAD_MAX_CONTENT),
  ),
  writtenAt: LeadLabelSchema,
  value: LeadJsonSchema,
}).annotate({
  description:
    "What a computer signs when it writes a record into its owner's feed. space and task are labels the lead reads without opening value. kind names the record's kind and version as data; the lead does not know kinds. cites names records that must already be in the same owner's feed, accepted or set aside, never a write. claim is the claim stamp, the version of the Task's holder object, which a record carries when only the Task's holder may write it: the lead sets aside a record whose stamp is not the current claim of the computer that wrote it, and every computer gives no effect to a record of a holder-only kind that carries no stamp, decided the same way from the same feed. A record that names a Space, by an author who is not one of the owner's own computers, is set aside unless that Space's rules object lets the author's owner write there; a record by one of the owner's own computers passes. content names content the lead must hold for this owner first.",
})
export type LeadRecordBody = Schema.Schema.Type<typeof LeadRecordBodySchema>

export const LeadRecordSchema = Schema.Struct({
  id: LeadRecordIdSchema,
  body: LeadRecordBodySchema,
  signature: LeadSignatureSchema,
})
export type LeadRecord = Schema.Schema.Type<typeof LeadRecordSchema>

export const LeadClaimBasisSchema = Schema.Struct({
  revision: LeadRevisionSchema,
  chain: Schema.NullOr(LeadChainSchema),
}).check(
  Schema.makeFilter((basis) =>
    (basis.revision === 0) === (basis.chain === null)
      ? undefined
      : "A claim basis carries the feed chain at every nonzero Task revision.",
  ),
)
export type LeadClaimBasis = Schema.Schema.Type<typeof LeadClaimBasisSchema>

export const LeadWriteBodySchema = Schema.Struct({
  schema: Schema.Literal(LEAD_WRITE_SCHEMA),
  author: ComputerIdSchema,
  owner: LeadOwnerSchema,
  key: LeadObjectKeySchema,
  expected: Schema.NullOr(LeadVersionSchema),
  basis: Schema.optionalKey(LeadClaimBasisSchema),
  value: LeadJsonSchema,
  content: Schema.Array(LeadContentAddressSchema).check(
    Schema.isMaxLength(LEAD_MAX_CONTENT),
  ),
  writtenAt: LeadLabelSchema,
}).annotate({
  description:
    "What a computer signs when it sets an object in its owner's feed: the version it changes (null when the object was never written), the new value (null for nobody) and the content the value names, which the lead must hold for this owner first. A write taking a Task holder also signs the revision and chain of the last Task record its author has taken through. An object of a computer, computer/<computerId>/..., is written by that computer only, in each owner's feed it serves.",
})
export type LeadWriteBody = Schema.Schema.Type<typeof LeadWriteBodySchema>

export const LeadWriteSchema = Schema.Struct({
  id: LeadVersionSchema,
  body: LeadWriteBodySchema,
  signature: LeadSignatureSchema,
})
export type LeadWrite = Schema.Schema.Type<typeof LeadWriteSchema>

export const LeadObjectSchema = Schema.Struct({
  key: LeadObjectKeySchema,
  value: LeadJsonSchema,
  version: Schema.NullOr(LeadVersionSchema),
  revision: Schema.NullOr(LeadRevisionSchema),
}).annotate({
  description:
    "An object of one owner's feed as the lead holds it at a revision: its value, its version and the revision of the write that set it. An object never written reads value null, version null and revision null.",
})
export type LeadObject = Schema.Schema.Type<typeof LeadObjectSchema>

export const LeadSetAsideReasonSchema = Schema.Literals([
  "claim_not_current",
  "not_permitted_in_space",
])
export type LeadSetAsideReason = Schema.Schema.Type<
  typeof LeadSetAsideReasonSchema
>

export const LeadFeedItemSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("record"),
    record: LeadRecordSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_aside"),
    record: LeadRecordSchema,
    reason: LeadSetAsideReasonSchema,
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("write"),
    write: LeadWriteSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("term"),
    term: LeadTermSchema,
  }),
])
export type LeadFeedItem = Schema.Schema.Type<typeof LeadFeedItemSchema>

export const LeadFeedEntrySchema = Schema.Struct({
  previousTaskRevision: Schema.optionalKey(LeadRevisionSchema),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  term: LeadTermRefSchema,
  chain: LeadChainSchema,
  at: LeadLabelSchema,
  item: LeadFeedItemSchema,
}).annotate({
  description:
    "One position of an owner's feed, with the term that accepted it and the chain digest there: a record the lead accepted, a record it placed in its author's log but set aside with the reason, an object write it accepted, or the start of a term.",
})
export type LeadFeedEntry = Schema.Schema.Type<typeof LeadFeedEntrySchema>

export const leadTaskHolderKey = (taskId: string) => `task/${taskId}/holder`

export const LeadTaskHolderSchema = Schema.Struct({
  computer: ComputerIdSchema,
}).annotate({
  description:
    "What the lead reads of a Task's holder object to check a claim stamp: the computer holding it. Stage 3 adds what claims carry beyond it.",
})

const HOLDER_KEY_PATTERN = /^task\/(.+)\/holder$/u

export const leadTaskOfHolderKey = (key: string) =>
  HOLDER_KEY_PATTERN.exec(key)?.[1]

export const LEAD_HOLDER_GRACE_MS = 60_000

export const LEAD_CONNECTION_KEY_PREFIX = "lead-connection/"

export const leadConnectionKey = (computer: string) =>
  `${LEAD_CONNECTION_KEY_PREFIX}${computer}`

export const LeadConnectionStatementSchema = Schema.Struct({
  computer: ComputerIdSchema,
  state: Schema.Literals(["connected", "ended"]),
  at: Schema.String,
  removal: Schema.optionalKey(Schema.Literals(["told", "noted"])),
}).annotate({
  description:
    "The lead's own statement of one computer's connection to it for this owner: connected since at, or ended at at. Only the lead writes it; the lead's guard on a Task's holder and every computer's rank for claiming read it. removal is set once the person's members removed that computer: told when the lead ended its connection, or refused its dial, saying it was removed, so it has stopped and what it held is free at once; noted when the lead noted the removal while that computer was not connected to it, at being the time it noted it, so what it held is free once its connection has been ended for the holder grace from then.",
})
export type LeadConnectionStatement = Schema.Schema.Type<
  typeof LeadConnectionStatementSchema
>

export const LEAD_HANDOFF_KEY = "lead/handoff"

export const LeadHandoffSchema = Schema.Struct({
  to: ComputerIdSchema,
  term: LeadTermRefSchema,
  reason: Schema.String,
}).annotate({
  description:
    "The lead's planned move, written by the lead of term as the last entry of its term: the computer it hands the lead to, which starts the next term right after this entry, and why (sleep, quit, update or a return). Every computer reads it from the feed; a computer that follows the lead that wrote it follows the named computer next, and the lead accepts nothing after it.",
})
export type LeadHandoff = Schema.Schema.Type<typeof LeadHandoffSchema>

export const leadSpaceRulesKey = (spaceId: string) => `space/${spaceId}/rules`

const SPACE_RULES_KEY_PATTERN = /^space\/([^/]+)\/rules$/u

export const leadSpaceOfRulesKey = (key: string) =>
  SPACE_RULES_KEY_PATTERN.exec(key)?.[1]

const COMPUTER_STATUS_KEY_PATTERN = /^computer\/([^/]+)\/status$/u

export const leadComputerOfStatusKey = (key: string) =>
  COMPUTER_STATUS_KEY_PATTERN.exec(key)?.[1]

const COMPUTER_FOLDER_MIRRORS_KEY_PATTERN =
  /^computer\/([^/]+)\/folder-mirrors$/u

export const leadComputerOfFolderMirrorsKey = (key: string) =>
  COMPUTER_FOLDER_MIRRORS_KEY_PATTERN.exec(key)?.[1]

export const LeadComputerFolderMirrorEntrySchema = Schema.Struct({
  folderId: Schema.String.check(Schema.isMinLength(1)),
  localPath: Schema.String.check(Schema.isMinLength(1)),
  syncPolicy: Schema.Literals(["auto", "paused"]),
  syncState: Schema.Literals([
    "in_sync",
    "syncing",
    "ahead_local",
    "behind_lead",
    "dirty_conflict",
    "diverged_conflict",
    "missing_path",
    "paused",
    "error",
  ]),
  stateDetail: Schema.NullOr(Schema.String),
  conflictPaths: Schema.Array(Schema.String),
  lastSyncedVersionId: Schema.NullOr(Schema.String),
  lastSyncedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
})
export type LeadComputerFolderMirrorEntry = Schema.Schema.Type<
  typeof LeadComputerFolderMirrorEntrySchema
>

export const LeadComputerFolderMirrorsSchema = Schema.Struct({
  computerId: ComputerIdSchema,
  mirrors: Schema.Array(LeadComputerFolderMirrorEntrySchema),
  updatedAt: Schema.String,
}).annotate({
  description:
    "Read-only status summary of local disk folders synced by one computer, written exclusively by that computer.",
})
export type LeadComputerFolderMirrors = Schema.Schema.Type<
  typeof LeadComputerFolderMirrorsSchema
>

export const leadFolderHeadKey = (folderId: string) => `folder/${folderId}/head`

const FOLDER_HEAD_KEY_PATTERN = /^folder\/([^/]+)\/head$/u

export const leadFolderOfHeadKey = (key: string) =>
  FOLDER_HEAD_KEY_PATTERN.exec(key)?.[1]

export const LeadFolderHeadKindSchema = Schema.Literals([
  "folder.registered",
  "folder.head-advanced",
])
export type LeadFolderHeadKind = Schema.Schema.Type<
  typeof LeadFolderHeadKindSchema
>

const resourceRules = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "True when the Space uses scoped Folders or installed workflow requirements. False when a compatible writer clears the last one. Older writers omit this field.",
  }),
)

export const LeadFolderHeadValueSchema = Schema.Struct({
  resourceRules,
  entry: Schema.String.check(Schema.isMinLength(1)),
  kind: LeadFolderHeadKindSchema,
}).annotate({
  description:
    "A Folder's head pointer at its lead: the journal entry id and kind of the version-bearing record (folder.registered or folder.head-advanced) that holds the Folder's canonical version head.",
})

export const LeadSpaceAccessSchema = Schema.Struct({
  owner: LeadOwnerSchema,
  members: Schema.Array(LeadOwnerSchema),
}).annotate({
  description:
    "What the lead reads of a Space's rules object, under access, to check that an author who is not one of the owner's own computers may write in that Space: its owner and its members. A record by one of the owner's own computers passes, and an absent rules object sets nothing aside. No such author exists until a member's computer connects in a later stage.",
})

export const LeadSpaceRulesValueSchema = Schema.Struct({
  resourceRules,
  versionId: Schema.String.check(Schema.isMinLength(1)),
  access: LeadSpaceAccessSchema,
}).annotate({
  description:
    "A Space's rules object at its lead: the Space folder version id holding the Space's current rules and the active owner and member access list.",
})
export type LeadSpaceRulesValue = Schema.Schema.Type<
  typeof LeadSpaceRulesValueSchema
>

export const leadDigest = (text: string) =>
  `sha256:${bytesToHex(sha256(utf8ToBytes(text)))}`

export const leadCanonical = (
  value: LeadRecordBody | LeadWriteBody,
): Result.Result<string, string> => {
  if (!leadJsonDepthWithin(value.value, LEAD_MAX_JSON_DEPTH))
    return Result.fail(
      `A lead value is at most ${LEAD_MAX_JSON_DEPTH} levels deep.`,
    )
  return Result.try({
    try: () => canonicalJson(value),
    catch: (cause) =>
      cause instanceof Error ? cause.message : "Not canonical JSON.",
  })
}

export const leadChainAt = (input: {
  readonly previous: LeadChain | null
  readonly revision: number
  readonly term: LeadTermRef
  readonly at: string
  readonly item: LeadFeedItem
}): LeadChain =>
  leadDigest(
    canonicalJson({
      previous: input.previous,
      revision: input.revision,
      term: { term: input.term.term, lead: input.term.lead },
      at: input.at,
      item:
        input.item.kind === "write"
          ? {
              kind: input.item.kind,
              id: input.item.write.id,
              signature: input.item.write.signature,
            }
          : input.item.kind === "term"
            ? { kind: input.item.kind, term: input.item.term }
            : input.item.kind === "set_aside"
              ? {
                  kind: input.item.kind,
                  id: input.item.record.id,
                  signature: input.item.record.signature,
                  reason: input.item.reason,
                  message: input.item.message,
                }
              : {
                  kind: input.item.kind,
                  id: input.item.record.id,
                  signature: input.item.record.signature,
                },
    }),
  )

export const leadSignedText = (domain: string, id: string) => `${domain}\n${id}`
