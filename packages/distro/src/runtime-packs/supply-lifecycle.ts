import { Context, Data, Effect, Option, Ref, Semaphore } from "effect"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"

export class RuntimePackSupplyLockOrderDefect extends Data.TaggedError(
  "RuntimePackSupplyLockOrderDefect",
)<{
  readonly databasePath: string
  readonly message: string
}> {}

type RuntimePackSupplyPermit = {
  readonly semaphore: Semaphore.Semaphore
  readonly active: Ref.Ref<boolean>
}

const RuntimePackSupplyPermitContext = Context.Reference<
  Option.Option<RuntimePackSupplyPermit>
>("@outer/distro/RuntimePackSupplyPermitContext", {
  defaultValue: () => Option.none(),
})

export const holdsRuntimePackSupplyMutation = Effect.gen(function* () {
  const inherited = yield* RuntimePackSupplyPermitContext
  return Option.isSome(inherited) && (yield* Ref.get(inherited.value.active))
})

export type RuntimePackSupplyMutation = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

export function makeRuntimePackSupplyMutation() {
  return Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1)
    const withSupplyMutation: RuntimePackSupplyMutation = (effect) =>
      Effect.gen(function* () {
        const inherited = yield* RuntimePackSupplyPermitContext
        if (
          Option.isSome(inherited) &&
          inherited.value.semaphore === semaphore &&
          (yield* Ref.get(inherited.value.active))
        )
          return yield* effect
        const transaction = yield* SqliteTransactionContext
        if (Option.isSome(transaction))
          return yield* Effect.die(
            new RuntimePackSupplyLockOrderDefect({
              databasePath: transaction.value.databasePath,
              message:
                "A SQLite root transaction must take the runtime-pack supply permit before the database when it nests a supply mutation.",
            }),
          )
        return yield* Semaphore.withPermit(
          semaphore,
          Effect.gen(function* () {
            const active = yield* Ref.make(true)
            return yield* effect.pipe(
              Effect.provideService(
                RuntimePackSupplyPermitContext,
                Option.some({ semaphore, active }),
              ),
              Effect.ensuring(Ref.set(active, false)),
            )
          }),
        )
      })
    return withSupplyMutation
  })
}
