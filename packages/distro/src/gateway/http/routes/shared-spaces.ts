import {
  RoomFolderReadSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import {
  roomResources,
  roomFolderContent,
} from "#outer/spaces/shared-rooms/shared-resource-view"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TaskControlRequestSchema,
  TaskTurnRequestSchema,
} from "@outer/gate/contracts/gateway-api-operation-schemas"
import { GatewayTaskViewsInputSchema } from "@outer/gate/contracts/gateway-api-tasks-schemas"
import {
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
} from "@outer/gate/contracts/runtime-rpc"
import {
  JoinedSharedSpaceJoinInputSchema,
  SharedSpaceInviteCreateInputSchema,
  SharedSpaceInviteRedeemInputSchema,
  SharedSpaceMemberUpdateInputSchema,
  SharedSpaceSessionExchangeInputSchema,
  type SharedSpaceAccountEntry,
  type SharedSpaceAccountsResponse,
  type SharedSpaceRoomSummary,
} from "@outer/gate/contracts/shared-spaces"
import { decodeSpaceMountRef } from "@outer/gate/contracts/space-refs"
import {
  SpaceThreadAskAnswerRequestSchema,
  SpaceThreadSnapshotRequestSchema,
  SpaceThreadStartedRunsRequestSchema,
} from "@outer/gate/contracts/space-thread"
import {
  PERSON_TASK_ATTEMPTS_SHOWN,
  PERSON_TASK_OUTPUTS_SHOWN,
  personTaskAttempt,
  TASK_ATTEMPTS_PAGE_MOST,
  TASK_OUTPUTS_PAGE_MOST,
  TaskAttemptsPageSchema,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  TASK_VERB_COMMAND_SCHEMA_VERSION,
  type TaskVerbCommand,
} from "@outer/gate/contracts/task-commands"
import { TaskCreateSchema } from "@outer/gate/contracts/task-graph"
import { TaskBusyRefusalCode } from "@outer/gate/contracts/task-intake"
import { TurnSchema } from "@outer/gate/contracts/turn-intake"
import {
  GatewayEventBus,
  outerTaskAddress,
  type GatewayAuthContext,
  type RuntimeEventEnvelope,
} from "@outer/gate"
import { createRuntimeEvent } from "#outer/runtime/events"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { runSocketRaw } from "@outer/utils/socket"
import { eq } from "drizzle-orm"
import { SPACE_SHARING_DEVICE_SCOPES } from "@outer/gate/contracts/app-management"
import {
  Deferred,
  Effect,
  Option,
  Predicate,
  Result,
  Schema,
  Stream,
} from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import { COMPUTER_REMOVED } from "#outer/computers/removed-computer-starts"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { executionSelectionRefusal } from "#outer/gateway/http/domain-refusals"
import { requestShellOrigin } from "#outer/gateway/http/fields"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  badRequest,
  forbidden,
  jsonResponse,
  notFound,
  ok,
  outgoingPersonTaskSpaceView,
  outgoingPersonTaskView,
  outgoingTaskAttempts,
  readJsonBody,
  refusal,
  taskReaderOf,
  unauthorized,
} from "#outer/gateway/http/responses"
import { runtimeSocketEventStringProperty } from "#outer/gateway/http/runtime-socket-state"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
  GatewayRouteInput,
  GatewayRouteResult,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"
import { answerTaskTranscript } from "#outer/gateway/http/routes/task"
import { turnRefusalResponse } from "#outer/gateway/http/routes/turns"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import { requestPersonTaskVerb } from "#outer/roots/task-command-relay"
import { modelAccountRows } from "#outer/plugins/model-accounts"
import {
  findJoinedRemoteSpaceRow,
  GuestRoomProxyError,
  joinSharedSpace,
  leaveJoinedSharedSpace,
  listJoinedSharedSpaces,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import {
  ensureRemoteRoomConnection,
  isRemoteRoomBridgeConnected,
  stopRemoteRoomConnection,
} from "#outer/spaces/shared-rooms/guest-room-socket"
import {
  registerRoomMemberBridge,
  RoomClientFrameJsonSchema,
  type RoomServerEgressFrame,
} from "#outer/spaces/shared-rooms/room-member-bridge"
import {
  ownerDisplayNameOf,
  ownerFleetAddresses,
  spaceDisplayMetaOf,
} from "#outer/spaces/shared-rooms/room-addresses"
import {
  createSharedSpaceInvite,
  getSharedSpaceSharingOverview,
  leaveSharedSpaceRoom,
  redeemSharedSpaceInvite,
  revokeSharedSpaceInvite,
  SharedSpaceInviteError,
  updateSharedSpaceMember,
} from "#outer/spaces/shared-rooms/room-invites"
import {
  consumeSharedSpaceSocketTicket,
  exchangeSharedSpaceSession,
  SharedSpaceSessionError,
} from "#outer/spaces/shared-rooms/room-sessions"
import { openRoomMemberChanges } from "#outer/spaces/shared-rooms/room-stream"
import { defaultRootFor } from "#outer/spaces/default-root"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { answerSpaceThreadAsk } from "#outer/spaces/thread/ask-answer"
import { SpaceThreadProjectionService } from "#outer/spaces/thread/space-thread-projector"
import { createTaskForPerson } from "#outer/task/composition/task-create-person"
import { reopenThread, ThreadOpen } from "#outer/task/ingress/thread-reopen"
import { TurnIntake, turnChoices } from "#outer/task/ingress/turn-intake"
import {
  readTaskOutputs as readTaskOutputsOf,
  taskOutputPage,
} from "#outer/task/outputs/task-outputs"
import {
  NO_TASK_CONTENT,
  PERSON_TASK_WINDOW,
} from "#outer/task/projections/content"
import { TaskQueryService } from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"

import {
  isPersonalDevice,
  deviceRequestedScopes,
} from "#outer/gateway/http/paired-device-operations"
import { requiredAppRouteAllowed } from "#outer/gateway/http/routes/public-apps/access"

const strict = { onExcessProperty: "error" } as const
const ROOM_TICKET_SUBPROTOCOL_PREFIX = "outer.room-ticket.v1."
const ROOM_TASK_EVENT_TYPES: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
])

const OutputsCursorJson = Schema.fromJsonString(
  Schema.Struct({ before: Schema.String }),
)
const AttemptsCursorJson = Schema.fromJsonString(
  Schema.Struct({ attemptsBefore: Schema.String }),
)

const requireSharingAccess = (context: GatewayRouteInput) =>
  Effect.gen(function* () {
    const { request, options, auth } = context
    if (!auth)
      return {
        ok: false as const,
        response: unauthorized(request, options, "Authentication is required."),
      }
    if (
      isPersonalDevice(auth) &&
      auth.appConnectionId &&
      requiredAppRouteAllowed(context)
    ) {
      if (yield* deviceRequestedScopes(auth, SPACE_SHARING_DEVICE_SCOPES))
        return { ok: true as const, personId: auth.personId }
      return {
        ok: false as const,
        response: forbidden(
          request,
          options,
          "Pair this phone again on this computer to enable Space sharing.",
        ),
      }
    }
    if (
      auth.authPrincipal === "computer_token" ||
      auth.authPrincipal === "app_token" ||
      auth.authPrincipal === "room_token" ||
      auth.apiGrant !== undefined
    )
      return {
        ok: false as const,
        response: forbidden(
          request,
          options,
          "Only the signed-in person or their approved phone can manage shared Spaces.",
        ),
      }
    return { ok: true as const, personId: auth.personId }
  })

function inviteErrorResponse(
  context: GatewayRouteContext,
  error: SharedSpaceInviteError,
) {
  const { request, options } = context
  const status =
    error.code === "not_found"
      ? 404
      : error.code === "forbidden" || error.code === "managed_policy"
        ? 403
        : error.code === "invite_invalid" ||
            error.code === "invite_expired" ||
            error.code === "invite_used" ||
            error.code === "invite_spent"
          ? 400
          : 409
  return refusal(request, options, {
    status,
    code: error.code,
    message: error.message,
  })
}

function sessionErrorResponse(
  context: GatewayRouteContext,
  error: SharedSpaceSessionError,
) {
  const { request, options } = context
  const status =
    error.code === "not_found"
      ? 404
      : error.code === "revoked"
        ? 403
        : error.code === "wrong_computer" || error.code === "replayed"
          ? 409
          : 401
  return refusal(request, options, {
    status,
    code: error.code,
    message: error.message,
  })
}

function proxyErrorResponse(
  context: GatewayRouteContext,
  error: GuestRoomProxyError,
) {
  const { request, options } = context
  const status =
    error.status === 400 ||
    error.status === 401 ||
    error.status === 403 ||
    error.status === 404 ||
    error.status === 409 ||
    error.status === 503
      ? error.status
      : 503
  return refusal(request, options, {
    status,
    code: error.code,
    message: error.message,
  })
}

function notifyLocalSpacesChanged(personId: string, spaceId: string) {
  return Effect.gen(function* () {
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(bus)) return
    yield* bus.value
      .publish(
        createRuntimeEvent({
          personId,
          type: RUNTIME_EVENT_SPACE_CHANGED,
          source: "shared-spaces",
          spaceId,
          properties: { spaceId },
        }),
      )
      .pipe(Effect.ignore)
  })
}

type RoomSessionContext = {
  readonly auth: GatewayAuthContext
  readonly spaceId: string
  readonly ownerPersonId: string
  readonly memberPersonId: string
  readonly role: "contributor" | "viewer"
}

function withRoomSession<R>(
  context: GatewayRouteInput,
  options: { readonly write?: boolean },
  run: (room: RoomSessionContext) => GatewayRouteResult<R>,
) {
  return Effect.gen(function* () {
    const { request, options: httpOptions } = context
    const auth = context.auth
    if (
      auth === null ||
      auth.authPrincipal !== "room_token" ||
      auth.roomSession === undefined
    ) {
      return unauthorized(
        request,
        httpOptions,
        "A valid shared Space room session token is required.",
      )
    }
    const pathSpaceId = routeParameter(context, "spaceId")
    if (pathSpaceId !== auth.roomSession.spaceId) {
      return forbidden(
        request,
        httpOptions,
        "This room token is not authorized for that Space.",
      )
    }
    if (options.write && auth.roomSession.role !== "contributor") {
      return refusal(request, httpOptions, {
        status: 403,
        code: "viewer_read_only",
        message: "Viewers can read this Space, not post or start work in it.",
      })
    }
    return yield* run({
      auth,
      spaceId: auth.roomSession.spaceId,
      ownerPersonId: auth.roomSession.ownerPersonId,
      memberPersonId: auth.personId,
      role: auth.roomSession.role,
    })
  })
}

function roomResourceResponse<A, R>(
  input: GatewayRouteInput,
  read: Effect.Effect<A, SpaceResourceFailure, R>,
) {
  return read.pipe(
    Effect.match({
      onFailure: (error) =>
        error.code === "unavailable" || error.code === "unsupported"
          ? refusal(input.request, input.options, {
              status: 503,
              code: "unavailable",
              message: "Shared Folder permissions cannot be confirmed.",
            })
          : notFound(input.request, input.options),
      onSuccess: (answer) => ok(input.request, input.options, answer),
    }),
  )
}

function roomTaskResponse(input: {
  readonly personId: string
  readonly task: TaskView
  readonly auth: GatewayAuthContext
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readRulesSpace(
      database,
      input.task.identity.spaceId,
    ).pipe(Effect.option)
    const address = Option.isNone(space)
      ? undefined
      : outerTaskAddress(
          { identity: input.personId, space: space.value.slug },
          input.task.taskId,
        )
    const response = {
      taskId: input.task.taskId,
      taskRef: { kind: "task" as const, taskId: input.task.taskId },
      task: yield* outgoingPersonTaskView(input.task, taskReaderOf(input.auth)),
    }
    return address !== undefined && Result.isSuccess(address)
      ? { ...response, address: address.success }
      : response
  })
}

function pageLimit(text: string | null, most: number) {
  if (text === null) return undefined
  const limit = /^[1-9][0-9]{0,3}$/u.test(text) ? Number(text) : Number.NaN
  return Number.isInteger(limit) && limit <= most ? limit : null
}

function roomScopeForRequest(
  room: RoomSessionContext,
  scope: Schema.Schema.Type<typeof SpaceThreadSnapshotRequestSchema>["scope"],
) {
  return Effect.gen(function* () {
    if (scope.kind === "space") {
      const treeOwner = personRef(room.memberPersonId)
      return {
        kind: "space" as const,
        treeOwner,
        mountRef: decodeSpaceMountRef({
          kind: "space_mount",
          treeOwner,
          mountId: `remote-space:${room.spaceId}`,
          revision: 1,
        }),
        includeDescendants: true as const,
      }
    }
    const queries = yield* TaskQueryService
    const visible = yield* viewerVisibleTask({
      queries,
      taskId: scope.rootRef.taskId,
      ownerPrincipal: personRef(room.memberPersonId),
      reader: { kind: "person", personId: room.memberPersonId },
      window: NO_TASK_CONTENT,
    })
    if (
      Option.isNone(visible) ||
      visible.value.identity.spaceId !== room.spaceId
    ) {
      return null
    }
    return scope
  })
}

type RoomSocketTicket = {
  readonly ticket: string
  readonly acceptedSubprotocol?: string
}

type RoomSocketServerFrame =
  | {
      readonly type: "room.ready"
      readonly spaceId: string
      readonly role: "contributor" | "viewer"
    }
  | {
      readonly type: "room.changed"
      readonly spaceId: string
      readonly eventType: string
      readonly taskId?: string
    }
  | {
      readonly type: "room.role"
      readonly spaceId: string
      readonly role: "contributor" | "viewer"
    }
  | {
      readonly type: "room.revoked"
      readonly spaceId: string
    }
  | RoomServerEgressFrame

const decodeRoomClientFrame = Schema.decodeUnknownOption(
  RoomClientFrameJsonSchema,
)
const roomFrameDecoder = new TextDecoder()

function extractRoomSocketTicket(context: GatewayRouteInput): RoomSocketTicket {
  const header = context.request.headers["sec-websocket-protocol"] ?? ""
  const protocols = header
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
  const matched = protocols.find((protocol) =>
    protocol.startsWith(ROOM_TICKET_SUBPROTOCOL_PREFIX),
  )
  if (matched) {
    const raw = matched.slice(ROOM_TICKET_SUBPROTOCOL_PREFIX.length).trim()
    try {
      return { ticket: decodeURIComponent(raw), acceptedSubprotocol: matched }
    } catch {
      return { ticket: raw, acceptedSubprotocol: matched }
    }
  }
  const queryTicket = context.url.searchParams.get("ticket")?.trim() ?? ""
  return { ticket: queryTicket }
}

function roomSocketHandler(context: GatewayRouteInput) {
  const { request, options } = context
  return Effect.gen(function* () {
    const pathSpaceId = routeParameter(context, "spaceId")
    const presented = extractRoomSocketTicket(context)
    if (!presented.ticket) {
      return unauthorized(
        request,
        options,
        "A one-time shared Space room socket ticket is required.",
      )
    }
    const ticketAuth = yield* consumeSharedSpaceSocketTicket(
      presented.ticket,
    ).pipe(Effect.result)
    if (Result.isFailure(ticketAuth)) {
      return ticketAuth.failure._tag === "SharedSpaceSessionError"
        ? sessionErrorResponse(context, ticketAuth.failure)
        : unauthorized(
            request,
            options,
            "The shared Space socket ticket could not be verified.",
          )
    }
    const auth = ticketAuth.success
    if (
      auth.roomSession === undefined ||
      auth.roomSession.spaceId !== pathSpaceId
    ) {
      return forbidden(
        request,
        options,
        "This room socket ticket is not authorized for that Space.",
      )
    }
    const roomSession = auth.roomSession
    const memberPersonId = auth.personId

    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    const sendJson = (payload: RoomSocketServerFrame) =>
      write(JSON.stringify(payload)).pipe(Effect.ignore)
    const closeWith = (code: number, reason: string) =>
      write(new Socket.CloseEvent(code, reason)).pipe(Effect.ignore)

    const database = yield* SqliteGatewayDatabase
    const memberHub = yield* openRoomMemberChanges(database)
    const eventBus = yield* GatewayEventBus
    const ended = yield* Deferred.make<void>()

    const sendRoomEvent = (event: RuntimeEventEnvelope) => {
      if (!ROOM_TASK_EVENT_TYPES.has(event.type)) return Effect.void
      const eventSpaceId = runtimeSocketEventStringProperty(event, "spaceId")
      if (eventSpaceId !== roomSession.spaceId) return Effect.void
      const taskId = runtimeSocketEventStringProperty(event, "taskId")
      const frame: RoomSocketServerFrame =
        taskId === null
          ? {
              type: "room.changed",
              spaceId: roomSession.spaceId,
              eventType: event.type,
            }
          : {
              type: "room.changed",
              spaceId: roomSession.spaceId,
              eventType: event.type,
              taskId,
            }
      return sendJson(frame)
    }

    const bridge = registerRoomMemberBridge({
      spaceId: roomSession.spaceId,
      memberPersonId,
      role: roomSession.role,
      sendFrame: (frame) => {
        Effect.runFork(sendJson(frame))
      },
    })

    yield* Effect.raceAll([
      runSocketRaw(upgraded.socket, (raw) => {
        const text = Predicate.isString(raw)
          ? raw
          : raw instanceof Uint8Array
            ? roomFrameDecoder.decode(raw)
            : null
        if (text === null) return
        const decoded = decodeRoomClientFrame(text)
        if (Option.isSome(decoded)) {
          bridge.handleClientFrame(decoded.value)
        }
      }).pipe(
        Effect.ignore,
        Effect.ensuring(Deferred.succeed(ended, undefined)),
      ),
      Effect.gen(function* () {
        yield* sendJson({
          type: "room.ready",
          spaceId: roomSession.spaceId,
          role: roomSession.role,
        })
        yield* Effect.raceAll([
          eventBus
            .subscribe({ personId: roomSession.ownerPersonId })
            .pipe(Stream.runForEach(sendRoomEvent)),
          Stream.fromPubSub(memberHub).pipe(
            Stream.filter(
              (change) =>
                change.spaceId === roomSession.spaceId &&
                change.personId === memberPersonId,
            ),
            Stream.runForEach((change) =>
              Effect.gen(function* () {
                if (change.status === "revoked") {
                  bridge.unregister("Shared Space access revoked.")
                  yield* sendJson({
                    type: "room.revoked",
                    spaceId: roomSession.spaceId,
                  })
                  yield* closeWith(4403, "room_access_revoked")
                  yield* Deferred.succeed(ended, undefined)
                  return
                }
                bridge.updateRole(change.role)
                yield* sendJson({
                  type: "room.role",
                  spaceId: roomSession.spaceId,
                  role: change.role,
                })
              }),
            ),
          ),
          Deferred.await(ended),
        ])
      }),
    ]).pipe(Effect.ensuring(Effect.sync(() => bridge.unregister())))
    return HttpServerResponse.empty(
      socketUpgradeResponse({
        acceptedSubprotocol: presented.acceptedSubprotocol,
      }),
    )
  })
}

export const sharedSpaceOperations = {
  "users.me.spaces.sharing.get": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceSlug")
      return yield* getSharedSpaceSharingOverview({
        ownerPersonId: caller.personId,
        spaceRef,
      }).pipe(
        Effect.map((overview) => ok(input.request, input.options, overview)),
        Effect.catchTag("SharedSpaceInviteError", (error) =>
          Effect.succeed(inviteErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.spaces.invites.create": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceSlug")
      const body = yield* decodeRequest(
        SharedSpaceInviteCreateInputSchema,
        strict,
      )((yield* readJsonBody(input.request)) ?? {})
      return yield* createSharedSpaceInvite({
        ownerPersonId: caller.personId,
        spaceRef,
        body,
        requestOrigin: requestShellOrigin(input.request),
      }).pipe(
        Effect.map((created) => ok(input.request, input.options, created, 201)),
        Effect.catchTag("SharedSpaceInviteError", (error) =>
          Effect.succeed(inviteErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.spaces.invites.revoke": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceSlug")
      const inviteId = routeParameter(input, "inviteId")
      return yield* revokeSharedSpaceInvite({
        ownerPersonId: caller.personId,
        spaceRef,
        inviteId,
      }).pipe(
        Effect.map((revoked) => ok(input.request, input.options, revoked)),
        Effect.catchTag("SharedSpaceInviteError", (error) =>
          Effect.succeed(inviteErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.spaces.members.update": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceSlug")
      const memberPersonId = routeParameter(input, "memberId")
      const body = yield* decodeRequest(
        SharedSpaceMemberUpdateInputSchema,
        strict,
      )((yield* readJsonBody(input.request)) ?? {})
      return yield* updateSharedSpaceMember({
        ownerPersonId: caller.personId,
        spaceRef,
        memberPersonId,
        body,
      }).pipe(
        Effect.map((member) => ok(input.request, input.options, member)),
        Effect.catchTag("SharedSpaceInviteError", (error) =>
          Effect.succeed(inviteErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.sharedSpaces.list": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaces = yield* listJoinedSharedSpaces(caller.personId)
      return ok(input.request, input.options, { spaces })
    }),

  "users.me.sharedSpaces.join": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const body = yield* decodeRequest(
        JoinedSharedSpaceJoinInputSchema,
        strict,
      )((yield* readJsonBody(input.request)) ?? {})
      return yield* joinSharedSpace({
        personId: caller.personId,
        body,
      }).pipe(
        Effect.tap((space) =>
          Effect.all([
            ensureRemoteRoomConnection({
              personId: caller.personId,
              spaceId: space.spaceId,
            }),
            notifyLocalSpacesChanged(caller.personId, space.spaceId),
          ]).pipe(Effect.asVoid),
        ),
        Effect.map((space) => ok(input.request, input.options, { space }, 201)),
        Effect.catchTag("GuestRoomProxyError", (error) =>
          Effect.succeed(proxyErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.sharedSpaces.leave": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceId")
      return yield* leaveJoinedSharedSpace({
        personId: caller.personId,
        spaceRef,
      }).pipe(
        Effect.tap((result) =>
          Effect.all([
            stopRemoteRoomConnection({
              personId: caller.personId,
              spaceId: result.spaceId,
            }),
            notifyLocalSpacesChanged(caller.personId, result.spaceId),
          ]).pipe(Effect.asVoid),
        ),
        Effect.map((result) => ok(input.request, input.options, result)),
        Effect.catchTag("GuestRoomProxyError", (error) =>
          Effect.succeed(proxyErrorResponse(input, error)),
        ),
      )
    }),

  "users.me.sharedSpaces.accounts.list": (input) =>
    Effect.gen(function* () {
      const caller = yield* requireSharingAccess(input)
      if (!caller.ok) return caller.response
      const spaceRef = routeParameter(input, "spaceId")
      const joined = yield* findJoinedRemoteSpaceRow(caller.personId, spaceRef)
      if (joined === null) {
        return notFound(
          input.request,
          input.options,
          "You have not joined that shared Space.",
        )
      }
      yield* ensureRemoteRoomConnection({
        personId: caller.personId,
        spaceId: joined.spaceId,
      })
      const rows = yield* modelAccountRows(caller.personId)
      const response: SharedSpaceAccountsResponse = {
        spaceId: joined.spaceId,
        role: joined.role === "viewer" ? "viewer" : "contributor",
        bridgeConnected: isRemoteRoomBridgeConnected(
          caller.personId,
          joined.spaceId,
        ),
        accounts: rows.map(
          (row): SharedSpaceAccountEntry => ({
            accountId: row.accountId,
            providerId: row.providerId ?? row.pluginId,
            label: row.label,
            kind: row.credentialType ?? row.kindId,
            isDefault: row.isDefault !== 0,
          }),
        ),
      }
      return ok(input.request, input.options, response)
    }),
} satisfies GatewayOperationHandlers

export const sharedSpaceNonApiRoutes = {
  "sharedSpaces.invites.redeem": (input) =>
    Effect.gen(function* () {
      const body = yield* decodeRequest(
        SharedSpaceInviteRedeemInputSchema,
        strict,
      )((yield* readJsonBody(input.request)) ?? {})
      return yield* redeemSharedSpaceInvite({ body }).pipe(
        Effect.map((redeemed) =>
          ok(input.request, input.options, redeemed, 201),
        ),
        Effect.catchTag("SharedSpaceInviteError", (error) =>
          Effect.succeed(inviteErrorResponse(input, error)),
        ),
      )
    }),

  "sharedSpaces.rooms.sessionExchange": (input) =>
    Effect.gen(function* () {
      const body = yield* decodeRequest(
        SharedSpaceSessionExchangeInputSchema,
        strict,
      )((yield* readJsonBody(input.request)) ?? {})
      return yield* exchangeSharedSpaceSession({ body }).pipe(
        Effect.map((exchanged) => ok(input.request, input.options, exchanged)),
        Effect.catchTag("SharedSpaceSessionError", (error) =>
          Effect.succeed(sessionErrorResponse(input, error)),
        ),
      )
    }),

  "sharedSpaces.rooms.summary": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const database = yield* SqliteGatewayDatabase
        const space = yield* database.db
          .select({
            id: outerUserSpaces.id,
            slug: outerUserSpaces.slug,
            createdAt: outerUserSpaces.createdAt,
            updatedAt: outerUserSpaces.updatedAt,
          })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, room.spaceId))
          .get()
        if (space === undefined) return notFound(input.request, input.options)
        const meta = yield* spaceDisplayMetaOf(space.id, space.slug)
        const ownerName = yield* ownerDisplayNameOf(room.ownerPersonId)
        const addresses = yield* ownerFleetAddresses({
          ownerPersonId: room.ownerPersonId,
          requestOrigin: requestShellOrigin(input.request),
        })
        const defaultRoot = yield* defaultRootFor({
          spaceId: space.id,
          viewer: room.memberPersonId,
        }).pipe(Effect.orElseSucceed(() => Option.none()))
        const summary: SharedSpaceRoomSummary = {
          spaceId: space.id,
          spaceSlug: space.slug,
          spaceName: meta.name,
          description: meta.description,
          spaceAvatar: meta.spaceAvatar ?? null,
          spaceColor: meta.spaceColor ?? null,
          ownerPersonId: room.ownerPersonId,
          ownerName,
          role: room.role,
          addresses,
          runningTaskCount: 0,
          activeThreadId: Option.match(defaultRoot, {
            onNone: () => null,
            onSome: (root) => root.rootRef.taskId,
          }),
          lastMessageAt: null,
          createdAt: space.createdAt,
          updatedAt: space.updatedAt,
        }
        return ok(input.request, input.options, summary)
      }),
    ),

  "sharedSpaces.rooms.resources": (input) =>
    withRoomSession(input, {}, ({ auth }) =>
      roomResourceResponse(input, roomResources(auth)),
    ),

  "sharedSpaces.rooms.resources.read": (input) =>
    withRoomSession(input, {}, ({ auth }) =>
      Effect.gen(function* () {
        const body = yield* decodeRequest(
          RoomFolderReadSchema,
          strict,
        )(yield* readJsonBody(input.request))
        return yield* roomResourceResponse(
          input,
          roomFolderContent(auth, body.request),
        )
      }),
    ),

  "sharedSpaces.rooms.snapshots": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const body = yield* decodeRequest(
          SpaceThreadSnapshotRequestSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const scope = yield* roomScopeForRequest(room, body.scope)
        if (scope === null) {
          return forbidden(
            input.request,
            input.options,
            "That thread does not belong to this shared Space.",
          )
        }
        const projection = yield* SpaceThreadProjectionService
        return yield* projection
          .project({
            viewer: personRef(room.memberPersonId),
            scope,
            window: body.window,
          })
          .pipe(
            asReadOnlySqliteWork,
            Effect.map((snapshot) =>
              ok(input.request, input.options, snapshot),
            ),
            Effect.catchTag("SpaceThreadProjectionError", (error) =>
              Effect.succeed(
                jsonResponse(
                  input.request,
                  input.options,
                  { code: error.code, message: error.message },
                  error.code === "unauthorized_scope"
                    ? 403
                    : error.code === "scope_unavailable"
                      ? 404
                      : 500,
                ),
              ),
            ),
          )
      }),
    ),

  "sharedSpaces.rooms.startedRuns": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const body = yield* decodeRequest(
          SpaceThreadStartedRunsRequestSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const scope = yield* roomScopeForRequest(room, body.scope)
        if (scope === null) {
          return forbidden(
            input.request,
            input.options,
            "That thread does not belong to this shared Space.",
          )
        }
        const projection = yield* SpaceThreadProjectionService
        return yield* projection
          .startedRuns({
            viewer: personRef(room.memberPersonId),
            ...body,
            scope,
          })
          .pipe(
            asReadOnlySqliteWork,
            Effect.map((runs) => ok(input.request, input.options, runs)),
            Effect.catchTag("SpaceThreadProjectionError", (error) =>
              Effect.succeed(
                jsonResponse(
                  input.request,
                  input.options,
                  { code: error.code, message: error.message },
                  error.code === "unauthorized_scope"
                    ? 403
                    : error.code === "scope_unavailable"
                      ? 404
                      : 500,
                ),
              ),
            ),
          )
      }),
    ),

  "sharedSpaces.rooms.askAnswers": (input) =>
    withRoomSession(input, { write: true }, (room) =>
      Effect.gen(function* () {
        const body = yield* decodeRequest(
          SpaceThreadAskAnswerRequestSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const scope = yield* roomScopeForRequest(room, body.scope)
        if (scope === null) {
          return forbidden(
            input.request,
            input.options,
            "That question does not belong to this shared Space.",
          )
        }
        return yield* answerSpaceThreadAsk({
          viewer: personRef(room.memberPersonId),
          personId: room.memberPersonId,
          ...body,
          scope,
        }).pipe(
          Effect.map((answer) => ok(input.request, input.options, { answer })),
          Effect.catchTag("SpaceThreadAskAnswerError", (error) =>
            Effect.succeed(
              error.code === "reply_refused"
                ? refusal(input.request, input.options, {
                    status: 409,
                    code: error.code,
                    message: error.message,
                  })
                : jsonResponse(
                    input.request,
                    input.options,
                    { code: error.code, message: error.message },
                    error.code === "viewer_refused" ||
                      error.code === "ask_not_in_scope"
                      ? 403
                      : 500,
                  ),
            ),
          ),
        )
      }),
    ),

  "sharedSpaces.rooms.turns": (input) =>
    withRoomSession(input, { write: true }, (room) =>
      Effect.gen(function* () {
        const turn = yield* decodeRequest(
          TurnSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const author = personRef(room.memberPersonId)
        if (turn.to.kind === "space") {
          if (turn.to.spaceId !== room.spaceId) {
            return forbidden(
              input.request,
              input.options,
              "A room turn may only target this shared Space.",
            )
          }
        } else if (turn.to.kind === "task") {
          const queries = yield* TaskQueryService
          const visible = yield* viewerVisibleTask({
            queries,
            taskId: turn.to.taskId,
            ownerPrincipal: author,
            reader: { kind: "person", personId: room.memberPersonId },
            window: NO_TASK_CONTENT,
          })
          if (
            Option.isNone(visible) ||
            visible.value.identity.spaceId !== room.spaceId
          ) {
            return forbidden(
              input.request,
              input.options,
              "That Task does not belong to this shared Space.",
            )
          }
        } else {
          return forbidden(
            input.request,
            input.options,
            "A room turn must target this shared Space or one of its Tasks.",
          )
        }
        const outcome = yield* (yield* TurnIntake)
          .submit({
            key: turn.idempotencyKey,
            author,
            to: turn.to,
            origin: { kind: "user", source: "gateway.rooms.turns" },
            sentBy: "person",
            submission: turn.submission,
            requestedAt: turn.requestedAt,
            start: { kind: "agent" },
            ...turnChoices(turn),
          })
          .pipe(Effect.result)
        if (outcome._tag === "Failure") {
          return turnRefusalResponse(input, outcome.failure)
        }
        return ok(
          input.request,
          input.options,
          {
            outcome: {
              kind: outcome.success.kind,
              spaceId: outcome.success.spaceId,
              rootId: outcome.success.rootId,
              taskId: outcome.success.taskId,
            },
          },
          outcome.success.kind === "task_created" ? 201 : 200,
        )
      }),
    ),

  "sharedSpaces.rooms.tasks.create": (input) =>
    withRoomSession(input, { write: true }, (room) =>
      Effect.gen(function* () {
        const raw = yield* decodeRequest(
          TaskCreateSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const call = { ...raw, space: room.spaceId }
        const created = yield* createTaskForPerson({
          personId: room.memberPersonId,
          person: personRef(room.memberPersonId),
          call,
          sentByPerson: true,
          requestedAt: new Date().toISOString(),
        }).pipe(Effect.result)
        if (Result.isFailure(created)) {
          const refused = created.failure
          const answered = executionSelectionRefusal(refused)
          if (answered !== undefined)
            return refusal(input.request, input.options, answered)
          const message = `${refused.code}: ${refused.message}`
          return refused.code === "forbidden"
            ? forbidden(input.request, input.options, message)
            : refused.code === "not_found"
              ? notFound(input.request, input.options, message)
              : refused.code === COMPUTER_REMOVED
                ? refusal(input.request, input.options, {
                    status: 409,
                    code: refused.code,
                    message,
                  })
                : badRequest(input.request, input.options, message)
        }
        return ok(
          input.request,
          input.options,
          { created: created.success },
          201,
        )
      }),
    ),

  "sharedSpaces.rooms.tasks.views": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const call = yield* decodeRequest(
          GatewayTaskViewsInputSchema,
          strict,
        )((yield* readJsonBody(input.request)) ?? {})
        const queries = yield* TaskQueryService
        const ownerPrincipal = personRef(room.memberPersonId)
        const reader = taskReaderOf(room.auth)
        const taskIds = [...new Set(call.taskIds)]
        const read = yield* Effect.forEach(taskIds, (taskId) =>
          viewerVisibleTask({
            queries,
            taskId,
            ownerPrincipal,
            reader: { kind: "person", personId: room.memberPersonId },
            window: PERSON_TASK_WINDOW,
          }).pipe(
            Effect.flatMap((visible) =>
              Option.isNone(visible) ||
              visible.value.identity.spaceId !== room.spaceId
                ? Effect.succeed({ taskId, answer: Option.none() })
                : call.view === "space"
                  ? outgoingPersonTaskSpaceView(visible.value, reader).pipe(
                      Effect.map((task) => ({
                        taskId,
                        answer: Option.some({ taskId, task }),
                      })),
                    )
                  : roomTaskResponse({
                      personId: room.memberPersonId,
                      task: visible.value,
                      auth: room.auth,
                    }).pipe(
                      Effect.map((answer) => ({
                        taskId,
                        answer: Option.some<object>(answer),
                      })),
                    ),
            ),
          ),
        )
        return ok(input.request, input.options, {
          tasks: read.flatMap(({ answer }) => Option.toArray(answer)),
          missing: read.flatMap(({ taskId, answer }) =>
            Option.isNone(answer) ? [taskId] : [],
          ),
        })
      }),
    ),

  "sharedSpaces.rooms.tasks.get": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const taskId = routeParameter(input, "taskId")
        const queries = yield* TaskQueryService
        const visible = yield* viewerVisibleTask({
          queries,
          taskId,
          ownerPrincipal: personRef(room.memberPersonId),
          reader: { kind: "person", personId: room.memberPersonId },
          window: PERSON_TASK_WINDOW,
        })
        if (
          Option.isNone(visible) ||
          visible.value.identity.spaceId !== room.spaceId
        ) {
          return notFound(input.request, input.options)
        }
        return ok(
          input.request,
          input.options,
          yield* roomTaskResponse({
            personId: room.memberPersonId,
            task: visible.value,
            auth: room.auth,
          }),
        )
      }),
    ),

  "sharedSpaces.rooms.tasks.transcript": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const taskId = routeParameter(input, "taskId")
        const queries = yield* TaskQueryService
        const reader = {
          kind: "person" as const,
          personId: room.memberPersonId,
        }
        const visible = yield* viewerVisibleTask({
          queries,
          taskId,
          ownerPrincipal: personRef(room.memberPersonId),
          reader,
          window: NO_TASK_CONTENT,
        })
        if (
          Option.isNone(visible) ||
          visible.value.identity.spaceId !== room.spaceId
        ) {
          return notFound(input.request, input.options)
        }
        return yield* answerTaskTranscript({
          context: input,
          taskId,
          reader,
          paged: true,
        })
      }),
    ),

  "sharedSpaces.rooms.tasks.outputs": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const taskId = routeParameter(input, "taskId")
        const queries = yield* TaskQueryService
        const reader = {
          kind: "person" as const,
          personId: room.memberPersonId,
        }
        const visible = yield* viewerVisibleTask({
          queries,
          taskId,
          ownerPrincipal: personRef(room.memberPersonId),
          reader,
          window: NO_TASK_CONTENT,
        })
        if (
          Option.isNone(visible) ||
          visible.value.identity.spaceId !== room.spaceId
        ) {
          return notFound(input.request, input.options)
        }
        const limit = pageLimit(
          input.url.searchParams.get("limit"),
          TASK_OUTPUTS_PAGE_MOST,
        )
        if (limit === null) {
          return badRequest(
            input.request,
            input.options,
            `limit is a whole number from 1 to ${TASK_OUTPUTS_PAGE_MOST}.`,
          )
        }
        const beforeText = input.url.searchParams.get("before")
        const before =
          beforeText === null
            ? undefined
            : yield* Effect.fromResult(Base64Url.decodeString(beforeText)).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(OutputsCursorJson)),
                Effect.map((cursor) => cursor.before),
                Effect.orElseSucceed(() => null),
              )
        const record = yield* queries.getTaskRecord(taskId)
        if (Option.isNone(record)) return notFound(input.request, input.options)
        const page =
          before === null
            ? undefined
            : taskOutputPage({
                task: record.value,
                before,
                limit: limit ?? PERSON_TASK_OUTPUTS_SHOWN,
              })
        if (page === undefined) {
          return badRequest(
            input.request,
            input.options,
            "cursor_invalid: before is not a cursor this Task's outputs returned.",
          )
        }
        const outputs = yield* readTaskOutputsOf({
          database: yield* SqliteGatewayDatabase,
          task: record.value,
          only: page.outputIds,
        })
        const earlier =
          page.earlier === undefined
            ? undefined
            : Base64Url.encode(
                yield* Schema.encodeEffect(OutputsCursorJson)({
                  before: page.earlier,
                }),
              )
        return ok(input.request, input.options, {
          taskId,
          outputs: outputs.map((listed) => listed.output),
          outputCount: page.outputCount,
          ...(earlier === undefined ? {} : { earlier }),
        })
      }),
    ),

  "sharedSpaces.rooms.tasks.attempts": (input) =>
    withRoomSession(input, {}, (room) =>
      Effect.gen(function* () {
        const taskId = routeParameter(input, "taskId")
        const queries = yield* TaskQueryService
        const visible = yield* viewerVisibleTask({
          queries,
          taskId,
          ownerPrincipal: personRef(room.memberPersonId),
          reader: { kind: "person", personId: room.memberPersonId },
          window: NO_TASK_CONTENT,
        })
        if (
          Option.isNone(visible) ||
          visible.value.identity.spaceId !== room.spaceId
        ) {
          return notFound(input.request, input.options)
        }
        const limit = pageLimit(
          input.url.searchParams.get("limit"),
          TASK_ATTEMPTS_PAGE_MOST,
        )
        if (limit === null) {
          return badRequest(
            input.request,
            input.options,
            `limit is a whole number from 1 to ${TASK_ATTEMPTS_PAGE_MOST}.`,
          )
        }
        const attempts = yield* outgoingTaskAttempts(
          visible.value,
          taskReaderOf(room.auth),
        )
        const beforeText = input.url.searchParams.get("before")
        const before =
          beforeText === null
            ? attempts.length
            : yield* Effect.fromResult(Base64Url.decodeString(beforeText)).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(AttemptsCursorJson)),
                Effect.map((cursor) =>
                  attempts.findIndex(
                    (attempt) => attempt.attemptId === cursor.attemptsBefore,
                  ),
                ),
                Effect.orElseSucceed(() => -1),
              )
        if (before === -1) {
          return badRequest(
            input.request,
            input.options,
            "cursor_invalid: before is not a cursor this Task's Attempts returned.",
          )
        }
        const from = Math.max(0, before - (limit ?? PERSON_TASK_ATTEMPTS_SHOWN))
        const page = attempts.slice(from, before)
        const oldest = page[0]
        const earlier =
          from === 0 || oldest === undefined
            ? undefined
            : Base64Url.encode(
                yield* Schema.encodeEffect(AttemptsCursorJson)({
                  attemptsBefore: oldest.attemptId,
                }),
              )
        return ok(
          input.request,
          input.options,
          yield* Schema.decodeUnknownEffect(TaskAttemptsPageSchema)({
            taskId,
            attempts: page.map(personTaskAttempt),
            attemptCount: visible.value.attemptCount ?? attempts.length,
            ...(earlier === undefined ? {} : { earlier }),
          }),
        )
      }),
    ),

  "sharedSpaces.rooms.tasks.verb": (input) =>
    withRoomSession(input, { write: true }, (room) =>
      Effect.gen(function* () {
        const taskId = routeParameter(input, "taskId")
        const action = routeParameter(input, "action")
        if (
          action !== "turn" &&
          action !== "stop" &&
          action !== "cancel" &&
          action !== "settle"
        ) {
          return badRequest(
            input.request,
            input.options,
            "Unsupported task action.",
          )
        }
        const queries = yield* TaskQueryService
        const ownerPrincipal = personRef(room.memberPersonId)
        const visible = yield* viewerVisibleTask({
          queries,
          taskId,
          ownerPrincipal,
          reader: { kind: "person", personId: room.memberPersonId },
          window: NO_TASK_CONTENT,
        })
        if (
          Option.isNone(visible) ||
          visible.value.identity.spaceId !== room.spaceId
        ) {
          return notFound(input.request, input.options)
        }

        const body = (yield* readJsonBody(input.request)) ?? {}
        const commandId = yield* Crypto.Crypto.use(
          (crypto) => crypto.randomUUIDv4,
        ).pipe(Effect.provide(NodeCrypto.layer))
        const fields = {
          schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
          taskId,
        } as const

        let verb: TaskVerbCommand
        let reopen = false
        let clientMessageId: string | undefined
        if (action === "turn") {
          const turn = yield* decodeRequest(TaskTurnRequestSchema, strict)(body)
          reopen = turn.reopen === true
          clientMessageId = turn.clientMessageId
          verb = {
            ...fields,
            kind: "task.turn",
            commandId: turn.key ?? commandId,
            text: turn.text,
            ...(turn.whenBusy === undefined ? {} : { whenBusy: turn.whenBusy }),
          }
        } else {
          const control = yield* decodeRequest(
            TaskControlRequestSchema,
            strict,
          )(body)
          verb = {
            ...fields,
            kind:
              action === "stop"
                ? "task.stop"
                : action === "settle"
                  ? "task.settle"
                  : "task.cancel",
            commandId: control.key ?? commandId,
            reason:
              control.reason ??
              (action === "stop"
                ? "Stopped by its person."
                : action === "settle"
                  ? "Settled by its person."
                  : "Canceled by its person."),
          }
        }

        if (verb.kind === "task.turn" && reopen) {
          const reopened = yield* reopenThread({
            person: ownerPrincipal,
            sentBy: "person",
            taskId,
            key: verb.commandId,
            text: verb.text,
            ...(clientMessageId === undefined ? {} : { clientMessageId }),
          }).pipe(Effect.result)
          if (Result.isFailure(reopened)) {
            return reopened.failure instanceof ThreadOpen
              ? badRequest(
                  input.request,
                  input.options,
                  reopened.failure.message,
                )
              : turnRefusalResponse(input, reopened.failure)
          }
          const continuation = yield* queries.getTask(reopened.success.taskId)
          if (Option.isNone(continuation))
            return notFound(input.request, input.options)
          return ok(
            input.request,
            input.options,
            yield* roomTaskResponse({
              personId: room.memberPersonId,
              task: continuation.value,
              auth: room.auth,
            }),
          )
        }

        const outcome = yield* requestPersonTaskVerb({
          person: ownerPrincipal,
          sentBy: "person",
          command: verb,
        }).pipe(Effect.result)
        if (Result.isFailure(outcome)) {
          const refused = outcome.failure
          const message = `${refused.code}: ${refused.message}`
          return refused.code === "forbidden"
            ? forbidden(input.request, input.options, message)
            : refused.code === "not_found"
              ? notFound(input.request, input.options, message)
              : refused.code === TaskBusyRefusalCode ||
                  refused.code === "peer_protocol_mismatch" ||
                  refused.code === COMPUTER_REMOVED ||
                  refused.code === "task_settled"
                ? refusal(input.request, input.options, {
                    status: 409,
                    code: refused.code,
                    message,
                  })
                : refused.code === "seat_unavailable"
                  ? refusal(input.request, input.options, {
                      status: 503,
                      code: refused.code,
                      message,
                    })
                  : badRequest(input.request, input.options, message)
        }
        return ok(
          input.request,
          input.options,
          yield* roomTaskResponse({
            personId: room.memberPersonId,
            task: outcome.success.task,
            auth: room.auth,
          }),
          outcome.success.kind === "awaiting" ? 202 : 200,
        )
      }),
    ),

  "sharedSpaces.rooms.leave": (input) =>
    withRoomSession(input, {}, (room) =>
      leaveSharedSpaceRoom({
        spaceId: room.spaceId,
        ownerPersonId: room.ownerPersonId,
        memberPersonId: room.memberPersonId,
      }).pipe(Effect.map((result) => ok(input.request, input.options, result))),
    ),

  "sharedSpaces.rooms.socket": roomSocketHandler,
} satisfies GatewayNonApiHandlers
