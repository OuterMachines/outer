import { Effect, Option, Schema } from "effect"

const runtimeRpcDeferredEffectSymbol = Symbol(
  "@outer/distro/RuntimeRpcDeferredEffect",
)

class DeferredRuntimeRpcEffect {
  constructor(readonly effect: Effect.Effect<void>) {}
}

const DeferredResultSchema = Schema.Struct({
  [runtimeRpcDeferredEffectSymbol]: Schema.instanceOf(DeferredRuntimeRpcEffect),
})

export function runtimeRpcDeferredEffect(
  value: unknown,
): Effect.Effect<void> | null {
  const result = Schema.decodeUnknownOption(DeferredResultSchema)(value)
  return Option.isSome(result)
    ? result.value[runtimeRpcDeferredEffectSymbol].effect
    : null
}
