import {
  type RunnerError,
  RunnerErrorSchema,
} from "@outer/invocation-runtime-protocol"
import { classifySchedulerFailure } from "@outer/settlement"
import { Data, Schema } from "effect"

export class PlaceStartFailed extends Data.TaggedError("PlaceStartFailed")<{
  readonly message: string
  readonly cause: unknown
}> {}

export function startFailed(error: RunnerError): RunnerError {
  return { ...error, details: { ...error.details, startFailed: true } }
}

export function failedToStart(
  error: unknown,
): error is PlaceStartFailed | RunnerError {
  return (
    error instanceof PlaceStartFailed ||
    (Schema.is(RunnerErrorSchema)(error) &&
      error.details?.["startFailed"] === true)
  )
}

export function startFailureSummary(error: PlaceStartFailed | RunnerError) {
  return `The place could not start this Attempt: ${error.message}`
}

export const NEXT_PLACE_IS_DEFAULT =
  "The next place in the Task's list is its default place instead."

export const NO_PLACE_LEFT =
  "No other place in the Task's list could be its default place."

export const START_FAILED = classifySchedulerFailure({ kind: "start_failure" })
