import { peerReplyForOlder } from "#outer/gateway/http/peer-reply"
import type { PeerFieldsNotUnderstood } from "@outer/gate/contracts/peer-wire"
import {
  decodePersonTaskView,
  decodeTaskViewKept,
  personTaskView,
  type TaskReader,
  taskViewFor,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  GATEWAY_INTERNAL_ERROR_CODE,
  GATEWAY_REQUEST_UNDECODABLE_CODE,
  type GatewayInternalErrorBody,
  type GatewayRefusalBody,
  type GatewayRequestUndecodableBody,
} from "@outer/gate/contracts/gateway-error"
import { CONTRACT_REVISION_HEADER } from "@outer/gate/contracts/contract-revision"
import {
  PEER_CALL_UNKNOWN,
  PEER_FIELDS_UNKNOWN,
  PEER_FIELDS_UNKNOWN_STATUS,
  type PeerFieldsUnknown,
  PEER_CALL_UNKNOWN_STATUS,
  type PeerCallUnknown,
} from "@outer/gate/contracts/computer-pairing"
import { RUNTIME_SOCKET_SEQ_HEADER } from "@outer/gate/contracts/runtime-rpc"
import { Data, Effect, Option, Schema } from "effect"
import type { GatewayAuthContext } from "@outer/gate"
import { TaskSpaceViewSchema } from "@outer/gate/contracts/space-view"
import { withAttemptPhase } from "#outer/execution-core/attempt-phases"
import { ExecutionCoreComputer } from "#outer/execution-core/ports"
import { withAwayHolder, withParkedCommands } from "#outer/fleet/away-holder"
import { withTurnWaitingForSeat } from "#outer/fleet/held-task-seats"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { withoutLetGoAttempts } from "#outer/task/persistence/task-attempts"
import { withLiveWebhookStatus } from "#outer/webhooks/task-webhook-live"
import type { GatewayRecord, GatewayUnknownValue } from "@outer/gate"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import type { GatewayHttpServerOptions } from "#outer/gateway/http/types"
import { isAcceptedOrigin } from "#outer/gateway/http/accepted-sources"
import { decodeWellFormedJson } from "#outer/shared/well-formed-json"

const DEFAULT_ACCESS_CONTROL_ALLOW_HEADERS =
  "authorization,content-type,x-request-id,x-outer-computer-pairing-secret,x-outer-space-slug,x-outer-filename,x-outer-mime-type,x-outer-dictation-service-id,x-outer-transcription-service-id,x-outer-contract-revision,x-outer-socket"
let wildcardCorsWarningLogged = false
type CorsHeaders = {
  "access-control-allow-methods": string
  "access-control-allow-headers": string
  "access-control-expose-headers": string
  "access-control-allow-origin"?: string
  "access-control-allow-credentials"?: string
  "access-control-allow-private-network"?: string
  vary: string
}

export function headersFor(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
): CorsHeaders {
  const configuredOrigins = options.corsOrigins
    ? typeof options.corsOrigins === "string"
      ? [options.corsOrigins]
      : [...options.corsOrigins]
    : []
  const wildcardConfigured = configuredOrigins.includes("*")
  if (wildcardConfigured && !wildcardCorsWarningLogged) {
    wildcardCorsWarningLogged = true
    console.warn(
      "[gateway] OUTER_GATEWAY_CORS_ORIGINS='*' disables credentialed CORS responses.",
    )
  }
  const requestOrigin = request.headers.origin
  const explicitlyAllowedOrigin =
    requestOrigin && isAcceptedOrigin(options, requestOrigin)
  const wildcardAllowedOrigin =
    requestOrigin && wildcardConfigured && !explicitlyAllowedOrigin
  const allowOrigin =
    requestOrigin && (explicitlyAllowedOrigin || wildcardAllowedOrigin)
      ? requestOrigin
      : wildcardConfigured
        ? "*"
        : ""
  const allowCredentials =
    allowOrigin !== "" && allowOrigin !== "*" && !wildcardAllowedOrigin
  const requestedHeaders =
    request.headers["access-control-request-headers"]?.trim()
  const allowHeaders =
    allowOrigin && requestedHeaders
      ? requestedHeaders
      : DEFAULT_ACCESS_CONTROL_ALLOW_HEADERS
  const allowPrivateNetwork =
    allowOrigin &&
    request.headers["access-control-request-private-network"] === "true"

  const headers: CorsHeaders = {
    "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": allowHeaders,
    "access-control-expose-headers": `${CONTRACT_REVISION_HEADER},${RUNTIME_SOCKET_SEQ_HEADER}`,
    vary: "origin, access-control-request-method, access-control-request-headers, access-control-request-private-network",
  }
  if (allowOrigin) headers["access-control-allow-origin"] = allowOrigin
  if (allowCredentials) headers["access-control-allow-credentials"] = "true"
  if (allowPrivateNetwork)
    headers["access-control-allow-private-network"] = "true"
  return headers
}

export class OutgoingTaskViewError extends Data.TaggedError(
  "OutgoingTaskViewError",
)<{
  readonly taskId: string
  readonly cause: unknown
}> {}

const withReceiverReachability = (task: TaskView) =>
  Effect.gen(function* () {
    const receivers = (task.triggers ?? []).flatMap((trigger) =>
      trigger.source.kind === "source" && trigger.source.webhook !== undefined
        ? [trigger.source.webhook.computer]
        : [],
    )
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (receivers.length === 0 || Option.isNone(availability)) return task
    const reachable = yield* availability.value.reachable(receivers)
    const live = yield* withLiveWebhookStatus(task, reachable)
    return {
      ...live,
      triggers: live.triggers?.map((trigger) =>
        trigger.source.kind === "source" && trigger.source.webhook !== undefined
          ? {
              ...trigger,
              receiverReachable: reachable.has(trigger.source.webhook.computer),
            }
          : trigger,
      ),
    }
  })

export function taskReaderOf(
  auth: GatewayAuthContext | null | undefined,
): TaskReader {
  return auth?.apiGrant === undefined && auth?.apiInvocation === undefined
    ? "person"
    : "agent"
}

function sentTaskView<A>(
  task: TaskView,
  reader: TaskReader,
  decode: (view: TaskView) => A,
) {
  return Effect.all([
    Effect.serviceOption(ExecutionCoreComputer),
    withReceiverReachability(task).pipe(
      Effect.orElseSucceed(() => task),
      Effect.flatMap((view) =>
        withAwayHolder(view).pipe(Effect.orElseSucceed(() => view)),
      ),
      Effect.flatMap(withParkedCommands),
      Effect.flatMap(withTurnWaitingForSeat),
      Effect.flatMap((view) =>
        withoutLetGoAttempts(view).pipe(Effect.orElseSucceed(() => view)),
      ),
    ),
  ]).pipe(
    Effect.flatMap(([computer, view]) =>
      Effect.try({
        try: () => {
          const phased = Option.isNone(computer)
            ? view
            : withAttemptPhase(view, computer.value.phases)
          return decode(taskViewFor(phased, reader))
        },
        catch: (cause) =>
          new OutgoingTaskViewError({ taskId: task.taskId, cause }),
      }),
    ),
    Effect.tapError((error) =>
      Effect.logError(
        `The view of Task ${error.taskId} does not match the Task view contract and was not sent.`,
        error.cause,
      ),
    ),
  )
}

export function outgoingTaskView(
  task: TaskView,
  reader: TaskReader = "person",
) {
  return sentTaskView(task, reader, decodeTaskViewKept)
}

export function outgoingTaskAttempts(task: TaskView, reader: TaskReader) {
  return sentTaskView(task, reader, (view) => view.attempts)
}

export function outgoingPersonTaskView(task: TaskView, reader: TaskReader) {
  return sentTaskView(task, reader, (view) =>
    decodePersonTaskView(personTaskView(view)),
  )
}

const encodeTaskSpaceView = Schema.encodeUnknownSync(TaskSpaceViewSchema)

export function outgoingPersonTaskSpaceView(
  task: TaskView,
  reader: TaskReader,
) {
  return sentTaskView(task, reader, (view) =>
    encodeTaskSpaceView(personTaskView(view)),
  )
}

export function jsonResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  body: GatewayUnknownValue,
  status = 200,
  additionalHeaders: Readonly<Record<string, string>> = {},
) {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: {
      ...headersFor(request, options),
      ...additionalHeaders,
    },
  })
}

export function peerCallUnknownResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  call: string,
) {
  const unknown: PeerCallUnknown = {
    code: PEER_CALL_UNKNOWN,
    message: `This computer has no call ${call}: it runs an Outer that does not know that call.`,
    call,
  }
  return jsonResponse(
    request,
    options,
    peerReplyForOlder("peer-call.unknown", unknown, request.headers),
    PEER_CALL_UNKNOWN_STATUS,
  )
}

export function fieldsNotUnderstoodResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  refused: PeerFieldsNotUnderstood,
) {
  const call = refused.message.replace(/\.request$/u, "")
  const fields = refused.fields.join(", ")
  const unknown: PeerFieldsUnknown = {
    code: PEER_FIELDS_UNKNOWN,
    message: `This computer cannot take ${fields} in ${call} yet: it runs an Outer that does not know ${refused.fields.length === 1 ? "that field" : "those fields"}, so nothing was stored or done.`,
    call,
    fields: refused.fields,
  }
  return jsonResponse(
    request,
    options,
    peerReplyForOlder("peer-fields.unknown", unknown, request.headers),
    PEER_FIELDS_UNKNOWN_STATUS,
  )
}

export function jsonResponseWithoutCors(
  body: GatewayUnknownValue,
  status = 200,
) {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
  })
}

export function ok(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  data: GatewayUnknownValue,
  status = 200,
) {
  return jsonResponse(request, options, { ok: true, data }, status)
}

export function notFound(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  message = "What this request names does not exist or is not visible to you.",
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterNotFoundError",
      name: "OuterNotFoundError",
      data: {
        message,
      },
    },
    404,
  )
}

export function badRequest(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  message: string,
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterBadRequestError",
      name: "OuterBadRequestError",
      data: { message },
    },
    400,
  )
}

export function requestUndecodable(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  issues: ReadonlyArray<string>,
) {
  const body: GatewayRequestUndecodableBody = {
    _tag: "OuterBadRequestError",
    name: "OuterBadRequestError",
    code: GATEWAY_REQUEST_UNDECODABLE_CODE,
    data: {
      code: GATEWAY_REQUEST_UNDECODABLE_CODE,
      message:
        issues.length === 0
          ? "The request does not match this operation's contract."
          : `The request does not match this operation's contract at ${issues.join(", ")}.`,
      issues,
    },
  }
  return jsonResponse(request, options, body, 400)
}

export function internalError(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  requestId: string,
) {
  const body: GatewayInternalErrorBody = {
    _tag: "OuterInternalServerError",
    name: "OuterInternalServerError",
    code: GATEWAY_INTERNAL_ERROR_CODE,
    data: {
      code: GATEWAY_INTERNAL_ERROR_CODE,
      message: `The Gateway failed this request. Its log holds the cause under request id ${requestId}.`,
      requestId,
    },
  }
  return jsonResponse(request, options, body, 500)
}

const REFUSAL_TAGS = {
  400: "OuterBadRequestError",
  401: "OuterUnauthorizedError",
  403: "OuterForbiddenError",
  404: "OuterNotFoundError",
  405: "OuterMethodNotAllowedError",
  409: "OuterConflictError",
  503: "OuterServiceUnavailableError",
} as const

export type RefusalStatus = keyof typeof REFUSAL_TAGS

export type Refusal = {
  readonly status: RefusalStatus
  readonly code: string
  readonly message: string
}

export function refusal(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  refused: Refusal,
) {
  const body: GatewayRefusalBody = {
    _tag: REFUSAL_TAGS[refused.status],
    name: REFUSAL_TAGS[refused.status],
    code: refused.code,
    data: { code: refused.code, message: refused.message },
  }
  return jsonResponse(request, options, body, refused.status)
}

export function methodNotAllowed(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  allowed: ReadonlyArray<string>,
) {
  const body: GatewayRefusalBody = {
    _tag: REFUSAL_TAGS[405],
    name: REFUSAL_TAGS[405],
    code: "method_not_allowed",
    data: {
      code: "method_not_allowed",
      message: `${request.method} is not served here; this path answers ${allowed.join(", ")}.`,
    },
  }
  return jsonResponse(request, options, body, 405, {
    allow: allowed.join(", "),
  })
}

export function unauthorized(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  message: string,
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterUnauthorizedError",
      name: "OuterUnauthorizedError",
      data: { message },
    },
    401,
  )
}

export function unauthorizedWithoutCors(message: string) {
  return jsonResponseWithoutCors(
    {
      _tag: "OuterUnauthorizedError",
      name: "OuterUnauthorizedError",
      data: { message },
    },
    401,
  )
}

export function forbidden(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  message: string,
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterForbiddenError",
      name: "OuterForbiddenError",
      data: { message },
    },
    403,
  )
}

export function forbiddenWithoutCors(message: string) {
  return jsonResponseWithoutCors(
    {
      _tag: "OuterForbiddenError",
      name: "OuterForbiddenError",
      data: { message },
    },
    403,
  )
}

export function notReady(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  input: {
    readonly code?: string
    readonly message: string
    readonly details?: GatewayRecord
  },
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: REFUSAL_TAGS[503],
      name: REFUSAL_TAGS[503],
      ...(input.code ? { code: input.code } : {}),
      data: {
        message: input.message,
        ...(input.details ? { details: input.details } : {}),
      },
    },
    503,
  )
}

export function gone(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  input: {
    readonly message: string
    readonly details?: GatewayRecord
  },
) {
  return jsonResponse(
    request,
    options,
    {
      _tag: "OuterGoneError",
      name: "OuterGoneError",
      data: {
        message: input.message,
        ...(input.details ? { details: input.details } : {}),
      },
    },
    410,
  )
}

export function readJsonBody(
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<GatewayUnknownValue> {
  return request.text.pipe(
    Effect.flatMap((text) => {
      const decoded = decodeWellFormedJson(text)
      if (Option.isNone(decoded)) return Effect.succeed(undefined)
      const { value, repairedCharacters } = decoded.value
      if (repairedCharacters === 0) return Effect.succeed(value)
      return Effect.logWarning(
        "A request's body held lone UTF-16 surrogates, which are not valid Unicode, and each was replaced with U+FFFD.",
        {
          method: request.method,
          requestId: request.headers["x-request-id"] ?? null,
          operationId: request.headers["x-outer-api-operation"] ?? null,
          characters: repairedCharacters,
        },
      ).pipe(Effect.as(value))
    }),
    Effect.catch(() => Effect.succeed(undefined)),
  )
}
