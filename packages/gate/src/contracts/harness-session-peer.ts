import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import { Schema } from "effect"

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
