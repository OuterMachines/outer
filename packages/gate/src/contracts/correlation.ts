import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Schema } from "effect"

export const SERVED_WAKE_SELECTOR_SCHEMA_VERSION =
  "served-wake-selector.v1" as const

const CorrelationNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const CorrelationCorrelationIdSchema = CorrelationNonEmptyStringSchema

/**
 * Opaque host routing authority for one already-persisted served correlation.
 * It deliberately carries no root Task, Task, Invocation, Attempt, or run identity.
 */
export const ServedWakeSelectorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SERVED_WAKE_SELECTOR_SCHEMA_VERSION),
  correlationId: CorrelationCorrelationIdSchema,
})
export type ServedWakeSelector = Schema.Schema.Type<
  typeof ServedWakeSelectorSchema
>
export const decodeServedWakeSelector = (value: GatewayUnknownValue) =>
  Schema.decodeUnknownSync(ServedWakeSelectorSchema)(value, {
    onExcessProperty: "error",
  })
