import { Clock, Context, Data, Duration, Effect } from "effect"

const ASKED_AFTER_MILLIS = 1_000
const ASKED_AGAIN_AFTER_MILLIS = 5_000
const STALLED_AFTER_MILLIS = 20_000
const STALLED_WAKE_MILLIS = 1_000
const TAKEN_CALL_SILENT_AFTER_MILLIS = 15_000
const CARRIED_IN_STREAM_FROM_BYTES = 262_144
const CARRIED_CHUNK_BYTES = 65_536
const ANSWER_BEGUN_BYTES = 4_096

export const PEER_LINK_ANSWERS_WITHIN_MILLIS = 5_000

export type PeerLinkAnswer =
  | { readonly kind: "answered"; readonly route: string | null }
  | { readonly kind: "silent" }
  | { readonly kind: "no-link" }

export type PeerCallProgress = {
  movedAt: number
  answeredBytes: number
  unansweredBefore: boolean
}

export type PeerCallWatch = {
  readonly progress: PeerCallProgress
  readonly link: Effect.Effect<PeerLinkAnswer>
  readonly worksForMillis: number
}

export class PeerCallStalled extends Data.TaggedError("PeerCallStalled")<{
  readonly quietMillis: number
}> {}

export class PeerCallUnanswered extends Data.TaggedError("PeerCallUnanswered")<{
  readonly message: string
}> {}

export const PeerCallMoved = Context.Reference<() => void>(
  "@outer/distro/PeerCallMoved",
  { defaultValue: () => () => undefined },
)

export const peerCallStalledInCause = (cause: unknown) => {
  let current = cause
  for (let depth = 0; depth < 8; depth++) {
    if (current instanceof PeerCallStalled) return current
    if (!(current instanceof Error)) return undefined
    current = current.cause
  }
  return undefined
}

export const makePeerCallProgress = Effect.map(
  Clock.currentTimeMillis,
  (now): PeerCallProgress => ({
    movedAt: now,
    answeredBytes: 0,
    unansweredBefore: false,
  }),
)

export const peerAnswerBegun = (progress: PeerCallProgress) =>
  progress.answeredBytes >= ANSWER_BEGUN_BYTES

const stalledAfterMillis = (
  watch: Pick<PeerCallWatch, "progress" | "worksForMillis">,
  phase: "carrying" | "answering",
) =>
  phase === "answering" && !peerAnswerBegun(watch.progress)
    ? Math.max(STALLED_AFTER_MILLIS, watch.worksForMillis)
    : STALLED_AFTER_MILLIS

export const watchPeerCall = (
  watch: PeerCallWatch,
  phase: "carrying" | "answering",
  answers: Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const { progress } = watch
    let answeredAt = Number.NEGATIVE_INFINITY
    let silentFrom = Number.POSITIVE_INFINITY
    for (;;) {
      const now = yield* Clock.currentTimeMillis
      const stalledAt = progress.movedAt + stalledAfterMillis(watch, phase)
      if (now >= stalledAt)
        return yield* new PeerCallStalled({
          quietMillis: now - progress.movedAt,
        })
      const askAt = Math.max(
        progress.movedAt + (progress.unansweredBefore ? 0 : ASKED_AFTER_MILLIS),
        answeredAt + ASKED_AGAIN_AFTER_MILLIS,
      )
      const due = Math.min(askAt, stalledAt)
      if (now < due) {
        yield* Effect.sleep(Duration.millis(due - now))
        const late = (yield* Clock.currentTimeMillis) - due
        if (late > STALLED_WAKE_MILLIS) progress.movedAt += late
        continue
      }
      const movedAt = progress.movedAt
      const answered = yield* answers
      const heardAt = yield* Clock.currentTimeMillis
      if (answered || progress.movedAt !== movedAt) {
        answeredAt = heardAt
        silentFrom = Number.POSITIVE_INFINITY
        continue
      }
      silentFrom = Math.min(silentFrom, now)
      const silentMillis = heardAt - silentFrom
      if (
        phase === "carrying" ||
        silentMillis >= TAKEN_CALL_SILENT_AFTER_MILLIS
      ) {
        progress.unansweredBefore = true
        return yield* new PeerCallUnanswered({
          message: `no answer within ${Math.round(silentMillis / 1000)}s`,
        })
      }
    }
  })

const inChunks = (bytes: Uint8Array, moved: () => void) => {
  let at = 0
  return new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        moved()
        if (at >= bytes.byteLength) {
          controller.close()
          return
        }
        controller.enqueue(bytes.subarray(at, at + CARRIED_CHUNK_BYTES))
        at += CARRIED_CHUNK_BYTES
      },
    },
    { highWaterMark: 1 },
  )
}

export const fetchWatched = (
  fetched: typeof globalThis.fetch,
  progress: PeerCallProgress,
): typeof globalThis.fetch =>
  Object.assign(
    (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const body = init?.body
      if (
        !(body instanceof Uint8Array) ||
        body.byteLength < CARRIED_IN_STREAM_FROM_BYTES
      )
        return fetched(input, init)
      const headers = new Headers(init?.headers)
      headers.set("content-length", String(body.byteLength))
      return fetched(input, {
        ...init,
        headers,
        keepalive: false,
        body: inChunks(body, () => {
          progress.movedAt = Date.now()
        }),
      })
    },
    { preconnect: fetched.preconnect },
  )
