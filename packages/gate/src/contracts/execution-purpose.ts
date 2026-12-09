import { Schema } from "effect"

export const UtilityExecutionPurposeSchema = Schema.Literals([
  "permission_authorization",
  "re_decomposition",
])
export type UtilityExecutionPurpose = Schema.Schema.Type<
  typeof UtilityExecutionPurposeSchema
>

export const ExecutionPurposeSchema = Schema.Union([
  Schema.Literal("task"),
  UtilityExecutionPurposeSchema,
])
export type ExecutionPurpose = Schema.Schema.Type<typeof ExecutionPurposeSchema>

export const PrimaryTaskExecutionPurposeSchema = Schema.Struct({
  executionKind: Schema.Literal("primary_task"),
  executionPurpose: Schema.Literal("task"),
})

export const UtilityExecutionPurposeSelectionSchema = Schema.Struct({
  executionKind: Schema.Literal("utility"),
  executionPurpose: UtilityExecutionPurposeSchema,
})

export const ExecutionPurposeSelectionSchema = Schema.Union([
  PrimaryTaskExecutionPurposeSchema,
  UtilityExecutionPurposeSelectionSchema,
])
export type ExecutionPurposeSelection = Schema.Schema.Type<
  typeof ExecutionPurposeSelectionSchema
>

export function executionPurposeSelectionsEqual(
  left: ExecutionPurposeSelection,
  right: ExecutionPurposeSelection,
): boolean {
  return (
    left.executionKind === right.executionKind &&
    left.executionPurpose === right.executionPurpose
  )
}
