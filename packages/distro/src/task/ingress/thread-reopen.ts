import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { Clock, Data, Effect, Option } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import {
  TurnIntake,
  TurnIntakeError,
  type TurnIntakeInput,
} from "#outer/task/ingress/turn-intake"

export class ThreadOpen extends Data.TaggedError("ThreadOpen")<{
  readonly message: string
}> {}

export function reopenThread(input: {
  readonly person: ContextIdentityRef
  readonly sentBy: TurnIntakeInput["sentBy"]
  readonly taskId: string
  readonly key: string
  readonly text: string
  readonly clientMessageId?: string
}) {
  return Effect.gen(function* () {
    const intake = yield* TurnIntake
    const turn: TurnIntakeInput = {
      key: input.key,
      author: input.person,
      to: { kind: "task", taskId: input.taskId },
      origin: { kind: "external", source: "task.reopen" },
      sentBy: input.sentBy,
      submission: {
        kind: "prompt",
        parts: [{ kind: "text", text: input.text }],
        ...(input.clientMessageId === undefined
          ? {}
          : { metadata: { clientMessageId: input.clientMessageId } }),
      },
      requestedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      start: { kind: "agent" },
    }
    const thread = yield* (yield* ConversationReader).thread(input.taskId).pipe(
      Effect.mapError(
        (cause) =>
          new TurnIntakeError({
            code: "failed",
            message: "The thread could not be read.",
            cause,
          }),
      ),
    )
    if (thread.resolved) return yield* intake.submit(turn)
    if (thread.tasks.length > 1) {
      const replayed = yield* intake.admitted(turn).pipe(
        Effect.catchIf(
          (refused) => refused.code === "conflict",
          () => Effect.succeed(Option.none()),
        ),
      )
      if (Option.isSome(replayed)) return replayed.value
    }
    return yield* new ThreadOpen({
      message:
        "thread_open: this thread is not resolved, so a reply goes to it as a turn; nothing was reopened.",
    })
  })
}
