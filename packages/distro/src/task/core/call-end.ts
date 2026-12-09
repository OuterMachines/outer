import type { TaskTurn } from "@outer/gate/contracts/task"
import { Option, Schema } from "effect"

export const CALL_END_METADATA_KEY = "callEnd"

const CallEndSchema = Schema.Struct({
  attemptId: Schema.String,
  heard: Schema.Array(Schema.String),
})
export type CallEnd = Schema.Schema.Type<typeof CallEndSchema>

const decodeCallEnd = Schema.decodeUnknownOption(CallEndSchema)

export function callEndOf(
  turn: Pick<TaskTurn, "metadata">,
): CallEnd | undefined {
  return Option.getOrUndefined(
    decodeCallEnd(turn.metadata?.[CALL_END_METADATA_KEY]),
  )
}

export function callEndTurnId(attemptId: string) {
  return `turn:voice:${attemptId}:hang_up`
}

export function callEndedIn(input: {
  readonly turns: ReadonlyArray<Pick<TaskTurn, "metadata">>
  readonly attemptId: string
}): CallEnd | undefined {
  for (const turn of input.turns) {
    const ended = callEndOf(turn)
    if (ended?.attemptId === input.attemptId) return ended
  }
  return undefined
}

export function isCallTurn(turn: {
  readonly origin: Pick<TaskTurn["origin"], "source">
}) {
  return turn.origin.source === "voice"
}

export function spokenOnCall(turn: Pick<TaskTurn, "origin" | "metadata">) {
  return (
    isCallTurn(turn) &&
    turn.origin.kind === "system" &&
    callEndOf(turn) === undefined &&
    turn.metadata?.["steering"] === undefined
  )
}
