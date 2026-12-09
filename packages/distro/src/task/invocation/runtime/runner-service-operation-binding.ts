import type { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { Context, Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"

export type RunnerServiceOperationServices = TaskSpaceAccess | Crypto.Crypto

export type RunnerServiceOperationBinding = {
  readonly services: Context.Context<RunnerServiceOperationServices>
}

export const captureRunnerServiceOperationBinding = Effect.gen(function* () {
  return {
    services: yield* Effect.context<RunnerServiceOperationServices>(),
  }
})
