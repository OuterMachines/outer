import {
  type ServedPortRef,
  ServedPortRefSchema,
  type ServedPortView,
} from "@outer/gate/contracts/served-port"
import {
  SERVED_PORT_PEER_PATH,
  SERVED_PORT_PEER_SCHEMA_VERSION,
  type ServedPortPeerRequest,
  ServedPortPeerRequestSchema,
} from "@outer/gate/contracts/served-port-peer"
import { decodePeerMessage } from "@outer/gate/contracts/peer-wire"
import { personRef } from "@outer/gate/contracts/context-identity"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  answerServedPort,
  closed,
  closedReason,
} from "#outer/network-options/served-port-answer"
import { Duration, Effect, Option, Schema } from "effect"
import {
  askComputer,
  pairedComputerOf,
} from "#outer/fleet/computer-peer-request"
import { PeerDial } from "#outer/fleet/peer-dial"
import { askedPeerProtocol } from "#outer/fleet/peer-protocol"
import { encodePeerReply } from "#outer/gateway/http/peer-reply"
import { peerAuthenticated } from "#outer/gateway/http/routes/computer-setup"
import { computerHoldingElsewhere } from "#outer/task/core/asked-questions"
import { requestEntrance } from "@outer/gate/http"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { NetworkOptions } from "#outer/network-options/service"
import { servedPortKey } from "#outer/network-options/served-ports"
import { isLoopbackRequest, requestUrl } from "#outer/gateway/http/fields"
import { TaskQueryService } from "#outer/task/queries/service"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  badRequest,
  jsonResponse,
  forbidden,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import { appOperationAllowed } from "#outer/gateway/http/routes/public-apps/access"
import type {
  GatewayNonApiHandlers,
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"

const unreachable = (
  web: boolean,
  listens: string,
  reason: string,
): ServedPortView => ({
  state: "open",
  web,
  listens,
  url: null,
  address: null,
  reason,
})

const SERVED_PORT_PEER_WAIT = "8 seconds"

const decodePeerRequest = decodePeerMessage("served-port.request")

const hostOf = (origin: string | null) =>
  origin !== null && URL.canParse(origin) ? new URL(origin).hostname : null

function askServingComputer(input: {
  readonly personId: string
  readonly computerId: string
  readonly computerName: string
  readonly ref: ServedPortRef
}) {
  return Effect.gen(function* () {
    const elsewhere = (reason: string): ServedPortView => ({
      state: "open",
      web: false,
      listens: "",
      url: null,
      address: null,
      reason,
    })
    const pair = yield* pairedComputerOf(input)
    if (Option.isNone(pair))
      return elsewhere(
        `${input.computerName} is not one of your paired computers.`,
      )
    const dial = yield* PeerDial
    const via = () => hostOf(dial.lastWorked(pair.value.pairId))
    const request = (host: string | null) =>
      ({
        schemaVersion: SERVED_PORT_PEER_SCHEMA_VERSION,
        person: personRef(input.personId),
        ref: input.ref,
        via: host,
      }) satisfies ServedPortPeerRequest
    const lastHost = via()
    const throughLead = yield* askComputerService({
      ...input,
      service: "served-port",
      name: "served-port.request",
      value: request(lastHost),
      within: Duration.seconds(8),
      what: "Reading a Task's port",
      cannot: "report a Task's port",
      changes: false,
    }).pipe(Effect.result)
    const needsAddress = (view: ServedPortView) =>
      view.state === "open" &&
      view.web &&
      view.url === null &&
      view.address === null
    if (throughLead._tag === "Success" && !needsAddress(throughLead.success))
      return throughLead.success
    const fallback =
      throughLead._tag === "Success"
        ? throughLead.success
        : elsewhere(throughLead.failure.message)
    if (!dial.known(pair.value)) return fallback
    const direct = (host: string | null) =>
      Effect.gen(function* () {
        const body = yield* Schema.encodeEffect(ServedPortPeerRequestSchema)(
          request(host),
        )
        return yield* askComputer({
          person: personRef(input.personId),
          computerId: input.computerId,
          computerName: input.computerName,
          path: SERVED_PORT_PEER_PATH,
          body: JSON.stringify(body),
          request: "served-port.request",
          reply: "served-port.reply",
          timeout: SERVED_PORT_PEER_WAIT,
        })
      })
    const first = yield* direct(lastHost).pipe(Effect.option)
    if (Option.isNone(first)) return fallback
    const reached = via()
    if (needsAddress(first.value) && reached !== null && reached !== lastHost)
      return yield* direct(reached).pipe(
        Effect.orElseSucceed(() => first.value),
      )
    return first.value
  })
}

function servedPortForPeer(context: GatewayRouteContext) {
  const { request, options } = context
  return Effect.gen(function* () {
    const checked = yield* peerAuthenticated(
      context,
      "A question about a Task's port",
    )
    if ("refused" in checked) return checked.refused
    const asked = yield* readJsonBody(request).pipe(
      Effect.flatMap((body) =>
        decodePeerRequest(body, askedPeerProtocol(request.headers)),
      ),
      Effect.option,
    )
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "Name the person and the Task's port.",
      )
    const answer = yield* answerServedPort(checked.auth.personId, asked.value)
    return jsonResponse(
      request,
      options,
      yield* encodePeerReply("served-port.reply", answer, request.headers),
    )
  })
}

function resolveServedPort(context: GatewayRouteContext) {
  const { request, options, auth } = context
  return Effect.gen(function* () {
    if (
      auth === null ||
      (auth.authPrincipal !== "user_access_token" &&
        auth.authPrincipal !== "app_token")
    )
      return unauthorized(
        request,
        options,
        "A Task's port is resolved only for its signed-in person.",
      )
    const app = auth.authPrincipal === "app_token"
    if (app && !appOperationAllowed("apps.servedPorts.resolve", auth.appScopes))
      return forbidden(
        request,
        options,
        "This app is not approved to read Tasks, so it cannot resolve a Task's port.",
      )
    const ref = yield* readJsonBody(request).pipe(
      Effect.flatMap((value) =>
        decodeRequest(ServedPortRefSchema, { onExcessProperty: "error" })(
          value ?? {},
        ),
      ),
    )
    const task = yield* (yield* TaskQueryService)
      .getTask(ref.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (
      Option.isNone(task) ||
      task.value.identity.personId !== auth.personId ||
      (app &&
        (auth.fleetSession !== undefined || auth.appSpaceIds != null) &&
        !(auth.appSpaceIds ?? []).includes(task.value.identity.spaceId))
    )
      return ok(
        request,
        options,
        closed(false, "No port of this Task is open for you."),
      )
    if (task.value.settlement?.lifecycle === "terminal")
      return ok(request, options, closed(false, closedReason(ref)))
    const places = yield* Effect.serviceOption(TaskPlaces)
    const state = Option.isNone(places)
      ? null
      : yield* places.value.servedPort(ref)
    if (state === null) {
      const holder = yield* computerHoldingElsewhere({
        taskId: ref.taskId,
        spaceId: task.value.spaceRef.spaceId,
      })
      return ok(
        request,
        options,
        holder === undefined
          ? closed(false, closedReason(ref))
          : holder === "unknown"
            ? closed(
                false,
                "Which computer holds this Task could not be read, so its port cannot be reached now.",
              )
            : yield* askServingComputer({
                personId: auth.personId,
                computerId: holder.computerId,
                computerName: holder.name,
                ref,
              }),
      )
    }
    const hostPort = state.hostPort ?? 0
    const listens = `localhost:${String(hostPort)}`
    const entrance = requestEntrance(request)
    if (entrance.kind === "main") {
      if (!isLoopbackRequest(request))
        return ok(
          request,
          options,
          unreachable(
            state.web,
            listens,
            "This port is served on this computer's own localhost and on its network options' addresses only.",
          ),
        )
      const local: ServedPortView = {
        state: "open",
        web: state.web,
        listens,
        url: state.web ? `http://${listens}/` : null,
        address: state.web ? null : { host: "localhost", port: hostPort },
        reason: null,
      }
      return ok(request, options, local)
    }
    const networkOptions = yield* Effect.serviceOption(NetworkOptions)
    if (Option.isNone(networkOptions))
      return ok(
        request,
        options,
        unreachable(
          state.web,
          listens,
          "This computer serves no network addresses for a Task's ports.",
        ),
      )
    const reach = yield* networkOptions.value.servedPorts.reach({
      key: servedPortKey({ ...ref, placeId: state.placeId ?? ref.placeId }),
      personId: auth.personId,
      optionId: entrance.optionId,
      requestHost: requestUrl(request).hostname,
    })
    const view: ServedPortView =
      reach.kind === "none"
        ? unreachable(state.web, listens, reach.reason)
        : {
            state: "open",
            web: state.web,
            listens,
            url: reach.kind === "url" ? reach.url : null,
            address:
              reach.kind === "address"
                ? { host: reach.host, port: reach.port }
                : null,
            reason: null,
          }
    return ok(request, options, view)
  })
}

export const servedPortPeerNonApiRoutes = {
  "computers.servedPorts": servedPortForPeer,
} satisfies GatewayNonApiHandlers

export const servedPortOperations = {
  "servedPorts.resolve": resolveServedPort,
  "apps.servedPorts.resolve": resolveServedPort,
} satisfies GatewayOperationHandlers
