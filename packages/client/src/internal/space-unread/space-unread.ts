import { Effect, Option, Schema } from "effect"

const SPACE_SEEN_KEY = "outer.space-seen.v1"

const SpaceSeenSchema = Schema.Record(Schema.String, Schema.String)
type SpaceSeen = typeof SpaceSeenSchema.Type

const SpaceSeenJsonSchema = Schema.fromJsonString(SpaceSeenSchema)

export const readSpaceSeen = (): SpaceSeen =>
  Effect.runSync(
    Effect.try(() => globalThis.localStorage.getItem(SPACE_SEEN_KEY)).pipe(
      Effect.map((text) =>
        Option.getOrElse(
          Schema.decodeUnknownOption(SpaceSeenJsonSchema)(text),
          (): SpaceSeen => ({}),
        ),
      ),
      Effect.orElseSucceed((): SpaceSeen => ({})),
    ),
  )

export const writeSpaceSeen = (seen: SpaceSeen): void =>
  Effect.runSync(
    Effect.try(() =>
      globalThis.localStorage.setItem(
        SPACE_SEEN_KEY,
        Schema.encodeSync(SpaceSeenJsonSchema)(seen),
      ),
    ).pipe(Effect.ignore),
  )

export const settleSpaceSeen = (input: {
  readonly seen: SpaceSeen
  readonly spaces: ReadonlyArray<string>
  readonly lastMessages: ReadonlyArray<{
    readonly space: string
    readonly at: string
  }>
  readonly shown: ReadonlyArray<string | undefined>
}): SpaceSeen => {
  let next = input.seen
  for (const space of input.spaces) {
    if (
      next[space] !== undefined ||
      input.lastMessages.some((message) => message.space === space)
    )
      continue
    next = { ...next, [space]: "" }
  }
  for (const message of input.lastMessages) {
    const seenAt = next[message.space]
    const caughtUp = seenAt === undefined || input.shown.includes(message.space)
    if (!caughtUp || (seenAt !== undefined && seenAt >= message.at)) continue
    next = { ...next, [message.space]: message.at }
  }
  return next
}

export const spaceUnread = (input: {
  readonly seen: SpaceSeen
  readonly lastMessages: ReadonlyArray<{
    readonly space: string
    readonly at: string
  }>
  readonly space: string
}): boolean => {
  const last = input.lastMessages.find(
    (message) => message.space === input.space,
  )
  const seenAt = input.seen[input.space]
  return last !== undefined && seenAt !== undefined && last.at > seenAt
}
