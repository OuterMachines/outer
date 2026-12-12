import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Context, Effect, References, Scope, Tracer } from "effect"

export type ServiceOperations<Api> = {
  readonly [Operation in keyof Api]: Api[Operation] extends (
    ...input: infer Input
  ) => Effect.Effect<infer Success, GatewayUnknownValue, GatewayUnknownValue>
    ? (
        ...input: Input
      ) => Effect.Effect<Success, GatewayUnknownValue, GatewayUnknownValue>
    : never
}

export const capturedServices = <R>() =>
  Effect.context<R>().pipe(
    Effect.map(
      Context.omit(
        Scope.Scope,
        Tracer.ParentSpan,
        References.MinimumLogLevel,
        References.CurrentLogAnnotations,
        References.CurrentLogSpans,
      ),
    ),
  )
