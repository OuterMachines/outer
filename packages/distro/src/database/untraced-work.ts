import { Context, Effect, Tracer } from "effect"

export const withoutTraceSpans = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.updateContext((context: Context.Context<never>) =>
      Context.omit(Tracer.ParentSpan)(context),
    ),
    Effect.withTracerEnabled(false),
  )
