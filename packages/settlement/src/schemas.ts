import { Schema } from "effect"

export const ExecutorClassSchema = Schema.Literals([
  "witnessed",
  "boundary_verified",
  "unconfined",
])
export type ExecutorClass = Schema.Schema.Type<typeof ExecutorClassSchema>

export const SettlementContentAddressSchema = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
  ),
)
export type SettlementContentAddress = Schema.Schema.Type<
  typeof SettlementContentAddressSchema
>

export const SettlementConsequenceClassSchema = Schema.Literals([
  "conversational",
  "read_only",
  "reversible",
  "consequential",
  "irreversible",
  "undeclared",
])
export type SettlementConsequenceClass = Schema.Schema.Type<
  typeof SettlementConsequenceClassSchema
>

export const SettlementFailureClassSchema = Schema.Literals([
  "authority_denied",
  "budget_exhausted",
  "provider_transient",
  "provider_permanent",
  "infrastructure_failure",
  "gate_failed",
  "start_failed",
  "unsafe",
  "program_failed",
])
export type SettlementFailureClass = Schema.Schema.Type<
  typeof SettlementFailureClassSchema
>
