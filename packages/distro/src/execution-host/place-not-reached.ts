import { Option, Schema } from "effect"

export function placeNotReached(name: string, reason: string) {
  return `${name} could not be reached: ${reason.replace(/\.+$/u, "")}. Nothing ran there or anywhere else.`
}

const CallNotReachedSchema = Schema.Struct({
  placeId: Schema.optional(Schema.String),
  operation: Schema.Struct({
    kind: Schema.String,
    offset: Schema.optional(Schema.Number),
  }),
})

export function placeCallNotReached(
  call: Schema.Schema.Type<typeof CallNotReachedSchema>,
  reason: string,
) {
  const { kind, offset } = call.operation
  const continuesEarlierWork =
    kind === "process.start"
      ? false
      : kind.startsWith("process.") ||
        (kind === "file.write" && offset !== undefined && offset > 0)
  return continuesEarlierWork
    ? undefined
    : {
        ok: false as const,
        code: "unreachable" as const,
        message: placeNotReached(call.placeId ?? "This Task's place", reason),
      }
}

export const placeCallNotHanded = (payload: unknown, reason: string) =>
  Option.flatMapNullishOr(
    Schema.decodeUnknownOption(CallNotReachedSchema)(payload),
    (call) => placeCallNotReached(call, reason),
  )
