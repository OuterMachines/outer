import {
  GATEWAY_READINESS_HEADER,
  type GatewayAnswerReadiness,
} from "@outer/gate/contracts/computer-pairing"
import { Effect, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { gatewayHasStarted } from "#outer/runtime/gateway-started"
import { OuterRuntimeLifecycleReadiness } from "#outer/runtime/services/runtime-lifecycle-readiness"

const updating = Option.some<GatewayAnswerReadiness>("updating")
const starting = Option.some<GatewayAnswerReadiness>("starting")
const ready = Option.none<GatewayAnswerReadiness>()

const gatewayAnswerReadiness = Effect.gen(function* () {
  if (yield* gatewayUpdateProbation) return updating
  if (!(yield* gatewayHasStarted)) return starting
  const lifecycle = yield* Effect.serviceOption(OuterRuntimeLifecycleReadiness)
  return Option.isSome(lifecycle) &&
    !(yield* lifecycle.value.isAttemptRecoveryReady)
    ? starting
    : ready
})

export const withAnswerReadiness = (
  response: HttpServerResponse.HttpServerResponse,
) =>
  Effect.map(
    gatewayAnswerReadiness,
    Option.match({
      onNone: () => response,
      onSome: (readiness) =>
        HttpServerResponse.setHeader(
          response,
          GATEWAY_READINESS_HEADER,
          readiness,
        ),
    }),
  )
