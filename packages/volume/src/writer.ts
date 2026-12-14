import { Effect, Schema } from "effect"
import { digestSchema, invalid, mismatch, stale } from "#volume/error"

const computer = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)
const generation = Schema.Int.check(Schema.isGreaterThan(0))
export const ReplicaSchema = Schema.Struct({
  operationId: digestSchema,
  source: computer,
  destination: computer,
  generation,
  state: Schema.Literals([
    "copying",
    "ready",
    "switching",
    "confirmed",
    "canceled",
  ]),
})
export type Replica = typeof ReplicaSchema.Type
export const WriterSchema = Schema.Struct({
  writer: computer,
  generation,
  moves: Schema.Array(ReplicaSchema),
})
export type Writer = typeof WriterSchema.Type
export function sources(writer: Writer) {
  const result = new Set([writer.writer])
  for (const item of writer.moves)
    if (
      item.source === writer.writer &&
      item.generation === writer.generation &&
      item.state === "ready"
    )
      result.add(item.destination)
  return [...result]
}
export function invalidateCopies(moves: Writer["moves"]) {
  return moves.map((move) =>
    move.state === "ready" ? { ...move, state: "copying" as const } : move,
  )
}
export function startReplica(
  current: Writer,
  operationId: string,
  destination: string,
  here: string,
) {
  return Effect.gen(function* () {
    const previous = current.moves.find(
      (move) => move.operationId === operationId,
    )
    if (previous) {
      if (previous.destination !== destination || previous.source !== here)
        return yield* Effect.fail(mismatch())
      return previous
    }
    if (
      current.writer !== here ||
      current.moves.some((move) => move.state === "switching")
    )
      return yield* Effect.fail(stale())
    if (
      current.moves.some(
        (m) =>
          m.destination === destination &&
          m.generation === current.generation &&
          m.state !== "canceled",
      )
    )
      return yield* Effect.fail(stale())
    const move = {
      operationId,
      source: current.writer,
      destination,
      generation: current.generation,
      state: "copying",
    } as const
    if (here === destination || !Schema.is(ReplicaSchema)(move))
      return yield* Effect.fail(invalid())
    return move
  })
}
export function changeWriter(
  current: Writer,
  id: string,
  here: string,
  to: Replica["state"],
) {
  return Effect.gen(function* () {
    const active = current.moves.find((move) => move.operationId === id)
    const fenced = current.moves.find((move) => move.state === "switching")
    if (
      !active ||
      active.generation !== current.generation ||
      active.source !== current.writer ||
      (fenced && fenced !== active)
    )
      return yield* Effect.fail(stale())
    if (to === "switching" || to === "canceled") {
      if (here !== active.source) return yield* Effect.fail(stale())
    } else if (here !== active.destination) return yield* Effect.fail(stale())
    const previous = active.state
    const allowed =
      (to === "ready" && (previous === "copying" || previous === "ready")) ||
      (to === "switching" &&
        (previous === "ready" || previous === "switching")) ||
      (to === "confirmed" && previous === "switching") ||
      (to === "canceled" && previous !== "confirmed")
    if (!allowed) return yield* Effect.fail(stale())
    const writer = to === "confirmed" ? active.destination : current.writer
    const generation =
      to === "confirmed" ? current.generation + 1 : current.generation
    if (!Number.isSafeInteger(generation)) return yield* Effect.fail(invalid())
    const move = { ...active, state: to }
    return {
      writer,
      generation,
      moves: current.moves.map((item) => (item === active ? move : item)),
      move,
    }
  })
}

export function planReplica(
  head: Writer,
  id: string,
  destination: string,
  source: string,
  generation: number,
  previous?: Replica,
) {
  return Effect.gen(function* () {
    const prior = head.moves.find((move) => move.operationId === id) ?? previous
    if (prior) {
      if (
        prior.operationId !== id ||
        prior.source !== source ||
        prior.destination !== destination ||
        prior.generation !== generation
      )
        return yield* Effect.fail(mismatch())
      return { move: prior, created: false }
    }
    if (generation !== head.generation) return yield* Effect.fail(stale())
    return {
      move: yield* startReplica(head, id, destination, source),
      created: true,
    }
  })
}

export function confirmedMove(head: Writer, request: Replica) {
  if (
    head.generation !== request.generation + 1 ||
    head.writer !== request.destination
  )
    return undefined
  return head.moves.find(
    (move) =>
      move.state === "confirmed" &&
      move.operationId === request.operationId &&
      move.generation === request.generation &&
      move.source === request.source &&
      move.destination === request.destination,
  )
}

export function fenceReplica(
  head: Writer,
  id: string,
  here: string,
  peer: string,
  pending: number,
) {
  return Effect.gen(function* () {
    const { moves, move } = yield* changeWriter(head, id, here, "switching")
    if (move.destination !== peer || pending) return yield* Effect.fail(stale())
    return head.moves.some((active) => active.state === "switching")
      ? undefined
      : moves
  })
}
