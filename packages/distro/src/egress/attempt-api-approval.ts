import { Context, Effect, Layer, Ref, type Schema } from "effect"

type AttemptApiApprovalRequest = {
  readonly personId: string
  readonly taskId: string
  readonly attemptId: string
  readonly operationId: string
  readonly consequenceClass: string
  readonly call: Schema.Json
}

type AttemptApiApprovalOutcome = {
  readonly allowed: boolean
  readonly message?: string
}

type Approve = (
  request: AttemptApiApprovalRequest,
) => Effect.Effect<AttemptApiApprovalOutcome>

export class AttemptApiApprover extends Context.Service<
  AttemptApiApprover,
  {
    readonly install: (approve: Approve) => Effect.Effect<void>
    readonly approve: Approve
  }
>()("@outer/distro/AttemptApiApprover") {}

export const attemptApiApproverLayer = Layer.effect(
  AttemptApiApprover,
  Effect.gen(function* () {
    const installed = yield* Ref.make<Approve | undefined>(undefined)
    return AttemptApiApprover.of({
      install: (approve) => Ref.set(installed, approve),
      approve: (request) =>
        Ref.get(installed).pipe(
          Effect.flatMap((approve) =>
            approve === undefined
              ? Effect.succeed({
                  allowed: false,
                  message:
                    "No one on this computer can approve a Gateway API change yet.",
                })
              : approve(request),
          ),
        ),
    })
  }),
)
