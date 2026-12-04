import type {
  AdmittedAttemptProviderResult,
  AttemptProviderResult,
} from "@outer/invocation-kernel/scheduler/ports/admission"
import { makeAttemptProviderResultAdmission } from "@outer/invocation-kernel/scheduler/programs/provider-dispatch"
import { SchedulerProviderDispatchError } from "#outer/task/errors"

export type { AdmittedAttemptProviderResult, AttemptProviderResult }

export const admitAttemptProviderResult = makeAttemptProviderResultAdmission(
  (cause) =>
    new SchedulerProviderDispatchError({
      message:
        "Invocation provider returned a result that failed the host adapter contract.",
      module: "task.invocation.provider-dispatch",
      cause,
    }),
)
