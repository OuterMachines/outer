import { Protocol } from "#services/protocol/index"
import {
  RuntimeSchedulerProviderService,
  type RuntimeSchedulerProviderServiceApi,
} from "#services/scheduler/service"
import {
  SCHEDULER_PROTOCOL_ID,
  SCHEDULER_PROTOCOL_VERSION,
  SchedulerLatestOccurrenceRequestSchema,
  SchedulerNextOccurrenceRequestSchema,
  SchedulerOccurrenceResponseSchema,
  SchedulerValidateRequestSchema,
  SchedulerValidateResponseSchema,
} from "#services/scheduler/types"

export const SchedulerProviderProtocol = Protocol.make({
  id: SCHEDULER_PROTOCOL_ID,
  version: SCHEDULER_PROTOCOL_VERSION,
  summary: "Pure schedule validation and occurrence computation.",
  operations: {
    validate: {
      summary: "Validate and normalize one bounded schedule.",
      request: SchedulerValidateRequestSchema,
      response: SchedulerValidateResponseSchema,
    },
    nextOccurrence: {
      summary: "The schedule's first time strictly after a time.",
      request: SchedulerNextOccurrenceRequestSchema,
      response: SchedulerOccurrenceResponseSchema,
    },
    latestOccurrence: {
      summary:
        "The schedule's last time strictly after one time and at or before another.",
      request: SchedulerLatestOccurrenceRequestSchema,
      response: SchedulerOccurrenceResponseSchema,
    },
  },
  runtimeService: RuntimeSchedulerProviderService,
  authority: [],
})

export {
  RuntimeSchedulerProviderService,
  type RuntimeSchedulerProviderServiceApi,
}
