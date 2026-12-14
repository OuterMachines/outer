import { RaiseInputSchema } from "@outer/gate/contracts/raise"
import {
  ConversationReader,
  type ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import { Journal, type JournalApi } from "#outer/journal/journal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Clock, Effect, type Types } from "effect"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { spaceStanders } from "#outer/spaces/space-standing"
import { decideRaiseOrRelay } from "#outer/task/core/raise-relay"
import { raiseProblem } from "#outer/task/core/raise-routing"
import {
  sourceAttemptOf,
  toolCallOf,
} from "#outer/task/composition/task-questions"
import {
  explainedSchemaRefusal,
  strictDecode,
  taskVerbRefusal,
} from "#outer/task/composition/schema-refusal"
import type { TaskCallableInvocationOutput } from "#outer/task/invocation/scheduler"
import type * as Crypto from "@outer/utils/crypto"

function refusal(message: string) {
  return taskVerbRefusal(message)
}

export type RaiseLedger = {
  readonly journal: JournalApi
  readonly conversations: ConversationReaderApi
}

export function raiseVerb(
  database: SqliteGatewayDatabaseService | undefined,
  ledger: RaiseLedger | undefined,
  invocation: TaskPublishedToolInvocationInput,
): Effect.Effect<TaskCallableInvocationOutput, Error, Crypto.Crypto> {
  if (database === undefined || ledger === undefined)
    return refusal("Raising is unavailable on this computer.")
  return Effect.gen(function* () {
    const args = yield* strictDecode(RaiseInputSchema)(
      invocation.arguments,
    ).pipe(
      Effect.mapError(explainedSchemaRefusal("raise", invocation.arguments)),
    )
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const raising = args.summary !== undefined || args.detail !== undefined
    const deciding = args.handled === true || args.passOn === true
    if (raising === deciding || (args.handled === true && args.passOn === true))
      return yield* refusal(
        "raise takes either a new problem as {summary, detail}, or a raise you were given as {handled: true, note} or {passOn: true, reason, to}, with its raiseId when you hold more than one.",
      )
    if (args.summary !== undefined) {
      const problem: Types.Mutable<Parameters<typeof raiseProblem>[0]> = {
        raiser: invocation.task,
        attemptId: sourceAttemptOf(invocation),
        origin: "task",
        summary: args.summary,
        key: toolCallOf(invocation),
        at,
      }
      if (args.detail !== undefined) problem.detail = args.detail
      const result = yield* raiseProblem(problem).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
      )
      return {
        summary: result.repeated
          ? "The same problem was already raised and is still open: it now counts one more time, and nobody is woken again."
          : "Raised the problem. A Task above you that is still open hears it first, then whatever in the Space catches problems, then the person's conversation. Nothing is needed from you.",
        evidenceRefs: [],
        output: { raiseId: result.raiseId, repeated: result.repeated },
      }
    }
    if (raising) return yield* refusal("A new problem needs its summary.")
    const to = args.to
    if (
      to !== undefined &&
      !(yield* spaceStanders(database, invocation.task.identity.spaceId)).some(
        (stander) => stander.contextIdentityId === to,
      )
    )
      return yield* refusal(
        `raise_recipient_outside: ${to} is not a person in this Space, so the raise was not passed on.`,
      )
    const decision: Types.Mutable<Parameters<typeof decideRaiseOrRelay>[0]> = {
      raiseId: args.raiseId,
      catcherTaskId: invocation.task.taskId,
      outcome: args.handled === true ? "handled" : "passed_on",
      at,
    }
    const reason = args.handled === true ? args.note : args.reason
    if (reason !== undefined) decision.reason = reason
    if (args.passOn === true && to !== undefined) decision.to = to
    const decided = yield* decideRaiseOrRelay(decision).pipe(
      Effect.provideService(SqliteGatewayDatabase, database),
      Effect.mapError((cause) =>
        cause._tag === "RaiseRefused"
          ? new Error(`${cause.code}: ${cause.message}`)
          : new Error(cause.message),
      ),
    )
    return args.handled === true
      ? {
          summary: decided.closesCard
            ? "Recorded that you handled it: the person's card closes."
            : "Recorded that you handled it: nobody further is told.",
          evidenceRefs: [],
          output: { raiseId: decided.record.raiseId, handled: true },
        }
      : {
          summary:
            "Passed it on: whoever is next hears it, and the person's conversation gets it at the end.",
          evidenceRefs: [],
          output: { raiseId: decided.record.raiseId, passedOn: true },
        }
  }).pipe(
    Effect.provideService(Journal, ledger.journal),
    Effect.provideService(ConversationReader, ledger.conversations),
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    ),
  )
}
