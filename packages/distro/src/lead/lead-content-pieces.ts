import type { LeadOwner } from "@outer/gate/contracts/lead"
import type {
  LeadContentFor,
  LeadContentRefusal,
} from "@outer/gate/contracts/lead-content-channel"
import {
  LEAD_MAX_CHUNK_BYTES,
  type LeadPutAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { Data, Duration, Effect, Option } from "effect"
import { Lead, LeadError } from "#outer/lead/lead-service"

type Session = { readonly computer: string; readonly owner: LeadOwner }

export const LEAD_CONTENT_ANSWER_WITHIN = Duration.seconds(30)
export const LEAD_CONTENT_DATA_WITHIN = Duration.seconds(60)
const LEAD_CONTENT_CALL_WITHIN = Duration.seconds(60)

export class LeadContentCutShort extends Data.TaggedError(
  "LeadContentCutShort",
)<{
  readonly message: string
  readonly address: string
  readonly expected: number
  readonly received: number
}> {}

const leadContentPieceBytes = (offset: number, size: number) =>
  Math.max(0, Math.min(size - offset, LEAD_MAX_CHUNK_BYTES))

const inTime = <A, E>(call: Effect.Effect<A, E>, what: string) =>
  call.pipe(
    Effect.timeoutOption(LEAD_CONTENT_CALL_WITHIN),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new LeadError({
              message: `The lead did not ${what} within ${Duration.format(LEAD_CONTENT_CALL_WITHIN)}.`,
            }),
          ),
        onSome: Effect.succeed,
      }),
    ),
  )

export const putLeadPieces = <E>(input: {
  readonly session: Session
  readonly address: string
  readonly size: number
  readonly offset: number
  readonly for?: LeadContentFor
  readonly take: (
    offset: number,
    length: number,
  ) => Effect.Effect<Uint8Array | null, E>
}) =>
  Effect.gen(function* () {
    const lead = yield* Lead
    let offset = input.offset
    let sent = 0
    let last: LeadPutAnswer | undefined
    while (true) {
      const length = leadContentPieceBytes(offset, input.size)
      const taken = length === 0 ? null : yield* input.take(offset, length)
      if (taken === null && last !== undefined) return { answer: last, sent }
      const bytes = taken ?? new Uint8Array()
      const answer = yield* inTime(
        lead.put(input.session, {
          address: input.address,
          size: input.size,
          offset,
          bytes,
          ...(input.for === undefined ? {} : { for: input.for }),
        }),
        "take a piece",
      )
      last = answer
      sent += bytes.byteLength
      if (
        answer.outcome === "refused" ||
        answer.complete ||
        bytes.byteLength === 0 ||
        answer.held >= input.size ||
        answer.held <= offset
      )
        return { answer, sent }
      offset = answer.held
    }
  })

export const getLeadPieces = <E>(input: {
  readonly session: Session
  readonly address: string
  readonly offset: number
  readonly length?: number
  readonly room?: (wanted: number) => Effect.Effect<number, E>
  readonly first: (size: number) => Effect.Effect<void, E>
  readonly each: (bytes: Uint8Array) => Effect.Effect<void, E>
}) =>
  Effect.gen(function* () {
    const lead = yield* Lead
    let offset = input.offset
    let size: number | undefined
    let end: number | undefined
    while (end === undefined || offset < end) {
      const wanted =
        end === undefined
          ? Math.min(LEAD_MAX_CHUNK_BYTES, input.length ?? LEAD_MAX_CHUNK_BYTES)
          : leadContentPieceBytes(offset, end)
      const length =
        input.room === undefined
          ? wanted
          : Math.max(1, Math.min(wanted, yield* input.room(wanted)))
      const piece = yield* inTime(
        lead.get(input.session, {
          address: input.address,
          offset,
          length,
        }),
        "give a piece",
      )
      if (piece.outcome !== "content") {
        if (end !== undefined)
          return yield* new LeadContentCutShort({
            message: piece.message,
            address: input.address,
            expected: end - input.offset,
            received: offset - input.offset,
          })
        const reason: LeadContentRefusal =
          piece.outcome === "missing"
            ? "missing"
            : piece.outcome === "not_kept"
              ? "not_kept"
              : piece.reason
        return { outcome: "refused" as const, reason, message: piece.message }
      }
      if (size === undefined || end === undefined) {
        size = piece.size
        end =
          input.length === undefined
            ? piece.size
            : Math.min(piece.size, input.offset + input.length)
        yield* input.first(piece.size)
      }
      const bytes = piece.bytes.subarray(
        0,
        Math.max(0, Math.min(length, end - offset)),
      )
      if (bytes.byteLength === 0) {
        if (offset >= end) break
        return yield* new LeadContentCutShort({
          message: "The lead gave no bytes where it holds some.",
          address: input.address,
          expected: end - input.offset,
          received: offset - input.offset,
        })
      }
      yield* input.each(bytes)
      offset += bytes.byteLength
    }
    return {
      outcome: "content" as const,
      size: size ?? 0,
      received: offset - input.offset,
    }
  })
