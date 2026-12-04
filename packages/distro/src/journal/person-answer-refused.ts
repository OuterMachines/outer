import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { Clock, Effect, Option, Schema } from "effect"
import { Journal } from "#outer/journal/journal"
import { personAnswerRefusedKind } from "#outer/journal/person-answer-refused-kind"

const RefusedResultSchema = Schema.Struct({
  kind: Schema.Literal("refused"),
  message: Schema.NonEmptyString,
})

export function recordRefusedAnswer(input: {
  readonly person: ContextIdentityRef
  readonly commandId: string
  readonly requestId: string
  readonly requestTaskId: string
  readonly result: unknown
}) {
  return Effect.gen(function* () {
    const refused = Schema.decodeUnknownOption(RefusedResultSchema)(
      input.result,
    )
    if (Option.isNone(refused)) return
    const value = yield* personAnswerRefusedKind.encode({
      commandId: input.commandId,
      requestId: input.requestId,
      requestTaskId: input.requestTaskId,
      message: refused.value.message,
      refusedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    yield* (yield* Journal).commit({
      owner: input.person,
      kind: personAnswerRefusedKind.kind,
      subject: input.requestId,
      idempotencyKey: `${input.commandId}:refused`,
      input: value,
      author: { kind: "runtime", for: input.person },
      decide: Effect.succeed([
        {
          kind: personAnswerRefusedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
