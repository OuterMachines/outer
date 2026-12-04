import { Config, Effect } from "effect"

export const gatewayUpdateProbation = Config.Boolean(
  "OUTER_GATEWAY_UPDATE_PROBATION",
).pipe(
  Config.withDefault(false),
  Effect.orElseSucceed(() => false),
)

export const HOSTED_UPDATE_PROBATION_SECONDS = 900

const PROBATION_CHECK_ROUTES = new Set([
  "/gateway/health",
  "/gateway/version",
  "/gateway/ready",
  "/gateway/v1/auth/setup",
  "/gateway/v1/computers/addresses",
])

export const UPDATE_PROBATION_MESSAGE =
  "This computer is finishing an update and takes no work until its update is kept; ask again shortly."

export const UPDATE_PROBATION_EXCHANGE_MESSAGE =
  "This computer runs an update on probation, so it exchanges no entries or commands with its paired computers until the update is kept and the Gateway starts again: a rollback puts back the store from before the update, and this computer would then sign the entries it gave away a second time, differently."

export function answersOnUpdateProbation(input: {
  readonly method: string
  readonly pathname: string
}) {
  return input.method === "GET" && PROBATION_CHECK_ROUTES.has(input.pathname)
}

export const withoutExchangeOnUpdateProbation =
  (stage: string) =>
  <A, E, R>(exchange: Effect.Effect<A, E, R>) =>
    Effect.flatMap(gatewayUpdateProbation, (probation) =>
      probation
        ? Effect.logInfo(UPDATE_PROBATION_EXCHANGE_MESSAGE, { stage }).pipe(
            Effect.andThen(Effect.never),
          )
        : exchange,
    )
