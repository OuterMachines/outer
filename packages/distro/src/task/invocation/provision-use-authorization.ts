import { Clock, Effect } from "effect"
import type {
  AttemptProvisionAuthorityApi,
  ProvisionUsePurpose,
} from "#outer/task/invocation/attempt-provision-authority"

export function authorizeProvisionUse(input: {
  readonly provisionAuthority: AttemptProvisionAuthorityApi
  readonly taskId: string
  readonly purpose: ProvisionUsePurpose
  readonly evaluatedAt?: string
}) {
  return Effect.gen(function* () {
    yield* input.provisionAuthority.authorizeUse({
      taskId: input.taskId,
      purpose: input.purpose,
      evaluatedAt:
        input.evaluatedAt ??
        new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
  })
}
