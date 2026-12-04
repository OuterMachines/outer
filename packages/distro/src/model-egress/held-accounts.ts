import { Effect, Ref } from "effect"
import { diskIsFull } from "#outer/database/disk-full"

export type HeldAccount = Effect.Effect<unknown, unknown>

export const makeHeldAccounts = Effect.gen(function* () {
  const held = yield* Ref.make<ReadonlyArray<HeldAccount>>([])
  return {
    hold: (account: HeldAccount) =>
      Ref.update(held, (accounts) => [...accounts, account]),
    record: Effect.gen(function* () {
      const accounts = yield* Ref.getAndSet(held, [])
      for (const [index, account] of accounts.entries())
        yield* account.pipe(
          Effect.catch((cause) =>
            diskIsFull(cause)
              ? Ref.update(held, (later) => [
                  ...accounts.slice(index),
                  ...later,
                ]).pipe(Effect.andThen(Effect.fail(cause)))
              : Effect.logError(
                  "A model call's accounting held while the disk was full could not be recorded.",
                  { cause },
                ),
          ),
        )
    }),
  }
})
