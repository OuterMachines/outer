import { personRef } from "@outer/gate/contracts/context-identity"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Clock,
  Effect,
  PubSub,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect"
import type { ConversationReaderApi } from "#outer/conversation/conversation-reader"
import {
  openSupersededTurnHub,
  type SupersededTurn,
} from "#outer/conversation/superseded-turns"
import { typedByPerson } from "#outer/conversation/typed-by-person"
import type {
  TurnIntakeError,
  TurnIntakeInput,
  TurnIntakeOutcome,
} from "#outer/task/ingress/turn-intake"

const SUPERSEDED_TURN_SOURCE = "task.superseded-turn"

const CARRY_AGAIN = { schedule: Schedule.spaced("5 seconds"), times: 3 }

const steeredByPerson = Schema.is(
  Schema.Struct({
    steering: Schema.Struct({ steeredBy: Schema.Literal("person") }),
  }),
)

function notDeliveredText(input: {
  readonly taskId: string
  readonly said: string
  readonly reason: string
}) {
  return [
    `A message you sent to Task ${input.taskId} was not delivered. You typed it on this computer after it had taken the Task over from another of your computers, but that computer had already finished the Task, so its answer stands and your message reached nothing. It could not be carried on to a new Task either: ${input.reason}`,
    "Send it again where it should go. What you wrote:",
    input.said,
  ].join("\n\n")
}

export function carrySupersededTurns(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly conversations: ConversationReaderApi
  readonly submit: (
    turn: TurnIntakeInput,
  ) => Effect.Effect<TurnIntakeOutcome, TurnIntakeError>
}) {
  return Effect.gen(function* () {
    const carried = new Set<string>()
    const submitted = (turn: TurnIntakeInput) =>
      input.submit(turn).pipe(
        Effect.retry({
          ...CARRY_AGAIN,
          while: (cause) => cause.code === "failed",
        }),
        Effect.result,
      )
    const carryOn = (superseded: SupersededTurn) =>
      Effect.gen(function* () {
        if (carried.has(superseded.entryId)) return
        const recorded = yield* input.conversations.turn({
          taskId: superseded.taskId,
          turnId: superseded.turnId,
        })
        const turn = recorded?.turn ?? null
        const personId = turn?.origin.personId
        if (turn === null || personId === undefined) return
        if (!typedByPerson(turn.origin) && !steeredByPerson(turn.metadata))
          return
        carried.add(superseded.entryId)
        const author = personRef(personId)
        const requestedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        const continued = yield* submitted({
          key: `${superseded.turnId}:${SUPERSEDED_TURN_SOURCE}`,
          author,
          to: { kind: "task", taskId: superseded.taskId },
          origin: { kind: "user", source: SUPERSEDED_TURN_SOURCE },
          sentBy: "person",
          submission: turn.submission,
          requestedAt,
          start: { kind: "agent" },
        })
        if (Result.isSuccess(continued)) {
          yield* Effect.logInfo(
            "A person's message typed on this computer after it took a Task over was left off the Task's record when the other computer's finish won, so it was sent on as a follow-up.",
            {
              code: "superseded_turn_carried",
              taskId: superseded.taskId,
              turnId: superseded.turnId,
              carriedTo: continued.success.taskId,
            },
          )
          return
        }
        const said = turn.submission.parts
          .flatMap((part) => (part.kind === "text" ? [part.text] : []))
          .join("\n")
        const told = yield* submitted({
          key: `${superseded.turnId}:${SUPERSEDED_TURN_SOURCE}:not-delivered`,
          author,
          to: { kind: "main" },
          origin: { kind: "system", source: SUPERSEDED_TURN_SOURCE },
          sentBy: "runtime",
          submission: {
            kind: "prompt",
            parts: [
              {
                kind: "text",
                text: notDeliveredText({
                  taskId: superseded.taskId,
                  said,
                  reason: continued.failure.message,
                }),
              },
            ],
          },
          requestedAt,
          start: { kind: "agent" },
        })
        yield* Result.isSuccess(told)
          ? Effect.logWarning(
              "A person's message left off a Task's record after a take-over could not be sent on, so the person was told in their Main conversation.",
              {
                code: "superseded_turn_not_delivered",
                taskId: superseded.taskId,
                turnId: superseded.turnId,
                reason: continued.failure.message,
              },
            )
          : Effect.logError(
              "A person's message left off a Task's record after a take-over could not be sent on, and the person could not be told.",
              {
                code: "superseded_turn_lost",
                taskId: superseded.taskId,
                turnId: superseded.turnId,
                reason: continued.failure.message,
                told: told.failure.message,
              },
            )
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError(
                "A person's message left off a Task's record after a take-over could not be read to send it on.",
                {
                  code: "superseded_turn_unread",
                  taskId: superseded.taskId,
                  turnId: superseded.turnId,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
      )
    const subscription = yield* PubSub.subscribe(
      yield* openSupersededTurnHub(input.database),
    )
    yield* Stream.fromSubscription(subscription).pipe(
      Stream.runForEach(carryOn),
      Effect.forkScoped,
    )
  })
}
