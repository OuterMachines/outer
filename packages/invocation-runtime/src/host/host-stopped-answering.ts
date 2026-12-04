import type { RunnerHostRpcMethod } from "@outer/invocation-runtime-protocol"
import { Data, Option } from "effect"

export class RunnerHostStoppedAnswering extends Data.TaggedError(
  "RunnerHostStoppedAnswering",
)<{
  readonly message: string
  readonly method: RunnerHostRpcMethod
}> {}

export function hostStoppedAnsweringIn(
  cause: unknown,
): Option.Option<RunnerHostStoppedAnswering> {
  if (cause instanceof RunnerHostStoppedAnswering) return Option.some(cause)
  return cause instanceof Error
    ? hostStoppedAnsweringIn(cause.cause)
    : Option.none()
}
