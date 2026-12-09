import { Schema } from "effect"

export const EvidenceVisibilitySchema = Schema.Literals([
  "private",
  "task",
  "space",
  "shared",
  "administrator",
])
export type EvidenceVisibility = Schema.Schema.Type<
  typeof EvidenceVisibilitySchema
>
