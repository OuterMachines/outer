import { Cause } from "effect"
import { makeAttemptSchedulerMutableRuntimeState as makeKernelAttemptSchedulerMutableRuntimeState } from "@outer/invocation-kernel/scheduler/programs/runtime-supervision"
import { SchedulerLifecycleError } from "#outer/task/errors"

export function makeAttemptSchedulerMutableRuntimeState<SchedulerService>() {
  return makeKernelAttemptSchedulerMutableRuntimeState<
    SchedulerService,
    SchedulerLifecycleError
  >({
    makeLifecycleError: (cause) =>
      new SchedulerLifecycleError({
        message: `This computer's execution core failed to open: ${Cause.pretty(cause)}`,
        module: "task.scheduler",
        cause,
      }),
  })
}
