import {
  CALL_MEDIA_ANSWER_WAIT_SECONDS,
  CALL_MEDIA_LIVE_WAIT_SECONDS,
} from "@outer/gate/contracts/call-media"
import { TASK_SCHEMA_VERSION } from "@outer/gate/contracts/task"
import type {
  RunnerVoiceCallPayload,
  RunnerVoiceCallResult,
} from "@outer/services/sandbox"
import {
  Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Option,
  Queue,
  Schedule,
} from "effect"
import { TYPED_BY_PERSON_KEY } from "#outer/conversation/typed-by-person"
import {
  CALL_END_METADATA_KEY,
  type CallEnd,
  callEndTurnId,
} from "#outer/task/core/call-end"
import type { TaskCommandServiceApi } from "#outer/task/commands/service"

type LiveCallMedia = {
  readonly offers: Queue.Queue<string>
  readonly answers: Queue.Queue<string>
  answered: boolean
  exchanging: boolean
  renewals: number
}

const liveCalls = new Map<string, LiveCallMedia>()

const openings = new Map<string, Set<Deferred.Deferred<void>>>()

export class LiveCallMediaError extends Data.TaggedError("LiveCallMediaError")<{
  readonly code: "not_live" | "unanswered" | "already_offered"
  readonly message: string
}> {}

export function openLiveCall(attemptId: string) {
  return Effect.gen(function* () {
    if (liveCalls.has(attemptId)) return
    liveCalls.set(attemptId, {
      offers: yield* Queue.unbounded<string>(),
      answers: yield* Queue.unbounded<string>(),
      answered: false,
      exchanging: false,
      renewals: 0,
    })
    const waiting = openings.get(attemptId)
    openings.delete(attemptId)
    for (const opened of waiting ?? [])
      yield* Deferred.succeed(opened, undefined)
  })
}

function untilLiveCallOpens(attemptId: string) {
  return Effect.gen(function* () {
    if (liveCalls.has(attemptId)) return
    const opened = yield* Deferred.make<void>()
    const waiting = openings.get(attemptId) ?? new Set()
    openings.set(attemptId, waiting)
    waiting.add(opened)
    yield* Deferred.await(opened).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          waiting.delete(opened)
          if (waiting.size === 0 && openings.get(attemptId) === waiting)
            openings.delete(attemptId)
        }),
      ),
    )
  })
}

export function closeLiveCall(attemptId: string) {
  return Effect.gen(function* () {
    const waiting = openings.get(attemptId)
    openings.delete(attemptId)
    for (const opened of waiting ?? [])
      yield* Deferred.succeed(opened, undefined)
    const media = liveCalls.get(attemptId)
    if (media === undefined) return
    liveCalls.delete(attemptId)
    yield* Queue.shutdown(media.offers)
    yield* Queue.shutdown(media.answers)
  })
}

export function isLiveCall(attemptId: string) {
  return liveCalls.has(attemptId)
}

function liveCall(
  attemptId: string,
): Effect.Effect<LiveCallMedia, LiveCallMediaError> {
  return Effect.suspend(() => {
    const media = liveCalls.get(attemptId)
    return media === undefined
      ? Effect.fail(
          new LiveCallMediaError({
            code: "not_live",
            message: `Attempt ${attemptId} is not a running call on this computer.`,
          }),
        )
      : Effect.succeed(media)
  })
}

function liveCallOnceOpen(input: {
  readonly attemptId: string
  readonly attemptEnded: Effect.Effect<boolean>
}) {
  const opened = untilLiveCallOpens(input.attemptId).pipe(
    Effect.andThen(liveCall(input.attemptId)),
  )
  const attemptEnded = input.attemptEnded.pipe(
    Effect.repeat({
      until: (ended) => ended,
      schedule: Schedule.spaced("2 seconds"),
    }),
    Effect.andThen(liveCall(input.attemptId)),
  )
  return Effect.raceFirst(opened, attemptEnded).pipe(
    Effect.timeoutOption(`${CALL_MEDIA_LIVE_WAIT_SECONDS} seconds`),
    Effect.flatMap(
      Option.match({
        onNone: () => liveCall(input.attemptId),
        onSome: Effect.succeed,
      }),
    ),
  )
}

export function exchangeLiveCallMedia(input: {
  readonly attemptId: string
  readonly offer: string
  readonly attemptEnded: Effect.Effect<boolean>
}) {
  return Effect.gen(function* () {
    const media = yield* liveCallOnceOpen(input)
    if (media.answered || media.exchanging)
      return yield* Effect.fail(
        new LiveCallMediaError({
          code: "already_offered",
          message: `The call in Attempt ${input.attemptId} already has its media handshake.`,
        }),
      )
    media.exchanging = true
    return yield* Effect.gen(function* () {
      yield* Queue.clear(media.offers)
      yield* Queue.clear(media.answers)
      yield* Queue.offer(media.offers, input.offer)
      const answer = yield* Queue.take(media.answers).pipe(
        Effect.timeoutOption(`${CALL_MEDIA_ANSWER_WAIT_SECONDS} seconds`),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.succeed(Option.none<string>()),
        ),
      )
      if (Option.isSome(answer)) media.answered = true
      return yield* Option.match(answer, {
        onNone: () =>
          Effect.fail(
            new LiveCallMediaError({
              code: "unanswered",
              message: `The call in Attempt ${input.attemptId} did not answer the offer.`,
            }),
          ),
        onSome: Effect.succeed,
      })
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          media.exchanging = false
        }),
      ),
    )
  })
}

function takeLiveCallOffer(attemptId: string) {
  return liveCall(attemptId).pipe(
    Effect.flatMap((media) => Queue.take(media.offers)),
  )
}

function answerLiveCall(input: {
  readonly attemptId: string
  readonly answer: string
}) {
  return liveCall(input.attemptId).pipe(
    Effect.flatMap((media) => Queue.offer(media.answers, input.answer)),
    Effect.asVoid,
  )
}

export function handleLiveCallRpc(input: {
  readonly payload: RunnerVoiceCallPayload
  readonly taskId: string
  readonly attemptId: string
  readonly personId: string
  readonly kernel: Pick<TaskCommandServiceApi, "appendTurn">
  readonly heard: Effect.Effect<ReadonlyArray<string>>
}) {
  return Effect.gen(function* () {
    const recorded: RunnerVoiceCallResult = { kind: "recorded" }
    const payload = input.payload
    if (payload.kind === "offer")
      return {
        kind: "offer",
        sdp: yield* takeLiveCallOffer(input.attemptId),
      } satisfies RunnerVoiceCallResult
    if (payload.kind === "answer") {
      yield* answerLiveCall({
        attemptId: input.attemptId,
        answer: payload.sdp,
      })
      return recorded
    }
    const occurredAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    if (payload.kind === "hang_up") {
      const ended: CallEnd = {
        attemptId: input.attemptId,
        heard: yield* input.heard,
      }
      yield* input.kernel.appendTurn({
        schemaVersion: TASK_SCHEMA_VERSION,
        taskId: input.taskId,
        turnId: callEndTurnId(input.attemptId),
        from: { kind: "outer", reason: "voice" },
        origin: { kind: "system", source: "voice", occurredAt },
        submission: {
          kind: "prompt",
          parts: [{ kind: "text", text: "The call ended." }],
        },
        metadata: { [CALL_END_METADATA_KEY]: ended },
      })
      return recorded
    }
    const parts = [{ kind: "text" as const, text: payload.text }]
    if (payload.kind === "continue") {
      const media = yield* liveCall(input.attemptId)
      media.renewals += 1
      media.answered = false
      yield* input.kernel.appendTurn({
        schemaVersion: TASK_SCHEMA_VERSION,
        taskId: input.taskId,
        turnId: `turn:voice:${input.attemptId}:continue:${media.renewals}`,
        from: { kind: "outer", reason: "voice" },
        origin: { kind: "system", source: "voice", occurredAt },
        submission: { kind: "prompt", parts },
      })
      return recorded
    }
    yield* input.kernel.appendTurn({
      schemaVersion: TASK_SCHEMA_VERSION,
      taskId: input.taskId,
      turnId: `turn:voice:${input.attemptId}:${payload.itemId}`,
      from:
        payload.speaker === "person"
          ? { kind: "person", personId: input.personId }
          : { kind: "outer", reason: "voice" },
      origin:
        payload.speaker === "person"
          ? {
              kind: "user",
              personId: input.personId,
              source: "voice",
              occurredAt,
              metadata: { [TYPED_BY_PERSON_KEY]: true },
            }
          : { kind: "system", source: "voice", occurredAt },
      submission: { kind: "prompt", parts },
    })
    return recorded
  })
}
