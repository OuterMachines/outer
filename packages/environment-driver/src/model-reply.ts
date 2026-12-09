import {
  matchesConversation,
  ScriptActionSchema,
  type ConversationMatchSchema,
  type ScriptedModelServer,
} from "#environment-driver/model-server"
import { Clock, Effect, Predicate, Schema } from "effect"
import { driverError } from "#environment-driver/contracts"

const NEXT_REQUEST_DEADLINE_MS = 30_000
const REPLY_TURN_END = "Sent."

const MessageBindingSchema = Schema.Struct({
  outer: Schema.Struct({
    message: Schema.Struct({
      actions: Schema.Array(Schema.Json),
      text: Schema.NonEmptyString,
    }),
  }),
})

type HeldRequest = Effect.Success<ScriptedModelServer["pending"]>[number]

export function nextTaskRequest<E>(input: {
  readonly model: Pick<ScriptedModelServer, "pending">
  readonly taskId: string
  readonly naming: (
    requests: ReadonlyArray<HeldRequest>,
  ) => Effect.Effect<ReadonlyArray<HeldRequest>, E>
  readonly match: typeof ConversationMatchSchema.Type | undefined
  readonly timeoutMs: number | undefined
}) {
  return Effect.gen(function* () {
    const timeoutMs = input.timeoutMs ?? NEXT_REQUEST_DEADLINE_MS
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    const look: Effect.Effect<string, ReturnType<typeof driverError> | E> =
      Effect.gen(function* () {
        const matched = (yield* input.model.pending).filter(
          (request) =>
            input.match === undefined ||
            matchesConversation(request.conversation, input.match),
        )
        const found =
          matched.length === 0 ? undefined : (yield* input.naming(matched))[0]
        if (found !== undefined) return found.requestId
        if ((yield* Clock.currentTimeMillis) >= deadline)
          return yield* driverError(
            "deadline_exceeded",
            `No model request of Task ${input.taskId} was held within ${timeoutMs} ms.`,
          )
        yield* Effect.sleep("100 millis")
        return yield* look
      })
    return yield* look
  })
}

function isJsonObject(value: Schema.Json): value is Schema.JsonObject {
  return Predicate.isObject(value) && !Array.isArray(value)
}

function withText(
  value: Schema.Json,
  sample: string,
  text: string,
): Schema.Json {
  if (typeof value === "string")
    return value === sample
      ? text
      : value.replaceAll(JSON.stringify(sample), JSON.stringify(text))
  if (Array.isArray(value))
    return value.map((entry) => withText(entry, sample, text))
  if (isJsonObject(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        withText(entry, sample, text),
      ]),
    )
  return value
}

export function replyActions(bindings: Schema.Json, text: string) {
  return Effect.gen(function* () {
    const binding = yield* Schema.decodeUnknownEffect(MessageBindingSchema)(
      bindings,
    ).pipe(
      Effect.mapError(() =>
        driverError(
          "unavailable",
          "This environment's harness declares no message binding at /outer/message.",
        ),
      ),
    )
    const message = binding.outer.message
    return {
      message: yield* Schema.decodeUnknownEffect(
        Schema.Array(ScriptActionSchema),
      )(withText(message.actions, message.text, text)).pipe(
        Effect.mapError(() =>
          driverError(
            "unavailable",
            "This environment's harness message binding is not a list of model actions.",
          ),
        ),
      ),
      end: [{ say: REPLY_TURN_END }],
    }
  })
}
