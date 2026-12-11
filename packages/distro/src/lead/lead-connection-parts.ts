import { LeadConnectionPartSchema } from "@outer/gate/contracts/lead-clear"
import {
  LEAD_CONNECTION_MAX_MESSAGE_BYTES,
  LEAD_CONNECTION_PART_CHARACTERS,
} from "@outer/gate/contracts/lead-connection"
import { Context, Effect, Option, Schema, Semaphore } from "effect"

export const decodeLeadConnectionPart = Schema.decodeUnknownOption(
  LeadConnectionPartSchema,
)

type LeadConnectionPart = typeof LeadConnectionPartSchema.Type

const textBytes = (text: string) => Buffer.byteLength(text, "utf8")

export const leadConnectionFramesOf = (text: string): ReadonlyArray<string> => {
  if (text.length <= LEAD_CONNECTION_PART_CHARACTERS) return [text]
  const frames: Array<string> = []
  for (let at = 0; at < text.length; at += LEAD_CONNECTION_PART_CHARACTERS) {
    const end = at + LEAD_CONNECTION_PART_CHARACTERS
    frames.push(
      JSON.stringify({
        type: "part",
        text: text.slice(at, end),
        last: end >= text.length,
      }),
    )
  }
  return frames
}

export const LeadFolderContent = Context.Reference<boolean>(
  "@outer/distro/LeadFolderContent",
  { defaultValue: () => false },
)

export const asLeadFolderContent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, LeadFolderContent, true)

export const makeLeadConnectionWriter = (input: {
  readonly send: (piece: string) => Effect.Effect<void>
  readonly room: (bytes: number) => Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const ordered = yield* Semaphore.make(1)
    const parted = yield* Semaphore.make(1)
    const sendAll = (pieces: ReadonlyArray<string>) =>
      Effect.forEach(pieces, input.send, { discard: true })
    const inOrder = (made: Effect.Effect<string>) =>
      ordered.withPermits(1)(
        Effect.gen(function* () {
          const pieces = leadConnectionFramesOf(yield* made)
          return yield* pieces.length === 1
            ? sendAll(pieces)
            : parted.withPermits(1)(sendAll(pieces))
        }),
      )
    const urgentFrom = (made: Effect.Effect<string>, _likelyParted: boolean) =>
      inOrder(made)
    const urgent = (text: string) => inOrder(Effect.succeed(text))
    const alone = (text: string) =>
      text.length > LEAD_CONNECTION_PART_CHARACTERS
        ? urgent(text)
        : input.send(text)
    const bulk = (text: string) =>
      Effect.suspend(() => {
        const pieces = leadConnectionFramesOf(text)
        if (pieces.length === 1) {
          const piece = pieces[0]
          return piece === undefined
            ? Effect.void
            : input
                .room(textBytes(piece))
                .pipe(Effect.andThen(input.send(piece)))
        }
        return parted.withPermits(1)(
          Effect.gen(function* () {
            let sent = 0
            return yield* Effect.forEach(
              pieces,
              (piece) =>
                input.room(textBytes(piece)).pipe(
                  Effect.andThen(
                    Effect.uninterruptible(
                      input.send(piece).pipe(
                        Effect.tap(() =>
                          Effect.sync(() => {
                            sent += 1
                          }),
                        ),
                      ),
                    ),
                  ),
                ),
              { discard: true },
            ).pipe(
              Effect.onInterrupt(() =>
                sent > 0 && sent < pieces.length
                  ? sendAll(pieces.slice(sent))
                  : Effect.void,
              ),
            )
          }),
        )
      })
    return {
      urgent,
      urgentFrom,
      alone,
      bulk,
    }
  })

type LeadConnectionJoined =
  | {
      readonly kind: "frame"
      readonly text: string
      readonly bytes: number
      readonly lastBytes: number
    }
  | { readonly kind: "part"; readonly bytes: number }
  | { readonly kind: "too_large" }

export const makeLeadConnectionJoin = () => {
  let held: Array<string> = []
  let heldBytes = 0
  let heldText = 0
  return (
    text: string,
    part: Option.Option<LeadConnectionPart>,
  ): LeadConnectionJoined => {
    const bytes = textBytes(text)
    if (Option.isNone(part))
      return { kind: "frame", text, bytes, lastBytes: bytes }
    held.push(part.value.text)
    heldBytes += bytes
    heldText += textBytes(part.value.text)
    if (heldText > LEAD_CONNECTION_MAX_MESSAGE_BYTES) {
      held = []
      heldBytes = 0
      heldText = 0
      return { kind: "too_large" }
    }
    if (!part.value.last) return { kind: "part", bytes }
    const joined = {
      kind: "frame" as const,
      text: held.join(""),
      bytes: heldBytes,
      lastBytes: bytes,
    }
    held = []
    heldBytes = 0
    heldText = 0
    return joined
  }
}
