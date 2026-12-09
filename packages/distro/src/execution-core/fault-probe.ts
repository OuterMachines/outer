import { Context, Effect, Option } from "effect"

type ExecutionCoreFaultPoint =
  | "run.acquired"
  | "run.refused"
  | "settle.gathered"
  | "settle.committed"
  | "steer.placed"
  | "stop.gathered"

type ExecutionCoreFaultSubject = {
  readonly taskId: string
  readonly attemptId: string
  readonly placeId?: string
  readonly reused?: boolean
}

export class ExecutionCoreFaultProbe extends Context.Service<
  ExecutionCoreFaultProbe,
  {
    readonly at: (
      point: ExecutionCoreFaultPoint,
      subject: ExecutionCoreFaultSubject,
    ) => Effect.Effect<void>
  }
>()("@outer/distro/ExecutionCoreFaultProbe") {}

export function executionCoreFaultAt(
  point: ExecutionCoreFaultPoint,
  subject: ExecutionCoreFaultSubject,
) {
  return Effect.serviceOption(ExecutionCoreFaultProbe).pipe(
    Effect.flatMap((probe) =>
      Option.isSome(probe) ? probe.value.at(point, subject) : Effect.void,
    ),
  )
}
