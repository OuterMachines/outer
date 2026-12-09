import { LatencyDaysSchema } from "@outer/gate/contracts/latency-report"
import { Clock, Effect, Option, Schema } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  badRequest,
  ok,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import type { GatewayOperationHandlers } from "#outer/gateway/http/routes/context"
import { GATEWAY_PROCESS_STARTED_AT } from "#outer/runtime/gateway-start-record"
import { latencyReport } from "#outer/task/queries/latency-report"

const DEFAULT_DAYS = 7
const decodeDays = Schema.decodeUnknownOption(LatencyDaysSchema)

const daysOf = (url: URL) => {
  const given = url.searchParams.getAll("days")
  if (given.length === 0) return Option.some(DEFAULT_DAYS)
  if (given.length > 1) return Option.none()
  return Option.map(decodeDays(given[0]), Number)
}

export const userLatencyOperations = {
  "users.me.latency.get": (input) =>
    Effect.gen(function* () {
      if (input.auth === null)
        return unauthorized(
          input.request,
          input.options,
          "Missing bearer token",
        )
      const days = daysOf(input.url)
      if (Option.isNone(days))
        return badRequest(
          input.request,
          input.options,
          "days must be given once, as a whole number from 1 to 30 in plain digits.",
        )
      const computer = yield* (yield* LocalComputerIdentity).current()
      return yield* latencyReport({
        personId: input.auth.personId,
        computerId: computer.computerId,
        days: days.value,
        now: yield* Clock.currentTimeMillis,
        gatewayStartedAt: GATEWAY_PROCESS_STARTED_AT,
      }).pipe(
        Effect.map((report) => ok(input.request, input.options, report)),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The latency report could not read this computer's store.",
            { cause },
          ).pipe(
            Effect.as(
              refusal(input.request, input.options, {
                status: 503,
                code: "latency_report_unreadable",
                message:
                  "This computer's store could not be read for the latency report just now. Try again; the Gateway's log names the cause.",
              }),
            ),
          ),
        ),
      )
    }),
} satisfies GatewayOperationHandlers
