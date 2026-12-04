import { appReachedSpaceId } from "#outer/apps/app-space-reach"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { personRef } from "@outer/gate/contracts/context-identity"
import { personMainMount } from "#outer/spaces/main-mount"
import { taskExecutionIdentity } from "#outer/roots/runtime-identity"
import { RuntimeRpcInteractionsListResultSchema } from "@outer/gate/contracts/runtime-rpc"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  GatewayRequestAuth,
  getBearerToken,
  type GatewayAuthContext,
  type RuntimeEventEnvelope,
  type RuntimeRpcClientMessage,
} from "@outer/gate"
import { Clock, Data, Effect, Option, Schema } from "effect"
import {
  FleetSessionRuntimeState,
  FleetSessionVerificationService,
} from "#outer/fleet/session-verification-service"
import {
  fleetSessionAuthContext,
  fleetSessionAppConnection,
} from "#outer/gateway/http/fleet-session-auth"
import { authorizeTaskViewer } from "#outer/gateway/http/root-view"
import { readTaskPlace } from "#outer/roots/root-space"
import { createRuntimeLeasePayload } from "#outer/gateway/http/lease"
import { notReady, ok, unauthorized } from "#outer/gateway/http/responses"
import {
  RUNTIME_LEASE_NOT_READY_MESSAGE,
  runtimeCanAcceptLease,
  startRuntimeForLease,
} from "#outer/gateway/http/runtime-lease-readiness"
import { GATEWAY_RUNTIME_NOT_READY_CODE } from "@outer/gate/contracts/gateway-error"
import type { GatewayRouteContext } from "#outer/gateway/http/routes/context"
import type { RuntimeLeaseRequest } from "#outer/gateway/http/schemas"
import { assertRuntimeCommandAppAccess } from "#outer/runtime/services/command-access"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { OuterSpacesRepository } from "#outer/spaces/repository"

const ExplicitRuntimeTargetSchema = Schema.Struct({
  spaceSlug: Schema.optional(Schema.NonEmptyString),
  threadId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  rootId: Schema.optional(Schema.NonEmptyString),
})
const RuntimeEventTargetSchema = Schema.Struct({
  spaceId: Schema.optional(Schema.NonEmptyString),
  spaceSlug: Schema.optional(Schema.NonEmptyString),
  threadId: Schema.optional(Schema.NonEmptyString),
  rootId: Schema.optional(Schema.NonEmptyString),
})

function now() {
  return Clock.currentTimeMillis.pipe(
    Effect.map((value) => new Date(value).toISOString()),
  )
}

export function issueFleetRuntimeLease(
  context: GatewayRouteContext,
  input: RuntimeLeaseRequest,
) {
  return Effect.gen(function* () {
    const auth = context.auth
    if (
      !auth?.fleetSession ||
      input.clientKind === "runtime" ||
      input.transportMode === "network"
    )
      return unauthorized(
        context.request,
        context.options,
        "Fleet runtime lease principal or transport is not approved",
      )
    const runtimes = yield* FleetSessionRuntimeState
    const current = yield* runtimes.current(auth.personId)
    const runtime = current?.ready
      ? current
      : yield* startRuntimeForLease(auth.personId).pipe(
          Effect.andThen(runtimes.current(auth.personId)),
        )
    if (!runtime?.runtimeInstanceId || !runtimeCanAcceptLease(runtime))
      return notReady(context.request, context.options, {
        code: GATEWAY_RUNTIME_NOT_READY_CODE,
        message: RUNTIME_LEASE_NOT_READY_MESSAGE,
      })
    const ticket =
      yield* (yield* FleetSessionVerificationService).issueRuntimeSocketTicket({
        sessionToken:
          getBearerToken(context.request.headers.authorization) ?? "",
        runtimeInstanceId: runtime.runtimeInstanceId,
        now: yield* now(),
      })
    if (ticket.kind === "refused")
      return unauthorized(
        context.request,
        context.options,
        `Fleet runtime lease refused: ${ticket.error.code}`,
      )
    const lease = createRuntimeLeasePayload({
      request: context.request,
      leaseRequest: input,
      authPersonId: auth.personId,
      authToken: ticket.ticket,
      runtimeInstanceId: runtime.runtimeInstanceId,
    })
    return ok(context.request, context.options, {
      ...lease,
      expiresAt: ticket.expiresAt,
      capabilities: {
        commandSocket: true,
        uploads: auth.appScopes?.includes("uploads.write") ?? false,
      },
    })
  })
}

export function consumeFleetRuntimeSocketTicket(ticket: string) {
  return Effect.gen(function* () {
    const result =
      yield* (yield* FleetSessionVerificationService).consumeRuntimeSocketTicket(
        { ticket, now: yield* now() },
      )
    if (result.kind === "refused") return null
    return {
      auth: yield* fleetSessionAuthContext(result),
      runtimeInstanceId: result.runtimeInstanceId,
      transportMode: "direct" as const,
    }
  })
}

export class FleetRuntimeSocketAuthorityRevoked extends Data.TaggedError(
  "FleetRuntimeSocketAuthorityRevoked",
)<{ readonly message: string }> {}

export function currentFleetRuntimeSocketAuth(initial: GatewayAuthContext) {
  return Effect.gen(function* () {
    const session = initial.fleetSession
    if (!session)
      return yield* new FleetRuntimeSocketAuthorityRevoked({
        message: "Fleet runtime socket has no retained session authority",
      })
    const result =
      yield* (yield* FleetSessionVerificationService).authorizeSocketSession({
        sessionId: session.sessionId,
        tokenDigest: session.tokenDigest,
        requiredScope: "runtime.lease",
        targetSpace: null,
        now: yield* now(),
      })
    if (result.kind === "refused")
      return yield* new FleetRuntimeSocketAuthorityRevoked({
        message: `Fleet runtime socket authority refused: ${result.error.code}`,
      })
    const current = yield* fleetSessionAuthContext(result)
    if (
      current.personId !== initial.personId ||
      initial.appScopes?.some(
        (scope) => !current.appScopes.some((approved) => approved === scope),
      ) ||
      initial.appSpaceIds?.some(
        (spaceId) => !current.appSpaceIds.includes(spaceId),
      )
    )
      return yield* new FleetRuntimeSocketAuthorityRevoked({
        message: "Fleet runtime socket authority changed",
      })
    return current
  })
}

function requireScope(auth: GatewayAuthContext, scopes: ReadonlyArray<string>) {
  return scopes.some((scope) => auth.appScopes?.includes(scope))
    ? Effect.void
    : Effect.fail(
        new Error(`Fleet runtime request requires ${scopes.join(" or ")}`),
      )
}

function rootSpaceId(rootId: string) {
  return taskExecutionIdentity(rootId).pipe(
    Effect.map(({ spaceId }): string => spaceId),
  )
}

const outsideApprovedSpaces = () =>
  new Error("Fleet runtime request is outside its approved Spaces")

function requireSpaceId(auth: GatewayAuthContext, spaceId: string) {
  return auth.appSpaceIds?.includes(spaceId)
    ? Effect.succeed(spaceId)
    : Effect.fail(outsideApprovedSpaces())
}

function requireSpace(auth: GatewayAuthContext, spaceSlug: string) {
  return appReachedSpaceId({
    personId: auth.personId,
    spaceIds: auth.appSpaceIds ?? [],
    spaceSlug,
  }).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(outsideApprovedSpaces()),
        onSome: (spaceId) => Effect.succeed(spaceId),
      }),
    ),
  )
}

function requireNamedOrRootSpace(input: {
  readonly auth: GatewayAuthContext
  readonly spaceSlug: string | undefined
  readonly rootId: string | undefined
}) {
  return Effect.gen(function* () {
    const ofRoot =
      input.rootId === undefined ? undefined : yield* rootSpaceId(input.rootId)
    if (input.spaceSlug === undefined) {
      if (ofRoot === undefined) return undefined
      yield* requireSpaceId(input.auth, ofRoot)
      return (yield* readRulesSpace(yield* SqliteGatewayDatabase, ofRoot)).slug
    }
    const named = yield* requireSpace(input.auth, input.spaceSlug)
    return ofRoot === undefined || ofRoot === named
      ? input.spaceSlug
      : undefined
  })
}

function permitsInteractionSpace(
  auth: GatewayAuthContext,
  space: { readonly id: string; readonly slug: string },
) {
  return (
    auth.appSpaceIds?.includes(space.id) === true &&
    (!auth.fleetSession ||
      auth.fleetSession.approvedSpaceIds.includes(space.id))
  )
}

function requireInteractionSpace(input: {
  readonly auth: GatewayAuthContext
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly taskSpace: { readonly id: string; readonly slug: string }
}) {
  return Effect.gen(function* () {
    if (permitsInteractionSpace(input.auth, input.taskSpace)) return
    const main = yield* personMainMount(
      (yield* SqliteGatewayDatabase).db,
      input.viewer.contextIdentityId,
    )
    const personalSpace =
      main === undefined
        ? undefined
        : yield* (yield* OuterSpacesRepository).getUserSpaceById(
            input.viewer,
            main.spaceId,
          )
    if (!personalSpace || !permitsInteractionSpace(input.auth, personalSpace))
      yield* Effect.fail(
        new Error(
          "Interaction access requires its Task Space or the addressee's Main in the approved Spaces.",
        ),
      )
  })
}

function requireFleetRuntimeRoot(auth: GatewayAuthContext, rootId: string) {
  return Effect.gen(function* () {
    const connection = fleetSessionAppConnection(auth)
    if (!connection)
      return yield* Effect.fail(
        new Error("Fleet runtime root Task request has no app authority"),
      )
    const { taskTree } = yield* authorizeTaskViewer({
      rootId,
      personId: connection.personId,
      approvedSpaceIds: new Set(connection.reach?.spaceIds ?? []),
    })
    yield* requireSpaceId(auth, yield* rootSpaceId(taskTree.root.rootId))
    return taskTree
  })
}

export function authorizeFleetRuntimeInteraction(
  auth: GatewayAuthContext,
  requestId: string,
  operation: "read" | "reply",
) {
  return Effect.gen(function* () {
    yield* requireScope(
      auth,
      operation === "read"
        ? ["interactions.read"]
        : ["interactions.reply", "channels.interactions.reply"],
    )
    const viewer = personRef(auth.personId)
    const interaction = yield* readAddressedInteraction({ viewer, requestId })
    if (!interaction)
      return yield* Effect.fail(
        new Error("The addressed interaction is unavailable."),
      )
    const task = yield* (yield* TaskQueryService).getTask(interaction.taskId)
    if (
      Option.isNone(task) ||
      task.value.rootRef.taskId !== interaction.rootId ||
      task.value.identity.personId !== interaction.personId ||
      task.value.identity.spaceId !== interaction.spaceId
    )
      return yield* Effect.fail(
        new Error("Interaction access requires its exact current Task space."),
      )
    yield* requireInteractionSpace({
      auth,
      viewer,
      taskSpace: {
        id: task.value.spaceRef.spaceId,
        slug: (yield* readRulesSpace(
          yield* SqliteGatewayDatabase,
          task.value.spaceRef.spaceId,
        )).slug,
      },
    })
    return interaction
  })
}

export function filterFleetRuntimeInteractions(
  auth: GatewayAuthContext,
  result: GatewayUnknownValue,
) {
  return Effect.gen(function* () {
    yield* requireScope(auth, ["interactions.read"])
    const decoded = yield* Schema.decodeUnknownEffect(
      RuntimeRpcInteractionsListResultSchema,
    )(result)
    const interactions = yield* Effect.filter(
      decoded.interactions,
      (interaction) =>
        Effect.gen(function* () {
          const identity = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ id: Schema.NonEmptyString }),
          )(interaction)
          const current = yield* authorizeFleetRuntimeInteraction(
            auth,
            identity.id,
            "read",
          )
          return (
            current.status === "pending" &&
            current.rootId === interaction.rootId &&
            current.spaceId === interaction.spaceId
          )
        }).pipe(Effect.catch(() => Effect.succeed(false))),
    )
    const blockers = yield* Effect.filter(decoded.blockers, (blocker) =>
      Effect.gen(function* () {
        const task = yield* (yield* TaskQueryService).getTask(blocker.taskId)
        if (Option.isNone(task) || task.value.rootRef.taskId !== blocker.rootId)
          return false
        if (
          interactions.some(
            (interaction) =>
              interaction.id === blocker.interactionId &&
              interaction.rootId === blocker.rootId &&
              interaction.taskId === blocker.taskId,
          )
        )
          return true
        yield* requireSpaceId(auth, task.value.identity.spaceId)
        return (
          !auth.fleetSession ||
          auth.fleetSession.approvedSpaceIds.includes(
            task.value.spaceRef.spaceId,
          )
        )
      }).pipe(Effect.catch(() => Effect.succeed(false))),
    )
    return { ...decoded, interactions, blockers }
  })
}

export function authorizeFleetRuntimeMessage(input: {
  readonly auth: GatewayAuthContext
  readonly request: RuntimeRpcClientMessage
}) {
  return Effect.gen(function* () {
    const { auth, request } = input
    switch (request.method) {
      case "initialize":
      case "ping":
      case "runtime.status.get":
        return yield* Effect.void
      case "space.follow":
      case "space.unfollow":
        return yield* Effect.fail(
          new Error(
            "Fleet runtime clients observe a Space through its events, not a followed view",
          ),
        )
      case "space.subscribe":
      case "space.unsubscribe":
        yield* requireScope(auth, ["spaces.read", "task.observe"])
        yield* requireSpace(auth, request.params.spaceSlug)
        return yield* Effect.void
      case "thread.opened":
        yield* requireScope(auth, ["task.observe"])
        yield* requireFleetRuntimeRoot(
          auth,
          (yield* readTaskPlace(request.params.taskId))?.rootId ??
            request.params.taskId,
        )
        return yield* Effect.void
      case "upload.start":
        yield* requireScope(auth, ["uploads.write"])
        yield* requireSpace(auth, request.params.spaceSlug)
        return yield* Effect.void
      case "upload.chunk":
      case "upload.finish":
      case "upload.abort":
        yield* requireScope(auth, ["uploads.write"])
        return yield* Effect.void
      case "interactions.list":
        yield* requireScope(auth, ["interactions.read"])
        return yield* Effect.void
      case "interactions.read":
        yield* authorizeFleetRuntimeInteraction(
          auth,
          request.params.requestId,
          "read",
        )
        return yield* Effect.void
      case "interactions.reply":
        yield* authorizeFleetRuntimeInteraction(
          auth,
          request.params.requestId,
          "reply",
        )
        return yield* Effect.void
      case "commands.list":
      case "commands.execute":
      case "workspace.describe":
      case "workspace.grants.revoke": {
        const target = yield* Schema.decodeUnknownEffect(
          ExplicitRuntimeTargetSchema,
        )(request.params ?? {})
        const rootId = target.rootId ?? target.threadId
        const taskTree = rootId
          ? yield* requireFleetRuntimeRoot(auth, rootId)
          : null
        const spaceSlug = yield* requireNamedOrRootSpace({
          auth,
          spaceSlug: target.spaceSlug,
          rootId: taskTree?.root.rootId,
        })
        if (!spaceSlug)
          return yield* Effect.fail(
            new Error(
              "Fleet runtime command requires an exact approved Space or root Task",
            ),
          )
        yield* assertRuntimeCommandAppAccess({
          action: request.method,
          spaceSlug,
        })
        return yield* Effect.void
      }
      default:
        return yield* Effect.fail(
          new Error("This operation requires its scoped public app route"),
        )
    }
  }).pipe(Effect.provideService(GatewayRequestAuth, { auth: input.auth }))
}

export function authorizeFleetRuntimeEvent(
  auth: GatewayAuthContext,
  event: RuntimeEventEnvelope,
) {
  return Effect.gen(function* () {
    if (event.personId !== auth.personId) return false
    yield* requireScope(auth, [
      "spaces.read",
      "tasks.read",
      "runs.read",
      "task.observe",
    ])
    const direct = yield* Schema.decodeUnknownEffect(RuntimeEventTargetSchema)(
      event,
    )
    const properties = yield* Schema.decodeUnknownEffect(
      RuntimeEventTargetSchema,
    )(event.properties ?? {})
    const rootId =
      direct.rootId ??
      direct.threadId ??
      properties.rootId ??
      properties.threadId
    const spaceSlug = direct.spaceSlug ?? properties.spaceSlug
    const spaceIds = [direct.spaceId, properties.spaceId].filter(
      (spaceId) => spaceId !== undefined,
    )
    if (
      rootId === undefined &&
      spaceSlug === undefined &&
      spaceIds.length === 0
    )
      return false
    if (rootId !== undefined) yield* requireFleetRuntimeRoot(auth, rootId)
    if (spaceSlug !== undefined) yield* requireSpace(auth, spaceSlug)
    yield* Effect.forEach(spaceIds, (spaceId) => requireSpaceId(auth, spaceId))
    return true
  }).pipe(Effect.catch(() => Effect.succeed(false)))
}
