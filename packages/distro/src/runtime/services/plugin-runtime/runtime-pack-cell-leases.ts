import { Effect, Equal, Exit, Hash, RcMap, Scope } from "effect"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"

class RuntimePackCellKey implements Equal.Equal {
  constructor(
    readonly principal: string,
    readonly open: Effect.Effect<RuntimePackPluginCellBrokerApi, Error>,
  ) {}

  [Hash.symbol]() {
    return Hash.string(this.principal)
  }

  [Equal.symbol](other: Equal.Equal): boolean {
    return (
      other instanceof RuntimePackCellKey && other.principal === this.principal
    )
  }
}

export const makeRuntimePackCellLeases = Effect.gen(function* () {
  const brokers = yield* RcMap.make({
    lookup: (key: RuntimePackCellKey) =>
      Effect.acquireRelease(key.open, (broker) =>
        broker.closeAll.pipe(Effect.ignore),
      ),
  })
  return (principal: string, open: RuntimePackCellKey["open"]) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const closeAll = Scope.close(scope, Exit.void)
        const broker = yield* restore(
          RcMap.get(brokers, new RuntimePackCellKey(principal, open)).pipe(
            Effect.provideService(Scope.Scope, scope),
          ),
        ).pipe(Effect.onError(() => closeAll))
        return { ...broker, closeAll }
      }),
    )
})
