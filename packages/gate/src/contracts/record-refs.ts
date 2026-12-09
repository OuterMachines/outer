import { Schema } from "effect"

const RefIdSchema = Schema.Trim.check(Schema.isMinLength(1))

const RefContentAddressSchema = RefIdSchema.check(
  Schema.makeFilter((value) =>
    /^sha256:[a-f0-9]{64}$/.test(value)
      ? undefined
      : "Expected a sha256 content address",
  ),
)

export const TaskRefSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  taskId: RefIdSchema,
})
export type TaskRef = Schema.Schema.Type<typeof TaskRefSchema>

export const TaskTurnRefSchema = Schema.Struct({
  kind: Schema.Literal("task_turn"),
  taskId: RefIdSchema,
  turnId: RefIdSchema,
})

export const TaskOutputRefSchema = Schema.Struct({
  kind: Schema.Literal("task_output"),
  taskId: RefIdSchema,
  outputId: RefIdSchema,
})

export const AttemptRefSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  taskId: RefIdSchema,
  attemptId: RefIdSchema,
})
export type AttemptRef = Schema.Schema.Type<typeof AttemptRefSchema>

export const EvidenceKindSchema = Schema.Literals([
  "fact",
  "artifact",
  "receipt",
  "diagnostic",
  "projection",
])

export const EvidenceRefSchema = Schema.Struct({
  kind: EvidenceKindSchema,
  taskId: RefIdSchema,
  evidenceId: RefIdSchema,
  contentAddress: Schema.optional(RefContentAddressSchema),
})
export type EvidenceRef = Schema.Schema.Type<typeof EvidenceRefSchema>

export const EvidenceAddressRefSchema = Schema.Struct({
  kind: Schema.Literal("evidence"),
  taskId: RefIdSchema,
  evidenceId: RefIdSchema,
})

export const ArtifactRefSchema = Schema.Struct({
  kind: Schema.Literal("artifact"),
  taskId: RefIdSchema,
  contentAddress: RefContentAddressSchema,
})
export type ArtifactRef = Schema.Schema.Type<typeof ArtifactRefSchema>

export const ReceiptRefSchema = Schema.Struct({
  kind: Schema.Literal("receipt"),
  taskId: RefIdSchema,
  receiptId: RefIdSchema,
})

export const AddressRefSchema = Schema.Union([
  TaskRefSchema,
  TaskTurnRefSchema,
  TaskOutputRefSchema,
  AttemptRefSchema,
  EvidenceAddressRefSchema,
  ArtifactRefSchema,
  ReceiptRefSchema,
])
export type AddressRef = Schema.Schema.Type<typeof AddressRefSchema>
