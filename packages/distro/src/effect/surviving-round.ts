import { Cause, Effect } from "effect"

export const survivingARound =
  (code: string, message: string, fields?: Readonly<Record<string, string>>) =>
  <A, E, R>(round: Effect.Effect<A, E, R>) =>
    round.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logError(message, {
              code,
              ...fields,
              cause: Cause.pretty(cause),
            }),
      ),
    )
