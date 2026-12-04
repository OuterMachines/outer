import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Effect, Schema } from "effect"
import type { PairedUploadAuthority } from "#outer/apps/paired-upload-service"
import {
  FleetSeatMutationSchema,
  fleetSeatMutationCreated,
  type FleetSeatMutation,
} from "#outer/fleet/seat-mutation-contract"
import {
  FleetSeatMutationError,
  FleetSeatMutationService,
  type SeatMutationActor,
} from "#outer/fleet/seat-mutation-service"
import { jsonResponse, ok, refusal } from "#outer/gateway/http/responses"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"

export const pairedSeatMutationActor = (input: {
  readonly auth: GatewayRouteContext["auth"]
  readonly owner: OwnerPrincipalRef
  readonly upload?: PairedUploadAuthority
  readonly appId?: string
}): SeatMutationActor | null => {
  const personId = input.auth?.personId?.trim()
  const appConnectionId = input.auth?.appConnectionId?.trim()
  if (
    input.auth?.authPrincipal !== "app_token" ||
    !personId ||
    !appConnectionId
  )
    return null
  const approvedSpaceIds = new Set(input.auth.appSpaceIds ?? [])
  const spacesToMake = new Set(input.auth.appSpacesToMake ?? [])
  return {
    personId: personId,
    everySpace: approvedSpaceIds.size === 0 && spacesToMake.size === 0,
    approvedSpaceIds,
    spacesToMake,
    appConnectionId,
    appId: input.appId?.trim() || input.auth.fleetSession?.appId || "",
    upload: input.upload ?? {
      personId,
      ownerPrincipal: input.owner,
      connectionId: appConnectionId,
      approvedSpaceIds,
    },
  }
}

export const dispatchPairedSeatMutation = (input: {
  readonly context: Pick<GatewayRouteContext, "request" | "auth" | "options">
  readonly owner: OwnerPrincipalRef
  readonly mutation: FleetSeatMutation
  readonly actor: SeatMutationActor
}) =>
  Effect.gen(function* () {
    const mutations = yield* FleetSeatMutationService
    const mutation = yield* Schema.decodeUnknownEffect(
      FleetSeatMutationSchema,
      { onExcessProperty: "error" },
    )(input.mutation)
    const committed = yield* mutations.executeLocal({
      owner: input.owner,
      mutation,
      actor: input.actor,
    })
    return {
      kind: "mutated" as const,
      representation: committed.representation,
      created: fleetSeatMutationCreated(mutation),
    }
  }).pipe(
    Effect.catchIf(
      (cause) => cause instanceof FleetSeatMutationError,
      (cause) => {
        const code = cause.code
        const message = cause.message
        return Effect.succeed({
          kind: "refused" as const,
          code,
          response:
            code === "command_conflict" || code === "seat_changed"
              ? refusal(input.context.request, input.context.options, {
                  status: 409,
                  code,
                  message,
                })
              : jsonResponse(
                  input.context.request,
                  input.context.options,
                  {
                    ok: false,
                    error: { code, message, deliveryState: "not_started" },
                  },
                  code === "target_forbidden"
                    ? 403
                    : code === "invalid_request"
                      ? 400
                      : code === "wrong_target"
                        ? 404
                        : code === "storage_insufficient"
                          ? 507
                          : 503,
                ),
        })
      },
    ),
  )

export const respondPairedSeatMutation = (
  input: Parameters<typeof dispatchPairedSeatMutation>[0],
) =>
  dispatchPairedSeatMutation(input).pipe(
    Effect.map((outcome) =>
      outcome.kind === "refused"
        ? outcome.response
        : ok(
            input.context.request,
            input.context.options,
            outcome.representation,
            outcome.created ? 201 : 200,
          ),
    ),
  )
