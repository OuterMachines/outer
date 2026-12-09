import { Context, Effect, Layer, Option, PubSub, Stream } from "effect"
import type { WaitingReason } from "#outer/execution-core/ports"
import { WAITING_REASONS } from "#outer/execution-core/schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"

export const EVERY_WAIT: ReadonlyArray<WaitingReason> = WAITING_REASONS

export class AttemptWakes extends Context.Service<
  AttemptWakes,
  {
    readonly wake: (
      reasons: ReadonlyArray<WaitingReason>,
    ) => Effect.Effect<void>
    readonly wakes: Stream.Stream<ReadonlyArray<WaitingReason>>
  }
>()("@outer/distro/AttemptWakes") {}

export const attemptWakesLayer = Layer.effect(
  AttemptWakes,
  Effect.gen(function* () {
    const hub = yield* PubSub.unbounded<ReadonlyArray<WaitingReason>>()
    const database = yield* SqliteGatewayDatabase
    return AttemptWakes.of({
      wake: (reasons) =>
        afterSqliteTransactionCommit(
          PubSub.publish(hub, reasons).pipe(Effect.asVoid),
          database,
          `attempt-wakes:${[...reasons].sort().join(",")}`,
        ),
      wakes: Stream.fromPubSub(hub),
    })
  }),
)

export function wakeWaitingAttempts(reasons: ReadonlyArray<WaitingReason>) {
  return Effect.serviceOption(AttemptWakes).pipe(
    Effect.flatMap((wakes) =>
      Option.isSome(wakes) ? wakes.value.wake(reasons) : Effect.void,
    ),
  )
}
