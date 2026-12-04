import type { PlaceTarget } from "@outer/gate/contracts/place"
import type {
  AuthoredSubmission,
  TaskTurn,
  TaskView,
} from "@outer/gate/contracts/task"
import { turnFromLines } from "@outer/gate/contracts/turn-from"
import { Option, Schema } from "effect"

export const FORWARDED_TURN_SOURCE = "forward"

export function turnText(submission: AuthoredSubmission) {
  const text = submission.parts
    .flatMap((part) =>
      part.text && part.text.trim().length > 0 ? [part.text.trim()] : [],
    )
    .join("\n\n")
  return text.length > 0 ? text : (submission.summary ?? "")
}

export function placeSystemName(os: string) {
  return os === "darwin" ? "macOS" : os === "linux" ? "Linux" : os
}

function targetSystem(target: PlaceTarget) {
  return placeSystemName(target.startsWith("darwin-") ? "darwin" : "linux")
}

export function turnRunsHereLine(input: {
  readonly place: string
  readonly computer: string
  readonly target: PlaceTarget | undefined
  readonly harnessTarget: PlaceTarget
  readonly firstNamed?: string | undefined
  readonly movedFrom?: string | undefined
  readonly gone?: boolean
}) {
  const system =
    input.target === undefined ? undefined : targetSystem(input.target)
  return [
    `The place in use is ${input.place}${system === undefined ? "" : `, which runs ${system}`}, on the computer ${input.computer}: your calls that name no place go there. Change it with places use.`,
    ...(system === undefined || system === targetSystem(input.harnessTarget)
      ? []
      : [
          `Your commands run there, on ${system}, whatever system your environment section names.`,
        ]),
    ...(input.gone === true
      ? [
          `${input.place} is gone: its machine left Outer and this place will not come back, so every call there fails and nothing runs there; use another place with places use, or places use default.`,
        ]
      : []),
    ...(input.firstNamed === undefined
      ? []
      : [
          `${input.firstNamed}, the first place named for this Task, is not up, so ${input.place} is in use; places lists the places that are up.`,
        ]),
    ...(input.movedFrom === undefined
      ? []
      : [
          `The Space's default moved from ${input.movedFrom} to ${input.place} since your last turn.`,
        ]),
  ].join(" ")
}

type PlaceSeen = {
  readonly placeId: string
  readonly computerId: string | null
}

export function turnPlaceShift(input: {
  readonly task: Pick<TaskView, "place" | "attempts">
  readonly attemptId: string
  readonly placeId: string
  readonly computerId: string | null
  readonly thisComputer: string
}): { readonly firstNamed?: PlaceSeen; readonly movedFrom?: PlaceSeen } {
  const same = (entry: {
    readonly placeId: string
    readonly host?: { readonly computerId: string } | undefined
  }) =>
    entry.placeId === input.placeId &&
    (entry.host?.computerId ?? input.thisComputer) ===
      (input.computerId ?? input.thisComputer)
  const seen = (entry: {
    readonly placeId: string
    readonly host?: { readonly computerId: string } | undefined
  }): PlaceSeen => ({
    placeId: entry.placeId,
    computerId: entry.host?.computerId ?? null,
  })
  const first = input.task.place?.list?.[0]
  if (first !== undefined) return same(first) ? {} : { firstNamed: seen(first) }
  const before = input.task.attempts
    .filter(
      (attempt) =>
        attempt.attemptId !== input.attemptId && attempt.place !== undefined,
    )
    .at(-1)?.place
  return before === undefined || same(before) ? {} : { movedFrom: seen(before) }
}

export function turnMessageIdLines(turn: Pick<TaskTurn, "turnId" | "origin">) {
  return [
    ...turnFromLines(turn.origin.from),
    ...(turn.origin.kind === "user" ? [`Message id: ${turn.turnId}`] : []),
  ]
}

const decodeForwarding = Schema.decodeUnknownOption(
  Schema.Struct({
    steering: Schema.Struct({
      forwardedFrom: Schema.optional(Schema.Struct({ sentAt: Schema.String })),
      noteFollows: Schema.optional(Schema.Literal(true)),
      notesForwarded: Schema.optional(Schema.Literal(true)),
    }),
  }),
)

export function turnForwarding(turn: Pick<TaskTurn, "metadata">) {
  return Option.match(decodeForwarding(turn.metadata), {
    onNone: () => ({ noteFollows: false, notesForwarded: false, lines: [] }),
    onSome: ({ steering }) => ({
      noteFollows: steering.noteFollows === true,
      notesForwarded: steering.notesForwarded === true,
      lines:
        steering.forwardedFrom !== undefined
          ? [
              `The person wrote this in their own conversation at ${steering.forwardedFrom.sentAt}, and it was forwarded to this Task word for word:`,
            ]
          : steering.notesForwarded === true
            ? ["The Task that forwarded it adds this note:"]
            : [],
    }),
  })
}

export function forwardedTurnLines(turn: Pick<TaskTurn, "metadata">) {
  return turnForwarding(turn).lines
}
