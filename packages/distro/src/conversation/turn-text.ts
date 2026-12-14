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
  readonly continuing?: boolean
  readonly harnessTarget: PlaceTarget
  readonly firstNamed?: string | undefined
  readonly movedFrom?: string | undefined
  readonly gone?: boolean
}) {
  const system =
    input.target === undefined ? undefined : targetSystem(input.target)
  if (
    input.continuing &&
    !input.gone &&
    !input.firstNamed &&
    !input.movedFrom &&
    (system === undefined || system === targetSystem(input.harnessTarget))
  )
    return ""
  return [
    `Calls default to ${input.place}${system === undefined ? "" : ` (${system})`} on ${input.computer}.`,
    ...(system === undefined || system === targetSystem(input.harnessTarget)
      ? []
      : [
          `Commands there use ${system} even if your environment lists a different OS.`,
        ]),
    ...(input.gone === true
      ? [
          `${input.place} is gone. Its computer left Outer. Name an available Place for new work.`,
        ]
      : []),
    ...(input.firstNamed === undefined
      ? []
      : [
          `The first Place you requested, ${input.firstNamed}, is unavailable. Name an available Place for new work.`,
        ]),
    ...(input.movedFrom === undefined
      ? []
      : [
          `The last turn used ${input.movedFrom} by default. This turn uses ${input.place}. Working copies and processes stay in their original Places.`,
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
}) {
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
  if (first !== undefined && !same(first)) return { firstNamed: seen(first) }
  const before = input.task.attempts
    .filter(
      (attempt) =>
        attempt.attemptId !== input.attemptId && attempt.place !== undefined,
    )
    .at(-1)
  const previous = before?.place && {
    placeId: before.place.placeId,
    host: before.placeHost ?? before.place.host,
  }
  return previous === undefined || same(previous)
    ? {}
    : { movedFrom: seen(previous) }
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
