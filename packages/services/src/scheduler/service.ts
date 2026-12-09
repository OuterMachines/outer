import { Data, type Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  SchedulerLatestOccurrenceRequest,
  SchedulerNextOccurrenceRequest,
  SchedulerOccurrenceResponse,
  SchedulerValidateRequest,
  SchedulerValidateResponse,
} from "#services/scheduler/types"

export class SchedulerProviderError extends Data.TaggedError(
  "SchedulerProviderError",
)<{
  readonly code: "invalid_schedule" | "unsupported_schedule" | "failure"
  readonly message: string
  readonly cause?: unknown
}> {}

export type RuntimeSchedulerProviderServiceApi = {
  readonly validate: (
    input: SchedulerValidateRequest,
  ) => Effect.Effect<SchedulerValidateResponse, SchedulerProviderError>
  readonly nextOccurrence: (
    input: SchedulerNextOccurrenceRequest,
  ) => Effect.Effect<SchedulerOccurrenceResponse, SchedulerProviderError>
  readonly latestOccurrence: (
    input: SchedulerLatestOccurrenceRequest,
  ) => Effect.Effect<SchedulerOccurrenceResponse, SchedulerProviderError>
}

export class RuntimeSchedulerProviderService extends EffectContext.Service<
  RuntimeSchedulerProviderService,
  RuntimeSchedulerProviderServiceApi
>()("@outer/services/RuntimeSchedulerProviderService") {}
