import { Data } from "effect"

export class TaskRunsOnAnotherComputer extends Data.TaggedError(
  "TaskRunsOnAnotherComputer",
)<{
  readonly taskId: string
  readonly computerId: string
  readonly message: string
}> {}
