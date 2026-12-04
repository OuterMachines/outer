import { Clock, Data, Duration, Effect } from "effect"
import type { ComputerNetworkAnswer } from "@outer/fleet-computer-provider"

const FIRST_READ_AFTER_MS = 3_000
const READ_SPACING_GROWTH = 1.5
const LONGEST_SPACING_WHILE_STARTING_MS = 30_000
const LONGEST_SPACING_WHILE_PERSON_SIGNS_IN_MS = 15_000
const STARTING_DEADLINE_MS = 10 * 60_000
const PERSON_SIGN_IN_DEADLINE_MS = 60 * 60_000
const READ_FAILURES_ALLOWED = 20

export class HostedNetworkNotJoinedError extends Data.TaggedError(
  "HostedNetworkNotJoined",
)<{ readonly message: string }> {}

type JoinedAnswer = Extract<ComputerNetworkAnswer, { readonly state: "joined" }>
type PendingAnswer = Exclude<
  ComputerNetworkAnswer,
  { readonly state: "joined" }
>
type WaitPhase = "starting" | "person"

const phaseOf = (answer: PendingAnswer): WaitPhase =>
  answer.state === "needs_you" ? "person" : "starting"

const longestSpacing = (phase: WaitPhase) =>
  phase === "person"
    ? LONGEST_SPACING_WHILE_PERSON_SIGNS_IN_MS
    : LONGEST_SPACING_WHILE_STARTING_MS

const deadlineOf = (phase: WaitPhase) =>
  phase === "person" ? PERSON_SIGN_IN_DEADLINE_MS : STARTING_DEADLINE_MS

const lastWords = (answer: PendingAnswer) =>
  answer.state === "failed" ? answer.reason : answer.message

const notJoined = (
  answer: PendingAnswer,
  input: { readonly name: string; readonly label: string },
) => {
  const said = lastWords(answer)
  return new HostedNetworkNotJoinedError({
    message:
      phaseOf(answer) === "person"
        ? `Nobody finished ${input.label}'s sign-in for ${input.name} within an hour, so this computer stopped waiting.`
        : `${input.name} did not join ${input.label} within 10 minutes, so this computer stopped asking it.${said === undefined ? "" : ` It last said: ${said}`}`,
  })
}

const sameAnswer = (left: PendingAnswer, right: PendingAnswer) =>
  JSON.stringify(left) === JSON.stringify(right)

export const awaitHostedNetwork = <E, R, RR>(input: {
  readonly first: ComputerNetworkAnswer
  readonly read: Effect.Effect<ComputerNetworkAnswer, E, R>
  readonly report: (answer: PendingAnswer) => Effect.Effect<void, never, RR>
  readonly name: string
  readonly label: string
}) =>
  Effect.gen(function* () {
    if (input.first.state === "joined") return input.first
    let answer: PendingAnswer = input.first
    let phase = phaseOf(answer)
    let phaseSince = yield* Clock.currentTimeMillis
    let spacing = FIRST_READ_AFTER_MS
    let failures = 0
    for (;;) {
      yield* input.report(answer)
      const left =
        phaseSince + deadlineOf(phase) - (yield* Clock.currentTimeMillis)
      if (left <= 0) return yield* notJoined(answer, input)
      yield* Effect.sleep(Duration.millis(Math.min(spacing, left)))
      const read = yield* input.read.pipe(Effect.result)
      if (read._tag === "Failure") {
        failures += 1
        if (failures > READ_FAILURES_ALLOWED)
          return yield* Effect.fail(read.failure)
        spacing = Math.min(spacing * READ_SPACING_GROWTH, longestSpacing(phase))
        continue
      }
      failures = 0
      const next = read.success
      if (next.state === "joined") return next satisfies JoinedAnswer
      spacing = sameAnswer(next, answer)
        ? Math.min(spacing * READ_SPACING_GROWTH, longestSpacing(phaseOf(next)))
        : FIRST_READ_AFTER_MS
      if (phaseOf(next) !== phase) {
        phase = phaseOf(next)
        phaseSince = yield* Clock.currentTimeMillis
      }
      answer = next
    }
  })
