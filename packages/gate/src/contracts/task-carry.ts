import {
  RecipientEnvelopeCiphertextSchema,
  RecipientEnvelopeParametersSchema,
} from "@outer/gate/contracts/recipient-envelope"
import { Schema } from "effect"
import {
  HARNESS_SESSION_MAX_ATTEMPTS,
  HARNESS_SESSION_MAX_BYTES,
  HARNESS_SESSION_MAX_FILES,
  HARNESS_SESSION_MAX_VALUES,
  TASK_COPY_CARRIED_MAX_COPIES,
  TaskCopyCarriedSchema,
} from "@outer/gate/contracts/harness-session-peer"
import {
  LeadContentAddressSchema,
  LeadVersionSchema,
} from "@outer/gate/contracts/lead"

export const TASK_CARRY_SCHEMA = "task-carry.v2"
export const TASK_CARRY_MANIFEST_SCHEMA = "task-carry-manifest.v1"
export const TASK_CARRY_PIECES_SCHEMA = "task-carry-pieces.v1"
export const TASK_CARRY_KEY_INFO = "outer.task-carry.key.v1"
export const TASK_CARRY_PIECE_BYTES = 1_048_576
export const TASK_CARRY_SESSION_FOLDER = "/outer-carried-harness-session"

export { leadTaskOfCarryKey } from "@outer/gate/contracts/lead-clear"

export const leadTaskCarryKey = (taskId: string) => `task/${taskId}/carry`

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(4096))
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))
const Pieces = Schema.Array(LeadContentAddressSchema)

export const TaskCarryKeySealedSchema = Schema.Struct({
  computer: Text,
  parameters: RecipientEnvelopeParametersSchema,
  ciphertext: RecipientEnvelopeCiphertextSchema,
}).annotate({
  description:
    "The Task's carry key sealed to one of the computers that can claim the Task, by that computer's recipient key, so only those computers can open what the lead holds.",
})
export type TaskCarryKeySealed = Schema.Schema.Type<
  typeof TaskCarryKeySealedSchema
>

export const TaskCarryRefSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  size: Count,
})
export type TaskCarryRef = Schema.Schema.Type<typeof TaskCarryRefSchema>

export const TaskCarrySchema = Schema.Struct({
  schema: Schema.Literal(TASK_CARRY_SCHEMA),
  from: Text,
  claim: Schema.NullOr(LeadVersionSchema),
  writtenAt: Text,
  keys: Schema.Array(TaskCarryKeySealedSchema).check(Schema.isMaxLength(256)),
  manifest: Schema.NullOr(TaskCarryRefSchema),
  pieces: Schema.NullOr(TaskCarryRefSchema),
  missed: Schema.optionalKey(
    Schema.Struct({
      from: Text,
      claim: LeadVersionSchema,
      why: Text,
    }),
  ),
}).annotate({
  description:
    "What a Task needs to go on, as the computer that held it left it at the lead under the object task/<taskId>/carry: who wrote it and under which claim, the Task's key sealed to each computer that can claim it, and the addresses of its sealed manifest and of the list of sealed pieces the manifest names. Everything else is inside the manifest. missed says that a later holder released the Task before it could leave its own state here, under which claim and why, so the next holder goes on from what this carry holds and tells the Task what stayed on that computer. The carry is written only by the computer holding the Task, and only when the lead holds every piece the list names.",
})
export type TaskCarry = Schema.Schema.Type<typeof TaskCarrySchema>

export const TaskCarryPiecesSchema = Schema.Struct({
  schema: Schema.Literal(TASK_CARRY_PIECES_SCHEMA),
  task: Text,
  pieces: Pieces,
}).annotate({
  description:
    "The addresses of every sealed piece a carry's manifest names and of the roots of the versions of the Task's Folder branches it carries, and nothing else, so the lead can check it holds them all before it takes the carry, and keep what the newest carry of a Task names and let go of the rest. It names its Task, so two Tasks never share a list.",
})
export type TaskCarryPieces = Schema.Schema.Type<typeof TaskCarryPiecesSchema>

export const TaskCarryPieceSchema = Schema.Struct({
  address: LeadContentAddressSchema,
  digest: Digest,
  size: Count.check(Schema.isLessThanOrEqualTo(TASK_CARRY_PIECE_BYTES)),
})
export type TaskCarryPiece = Schema.Schema.Type<typeof TaskCarryPieceSchema>

const PiecedSchema = Schema.Struct({
  size: Count.check(Schema.isLessThanOrEqualTo(HARNESS_SESSION_MAX_BYTES)),
  digest: Digest,
  pieces: Schema.Array(TaskCarryPieceSchema),
})

export const TaskCarryStayedSchema = Schema.Struct({
  session: Schema.Boolean,
  values: Schema.Boolean,
  checkouts: Schema.Boolean,
  folders: Schema.Array(Text).check(
    Schema.isMaxLength(TASK_COPY_CARRIED_MAX_COPIES),
  ),
  why: Schema.NullOr(Text),
})
export type TaskCarryStayed = Schema.Schema.Type<typeof TaskCarryStayedSchema>

export const TaskCarryManifestSchema = Schema.Struct({
  schema: Schema.Literal(TASK_CARRY_MANIFEST_SCHEMA),
  session: Schema.NullOr(
    Schema.Struct({
      executorId: Text,
      attempts: Schema.Array(Text).check(
        Schema.isMaxLength(HARNESS_SESSION_MAX_ATTEMPTS),
      ),
      folder: Text,
      files: Schema.Array(
        Schema.Struct({ path: Text, ...PiecedSchema.fields }),
      ).check(Schema.isMaxLength(HARNESS_SESSION_MAX_FILES)),
    }),
  ),
  values: Schema.Array(
    Schema.Struct({
      key: Text.check(Schema.isPattern(/^[^{}\s]+$/u)),
      attemptId: Text,
      storedAt: Text,
      ...PiecedSchema.fields,
    }),
  ).check(Schema.isMaxLength(HARNESS_SESSION_MAX_VALUES)),
  copies: Schema.Array(TaskCopyCarriedSchema).check(
    Schema.isMaxLength(TASK_COPY_CARRIED_MAX_COPIES),
  ),
  entries: Schema.Array(PiecedSchema),
  roots: Pieces,
  checkouts: Schema.Array(Text).check(Schema.isMaxLength(256)),
  busy: Schema.NullOr(
    Schema.Struct({
      places: Schema.Array(Text).check(Schema.isMaxLength(256)),
      unknownOn: Schema.Array(Text).check(Schema.isMaxLength(256)),
    }),
  ),
  recipients: Schema.Array(Text).check(Schema.isMaxLength(256)),
  stayed: TaskCarryStayedSchema,
}).annotate({
  description:
    "The sealed manifest of a carry: the harness session's files, the stored values and the account files the Task's copies changed, each as the sealed pieces of its bytes; the Task's branches of Folders and the roots of their versions; the places the Task's copies are checked out in, as placeId@computerId, which stay when any copy stays, since a place checked out on the other computer would be given a folder without that copy's edits; the places the Task has processes, background jobs or terminals running in (busy.places, as placeId@computerId) and the computers where that is not known (busy.unknownOn), or null when the computer that wrote it could not tell; and what stayed on the computer that wrote it, by name, with why. A session file under sessions/ is carried with the session's folder on the computer that wrote it replaced by TASK_CARRY_SESSION_FOLDER, so the same text is the same pieces on every computer.",
})
export type TaskCarryManifest = Schema.Schema.Type<
  typeof TaskCarryManifestSchema
>
