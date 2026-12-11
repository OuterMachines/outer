import { Cause, Clock, Effect, Option } from "effect"
import {
  askWhoLeadsAfterAway,
  LeadConnections,
} from "#outer/lead/lead-connections"
import {
  handLeadOn,
  LEAD_MOVES_BEFORE_SLEEP_WITHIN_MS,
} from "#outer/lead/lead-move"
import { goingAway } from "#outer/lead/going-away"
import { ok, unauthorized } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { localTokenAuthError } from "#outer/gateway/http/routes/core"
import {
  comeBackAfterAway,
  releaseClaimsBeforeAway,
} from "#outer/task/core/claims-away"

const fromThisComputersDesktop = (input: GatewayRouteInput, what: string) =>
  localTokenAuthError({ ...input, auth: null }) === null
    ? undefined
    : unauthorized(
        input.request,
        input.options,
        `Only the desktop app on this computer ${what}.`,
      )

export const claimsAwayNonApiRoutes = {
  "desktop.claimsRelease": (input) =>
    Effect.gen(function* () {
      const refused = fromThisComputersDesktop(
        input,
        "has its claims released before it sleeps",
      )
      if (refused !== undefined) return refused
      const askedAt = yield* Clock.currentTimeMillis
      yield* goingAway("sleep")
      const leads = yield* handLeadOn({
        reason: "this computer sleeps",
        withinMs: LEAD_MOVES_BEFORE_SLEEP_WITHIN_MS,
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not hand on the leads it held before it sleeps; the other computers find a lead once it has been unheard for the grace.",
                { cause },
              ).pipe(Effect.as([])),
        ),
      )
      const released = yield* releaseClaimsBeforeAway({
        reason: "this computer sleeps",
        stopTurns: true,
        onlyWhereAnotherCanTake: true,
        withinMs: 4_000,
        askedAt,
        going: "sleep",
      })
      if (leads.some((one) => one.outcome === "moved"))
        yield* Effect.serviceOption(LeadConnections).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (connections) => connections.sleep,
            }),
          ),
        )
      return ok(input.request, input.options, { ...released, leads })
    }),
  "desktop.claimsBack": (input) =>
    Effect.gen(function* () {
      const refused = fromThisComputersDesktop(
        input,
        "tells its Gateway it woke",
      )
      if (refused !== undefined) return refused
      yield* Effect.serviceOption(LeadConnections).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (connections) => connections.wakeUp,
          }),
        ),
      )
      yield* askWhoLeadsAfterAway("this computer woke").pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not ask who leads after it woke; it finds out at its next look.",
                { cause },
              ),
        ),
      )
      return ok(input.request, input.options, yield* comeBackAfterAway)
    }),
} satisfies GatewayNonApiHandlers
