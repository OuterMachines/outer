import {
  TaskTriggerScheduleSchema,
  TaskTriggerTimeZoneSchema,
} from "@outer/gate/contracts/task-trigger"
import { Schema } from "effect"

export const SCHEDULER_PROTOCOL_ID = "outer.scheduler" as const
export const SCHEDULER_PROTOCOL_VERSION = "2.0.0" as const
export const SCHEDULER_PROTOCOL_RANGE = "^2.0.0" as const
export const SCHEDULER_REQUIRED_CLASS = "outer.scheduler" as const

const TimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC timestamp."
  }),
)
export const SchedulerTimeZoneSchema = TaskTriggerTimeZoneSchema

export const SchedulerScheduleSchema = TaskTriggerScheduleSchema
export type SchedulerSchedule = Schema.Schema.Type<
  typeof SchedulerScheduleSchema
>

export const SchedulerValidateRequestSchema = Schema.Struct({
  schedule: SchedulerScheduleSchema,
  timezone: SchedulerTimeZoneSchema,
})
export type SchedulerValidateRequest = Schema.Schema.Type<
  typeof SchedulerValidateRequestSchema
>

export const SchedulerValidateResponseSchema = Schema.Struct({
  valid: Schema.Literal(true),
  normalizedSchedule: SchedulerScheduleSchema,
  timezone: SchedulerTimeZoneSchema,
})
export type SchedulerValidateResponse = Schema.Schema.Type<
  typeof SchedulerValidateResponseSchema
>

export const SchedulerNextOccurrenceRequestSchema = Schema.Struct({
  schedule: SchedulerScheduleSchema,
  timezone: SchedulerTimeZoneSchema,
  after: TimestampSchema,
})
export type SchedulerNextOccurrenceRequest = Schema.Schema.Type<
  typeof SchedulerNextOccurrenceRequestSchema
>

export const SchedulerLatestOccurrenceRequestSchema = Schema.Struct({
  schedule: SchedulerScheduleSchema,
  timezone: SchedulerTimeZoneSchema,
  after: TimestampSchema,
  atOrBefore: TimestampSchema,
}).check(
  Schema.makeFilter((request) =>
    Date.parse(request.atOrBefore) < Date.parse(request.after)
      ? "The latest occurrence is looked for at or before a time after its start."
      : undefined,
  ),
)
export type SchedulerLatestOccurrenceRequest = Schema.Schema.Type<
  typeof SchedulerLatestOccurrenceRequestSchema
>

export const SchedulerOccurrenceResponseSchema = Schema.Struct({
  at: Schema.NullOr(TimestampSchema),
})
export type SchedulerOccurrenceResponse = Schema.Schema.Type<
  typeof SchedulerOccurrenceResponseSchema
>

export const SchedulerProviderCandidateSchema = Schema.Struct({
  providerRef: Schema.Trim.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512),
  ),
  protocolId: Schema.Literal(SCHEDULER_PROTOCOL_ID),
  active: Schema.Boolean,
})
export type SchedulerProviderCandidate = Schema.Schema.Type<
  typeof SchedulerProviderCandidateSchema
>
