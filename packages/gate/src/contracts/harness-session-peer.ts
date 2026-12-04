import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { Schema } from "effect"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"

export const HARNESS_SESSION_PEER_PATH =
  "/gateway/v1/computers/harness-sessions"
export const HARNESS_SESSION_PEER_SCHEMA_VERSION = "harness-session-peer.v1"
export const HARNESS_SESSION_PIECE_BYTES = 4 * 1_048_576
export const HARNESS_SESSION_MAX_BYTES = 256 * 1_048_576
export const HARNESS_SESSION_MAX_FILES = 4096
export const HARNESS_SESSION_MAX_ATTEMPTS = 4096
export const HARNESS_SESSION_MAX_VALUES = 1024
export const TASK_COPY_CARRIED_MAX_ENTRIES = 32768
export const TASK_COPY_CARRIED_MAX_COPIES = 64
export const TASK_BRANCH_MAX_MOVES = 64
export const TASK_BRANCH_MAX_ARRIVALS = 256

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(4096))
const LeftOutFolder = Text.check(
  Schema.makeFilter((folder) =>
    folder.startsWith("/") ||
    folder.includes("\\") ||
    folder
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
      ? "A left-out folder is a path relative to the folder's root, with no empty, . or .. part."
      : undefined,
  ),
)
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))

export const HarnessSessionFileSchema = Schema.Struct({
  path: Text,
  contentDigest: Digest,
  byteLength: Count.check(
    Schema.isLessThanOrEqualTo(HARNESS_SESSION_MAX_BYTES),
  ),
})
export type HarnessSessionFile = Schema.Schema.Type<
  typeof HarnessSessionFileSchema
>

export const HarnessSessionHeldSchema = Schema.Struct({
  executorId: Text,
  attempts: Schema.Array(Text).check(
    Schema.isMaxLength(HARNESS_SESSION_MAX_ATTEMPTS),
  ),
  folder: Text,
  files: Schema.Array(HarnessSessionFileSchema).check(
    Schema.isMaxLength(HARNESS_SESSION_MAX_FILES),
  ),
})
export type HarnessSessionHeld = Schema.Schema.Type<
  typeof HarnessSessionHeldSchema
>

export const TaskCopyCarriedEntrySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("directory"), path: Text }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    path: Text,
    mode: Count.check(Schema.isLessThanOrEqualTo(0o7777)),
    contentDigest: Digest,
    byteLength: Count.check(
      Schema.isLessThanOrEqualTo(HARNESS_SESSION_MAX_BYTES),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("symlink"), path: Text, target: Text }),
])
export type TaskCopyCarriedEntry = Schema.Schema.Type<
  typeof TaskCopyCarriedEntrySchema
>

export const TaskBranchArrivalSchema = Schema.Struct({
  arrivalId: Text,
  childTaskId: Text,
  proposalVersionId: Text,
  baseVersionId: Text,
  versionId: Text,
  createdAt: Text,
}).annotate({
  description:
    "Work another Task merged into this Task's branch and this Task has not pulled yet: the version that Task merged, the version of the branch it lay on and the version it made, and when it arrived.",
})

export const TaskBranchCarriedSchema = Schema.Struct({
  kind: Schema.Literals(["copy", "held"]),
  baseVersionId: Text,
  sealedVersionId: Schema.optional(Text),
  takenUpFrom: Schema.optional(
    Schema.Array(Text).check(Schema.isMaxLength(TASK_BRANCH_MAX_MOVES)),
  ),
  arrivals: Schema.optional(
    Schema.Array(TaskBranchArrivalSchema).check(
      Schema.isMaxLength(TASK_BRANCH_MAX_ARRIVALS),
    ),
  ),
}).annotate({
  description:
    "The Task's branch of a Folder by the versions it lies on: the version its copy, or its changes made without a checkout, are based on, the one version that holds what it changed in both, absent when it changed nothing, the version it was taken up from on each computer it moved to, oldest first, so a computer that kept a copy of its own knows what changed there since the branch left, and the work other Tasks merged into the branch that it has not pulled. A copy is a checkout's working copy, with what the Task wrote outside the checkout among the folders it leaves out; held is what the Task wrote with no checkout, each file based on the version its sealed version names for it.",
})
export type TaskBranchCarried = Schema.Schema.Type<
  typeof TaskBranchCarriedSchema
>

export const TaskCopyCarriedSchema = Schema.Struct({
  folderId: Text,
  entries: Schema.Array(TaskCopyCarriedEntrySchema).check(
    Schema.isMaxLength(TASK_COPY_CARRIED_MAX_ENTRIES),
  ),
  leftOut: Schema.optional(
    Schema.Array(LeftOutFolder).check(Schema.isMaxLength(64)),
  ),
  branch: Schema.optional(TaskBranchCarriedSchema),
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type TaskCopyCarried = Schema.Schema.Type<typeof TaskCopyCarriedSchema>

export const TaskValueCarriedSchema = Schema.Struct({
  key: Text.check(Schema.isPattern(/^[^{}\s]+$/u)),
  attemptId: Text,
  storedAt: Text,
  contentDigest: Digest,
  byteLength: Count.check(
    Schema.isLessThanOrEqualTo(HARNESS_SESSION_MAX_BYTES),
  ),
}).annotate({
  description:
    "One value the Task stored with store(key, value): its key, the Attempt that stored it and when, and the digest and length of its JSON text, which the pieces carry.",
})
export type TaskValueCarried = Schema.Schema.Type<typeof TaskValueCarriedSchema>

export const HarnessSessionOfferSchema = Schema.Struct({
  session: Schema.optional(HarnessSessionHeldSchema),
  values: Schema.optional(
    Schema.Array(TaskValueCarriedSchema).check(
      Schema.isMaxLength(HARNESS_SESSION_MAX_VALUES),
    ),
  ).annotate({
    description:
      "The values the Task stored with store(key, value), which its programs load on their next run, such as a listener's map of the threads it started, so they go on from where they were on the offering computer.",
  }),
  copies: Schema.Array(TaskCopyCarriedSchema).check(
    Schema.isMaxLength(TASK_COPY_CARRIED_MAX_COPIES),
  ),
  checkouts: Schema.optional(Schema.Array(Text).check(Schema.isMaxLength(64))),
  heldBack: Schema.optional(
    Schema.Array(Text).check(Schema.isMaxLength(TASK_COPY_CARRIED_MAX_COPIES)),
  ).annotate({
    description:
      "The names of the folders whose copies of the Task stay on the offering computer with their edits, so the Task's next turn on the asked computer is told they are not there.",
  }),
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type HarnessSessionOffer = Schema.Schema.Type<
  typeof HarnessSessionOfferSchema
>

export const HarnessSessionPeerActionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("offer"),
    carryId: Text,
    offer: HarnessSessionOfferSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("piece"),
    carryId: Text,
    contentDigest: Digest,
    offset: Count,
    data: Schema.String.check(
      Schema.isMaxLength(Math.ceil(HARNESS_SESSION_PIECE_BYTES / 3) * 4),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("commit"), carryId: Text }),
])
export type HarnessSessionPeerAction = Schema.Schema.Type<
  typeof HarnessSessionPeerActionSchema
>

export const HarnessSessionPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(HARNESS_SESSION_PEER_SCHEMA_VERSION),
  person: ContextIdentityRefSchema,
  taskId: Text,
  action: HarnessSessionPeerActionSchema,
}).annotate({
  description:
    "The computer a Task thought on hands that Task's harness session (the files its harness keeps between turns, such as Pi's session file or Codex's rollout), the values its programs stored and the Task's branch of each Folder it checked out to the computer taking the Task's seat, so the Task's next turn there continues the same conversation on the same files: an offer names the session's files and the Attempts it holds, the stored values and, for each copy, the versions its branch lies on, with the entries of its account files when the Task changed them; the pieces carry the files the asked computer lacks, the asked computer brings the versions it lacks, and the commit keeps it all for the Task's next turn there. Entries that come with no branch are a whole copy from an older Outer, whose base is not known, and are not taken up.",
})
export type HarnessSessionPeerRequest = Schema.Schema.Type<
  typeof HarnessSessionPeerRequestSchema
>

export const HarnessSessionPeerReplySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("need"),
    contentDigests: Schema.Array(Digest).check(
      Schema.isMaxLength(
        HARNESS_SESSION_MAX_FILES + TASK_COPY_CARRIED_MAX_ENTRIES,
      ),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("stored") }),
  Schema.Struct({ kind: Schema.Literal("kept") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    reason: Schema.String.check(Schema.isMaxLength(2048)),
  }),
]).annotate({
  description:
    "Which of the offered files the asked computer still needs, that a piece was stored, that the session is kept for the Task's next turn there, or why it was refused.",
})
export type HarnessSessionPeerReply = Schema.Schema.Type<
  typeof HarnessSessionPeerReplySchema
>
