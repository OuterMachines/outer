import { personRef } from "@outer/gate/contracts/context-identity"
import type { StoredTask } from "#outer/task/persistence/task-attempts"
import {
  ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS,
  attemptApiDigest,
  commitAttemptApiGrant,
  ATTEMPT_API_GRANT_SCHEMA_VERSION,
} from "@outer/gate/contracts/attempt-api-grant"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import {
  GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
  type GatewayConnectionSelection,
  isLoopbackHttpEndpoint,
} from "@outer/gate/contracts/gateway-connectivity"
import { Data, Effect, Option } from "effect"
import { GatewayConnectivityService } from "#outer/database/gateway-connectivity-service"
import { GatewayOwnApiRoute } from "#outer/egress/gateway-own-api-route"

export class AttemptApiAuthorityError extends Data.TaggedError(
  "AttemptApiAuthorityError",
)<{
  readonly code:
    | "grant_invalid"
    | "attempt_unavailable"
    | "permission_revoked"
    | "route_unavailable"
    | "operation_refused"
    | "approval_refused"
    | "person_only_setting"
    | "credential_unavailable"
  readonly message: string
  readonly reason?: "gateway_selection_failed" | "selected_binding_changed"
}> {}

export const attemptApiRefused = (
  code: AttemptApiAuthorityError["code"],
  reason?: AttemptApiAuthorityError["reason"],
) =>
  new AttemptApiAuthorityError({
    code,
    reason,
    message: `Attempt API authority refused: ${code}${reason ? ` (${reason})` : ""}.`,
  })

const personOnlyAsk = (operationId: string) =>
  operationId === "users.me.networkOptions.change"
    ? "draft it with draft_config, subject network and action update, and the person saves it from the form"
    : "ask the person to change it in the app"

export const attemptApiPersonOnly = (operationId: string) =>
  new AttemptApiAuthorityError({
    code: "person_only_setting",
    message: `person_only_setting: an Attempt cannot call ${operationId}, because it changes a setting only the person changes; ${personOnlyAsk(operationId)}. Nothing changed.`,
  })

export const attemptApiDeclined = (message: string | undefined) =>
  new AttemptApiAuthorityError({
    code: "approval_refused",
    message: message ?? "The Gateway API change was not approved.",
  })

function attemptApiEndpoint(selection: GatewayConnectionSelection) {
  return Effect.try({
    try: () => {
      const endpoint = new URL(selection.candidate.endpoint)
      if (endpoint.protocol === "wss:") endpoint.protocol = "https:"
      if (
        (endpoint.protocol !== "https:" && !isLoopbackHttpEndpoint(endpoint)) ||
        endpoint.pathname !== "/" ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      )
        throw attemptApiRefused("route_unavailable")
      return endpoint.origin
    },
    catch: () => attemptApiRefused("route_unavailable"),
  })
}

export function selectAttemptApiRoute(input: {
  readonly principal: ContextIdentityRef
  readonly minimumLocationGeneration: number
  readonly now: string
}) {
  return Effect.gen(function* () {
    const connectivity = yield* Effect.serviceOption(GatewayConnectivityService)
    if (Option.isNone(connectivity))
      return yield* attemptApiRefused("route_unavailable")
    const ownOrigin = Option.flatMap(
      yield* Effect.serviceOption(GatewayOwnApiRoute),
      (route) => Option.fromUndefinedOr(route.origin),
    )
    const selection = yield* connectivity.value
      .select({
        gatewayContext: input.principal,
        minimumLocationGeneration: input.minimumLocationGeneration,
        now: input.now,
        directCandidates: Option.match(ownOrigin, {
          onNone: () => [],
          onSome: (endpoint) => [
            {
              schemaVersion: GATEWAY_CONNECTIVITY_SCHEMA_VERSION,
              candidateId: `own:${input.principal.contextIdentityId}`,
              sourceKind: "direct",
              sourceRef: "own:api-route",
              gatewayContext: input.principal,
              locationGeneration: input.minimumLocationGeneration,
              endpoint,
              displayLabel: "This Gateway",
              priority: 0,
              advertisedAt: input.now,
              expiresAt: null,
            },
          ],
        }),
      })
      .pipe(
        Effect.catchTag("GatewayConnectivityError", () =>
          Effect.fail(
            attemptApiRefused("route_unavailable", "gateway_selection_failed"),
          ),
        ),
      )
    const endpoint = yield* attemptApiEndpoint(selection)
    return { selection, endpoint }
  })
}

export function admitAttemptApiGrant(input: {
  readonly task: StoredTask
  readonly attemptId: string
  readonly place: TaskPlaceBinding
  readonly computerId: string
  readonly spaceId: string
  readonly issuedAt: string
  readonly deadlineAt: string | null
}) {
  return Effect.gen(function* () {
    const principal = personRef(input.task.identity.personId)
    const { selection, endpoint } = yield* selectAttemptApiRoute({
      principal,
      minimumLocationGeneration: 1,
      now: input.issuedAt,
    })
    return yield* commitAttemptApiGrant({
      schemaVersion: ATTEMPT_API_GRANT_SCHEMA_VERSION,
      principal,
      rootId: input.task.rootRef.taskId,
      taskId: input.task.taskId,
      attemptId: input.attemptId,
      spaceId: input.spaceId,
      place: input.place,
      audience: {
        gatewayContext: selection.authenticatedGatewayContext,
        computer: { computerId: input.computerId },
        locationGeneration: selection.authenticatedLocationGeneration,
        candidateId: selection.candidate.candidateId,
        routeRef: selection.routeRef,
        endpointDigest: yield* attemptApiDigest(endpoint),
      },
      correlationPrefix: `attempt-api:${input.attemptId}`,
      issuedAt: input.issuedAt,
      expiresAt: new Date(
        Math.min(
          Date.parse(input.issuedAt) + ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS,
          input.deadlineAt === null ? Infinity : Date.parse(input.deadlineAt),
        ),
      ).toISOString(),
    })
  }).pipe(
    Effect.mapError((error) =>
      error instanceof AttemptApiAuthorityError
        ? error
        : attemptApiRefused("grant_invalid"),
    ),
  )
}
