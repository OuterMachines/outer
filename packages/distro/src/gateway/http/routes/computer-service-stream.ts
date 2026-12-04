import { decodePeerMessageOption } from "@outer/gate/contracts/peer-wire"
import type { Duplex } from "node:stream"
import { GatewaySocketUpgrade } from "@outer/gate/http"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { PrivateNetworkError } from "@outer/services/private-network"
import { Effect, Fiber, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import {
  gatewayListenerPorts,
  gatewayPortRefusal,
} from "#outer/egress/gateway-own-api-route"
import {
  answerPeerProtocol,
  askedPeerProtocol,
} from "#outer/fleet/peer-protocol"
import { peerWireForOlder } from "@outer/gate/contracts/peer-wire"
import {
  badRequest,
  jsonResponse,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import { socketUpgradeResponse } from "#outer/gateway/http/socket-auth"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  dialLoopbackService,
  listsPort,
  notListedRefusal,
} from "#outer/private-network/computer-services"
import { personComputers } from "#outer/private-network/computer-names"
import {
  computerServiceStreamEnd,
  decodeStreamEnd,
} from "#outer/private-network/computer-stream"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { cachedTaskSpaceId } from "#outer/task/persistence/task-space"
import { TaskPlaces } from "#outer/execution-host/task-places"
import {
  makeWindowedPortStream,
  relayWindowedToPlace,
} from "#outer/private-network/port-stream"
import { runSocketRaw } from "@outer/utils/socket"

const decodeRequest = decodePeerMessageOption("computer-service.request")

const refuse = (message: string) =>
  Effect.fail(new PrivateNetworkError({ code: "destination", message }))

const ownersComputer = (input: {
  readonly space: string
  readonly asking: string
  readonly here: string
}) =>
  Effect.gen(function* () {
    const space = yield* readRulesSpace(
      yield* SqliteGatewayDatabase,
      input.space,
    )
    if (space.owner.kind !== "context_identity") return false
    const membership = yield* Effect.serviceOption(FleetMembership)
    if (Option.isNone(membership)) return false
    const fleet = yield* membership.value.computers({
      personId: space.owner.contextIdentityId,
      owner: space.owner,
    })
    const members = new Set(
      [...fleet.members.values()].map((member) => member.identity.computerId),
    )
    return members.has(input.asking) && members.has(input.here)
  })

function admit(input: {
  readonly space: string
  readonly task?: string
  readonly port: number
  readonly asking: string
}) {
  return Effect.gen(function* () {
    const { here, computers: ours } = yield* personComputers
    const hostname = `${ours.find((computer) => computer.computerId === here.computerId)?.outerName ?? here.computerId}.outer`
    if ((yield* gatewayListenerPorts).includes(input.port))
      return yield* refuse(gatewayPortRefusal(input.port))
    const computers = yield* (yield* SpaceRulesStore).current(input.space).pipe(
      Effect.map((view) => view.file.privateNetwork?.computers ?? []),
      Effect.catch(() => refuse(`${here.name} does not hold this Space.`)),
    )
    if (!listsPort(computers, here.computerId, input.port))
      return yield* refuse(notListedRefusal(hostname, input.port))
    if (input.task === undefined) {
      if (
        !(yield* ownersComputer({
          space: input.space,
          asking: input.asking,
          here: here.computerId,
        }))
      )
        return yield* refuse(
          `Only the Space's owner reaches ${hostname}:${input.port} without a Task, from and on their own computers.`,
        )
      return yield* dialLoopbackService(hostname, input.port)
    }
    const taskSpace = yield* cachedTaskSpaceId(
      yield* SqliteGatewayDatabase,
      input.task,
    )
    if (taskSpace === undefined)
      return yield* refuse(
        `${here.name} does not hold the Task asking for ${hostname}:${input.port} yet.`,
      )
    if (taskSpace !== input.space)
      return yield* refuse(
        `The Task asking for ${hostname}:${input.port} is not a Task of the Space that lists it.`,
      )
    return yield* dialLoopbackService(hostname, input.port)
  })
}

type StreamQuery = {
  readonly space: string | null
  readonly port: number
  task?: string
  place?: string
}

const refusedFrame = (message: string, agreed: number) =>
  JSON.stringify(
    peerWireForOlder("computer-service.decision", agreed, {
      refused: { code: "destination", message },
    }),
  )

function servePlacePort(input: {
  readonly socket: Socket.Socket
  readonly write: (
    chunk: Uint8Array | string | Socket.CloseEvent,
  ) => Effect.Effect<void, Socket.SocketError>
  readonly asking: string
  readonly space: string
  readonly task: string | undefined
  readonly place: string
  readonly port: number
  readonly agreed: number
}) {
  return Effect.gen(function* () {
    const refuse = (message: string) =>
      input
        .write(refusedFrame(message, input.agreed))
        .pipe(
          Effect.andThen(input.write(new Socket.CloseEvent(1000))),
          Effect.ignore,
        )
    const places = yield* Effect.serviceOption(TaskPlaces)
    const listeners = yield* gatewayListenerPorts
    const task = input.task
    const hosted =
      task === undefined ||
      Option.isNone(places) ||
      listeners.includes(input.port)
        ? {
            kind: "refused" as const,
            message:
              task === undefined
                ? "A stream to a Task's port names the Task."
                : listeners.includes(input.port)
                  ? gatewayPortRefusal(input.port)
                  : "This computer holds no place sessions.",
          }
        : yield* places.value.hostedPort({
            taskId: task,
            placeId: input.place,
            port: input.port,
            asking: input.asking,
          })
    yield* Effect.logInfo("Computer service stream to a Task's port", {
      peerComputerId: input.asking,
      spaceId: input.space,
      taskId: input.task,
      placeId: input.place,
      port: input.port,
      outcome:
        hosted.kind === "refused"
          ? "refused"
          : hosted.dialed.kind === "open"
            ? "open"
            : hosted.dialed.refusal,
    })
    if (hosted.kind === "refused") {
      yield* refuse(hosted.message)
      return
    }
    if (hosted.dialed.kind === "refused") {
      yield* refuse(hosted.dialed.refusal)
      return
    }
    const place = hosted.dialed.connection
    const stream = makeWindowedPortStream(
      {
        send: (frame) => input.write(frame).pipe(Effect.ignore),
        close: input.write(new Socket.CloseEvent(1000)).pipe(Effect.ignore),
      },
      input.agreed,
    )
    yield* input
      .write(
        JSON.stringify(
          peerWireForOlder("computer-service.decision", input.agreed, {
            open: true,
          }),
        ),
      )
      .pipe(Effect.ignore)
    const relay = yield* Effect.forkScoped(
      relayWindowedToPlace({ stream, place }),
    )
    yield* runSocketRaw(input.socket, (message) => {
      stream.receive(message)
    }).pipe(
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => stream.ended())),
      Effect.raceFirst(hosted.closed),
      Effect.raceFirst(Fiber.join(relay)),
    )
    yield* place.close
    yield* input.write(new Socket.CloseEvent(1000)).pipe(Effect.ignore)
  })
}

function openComputerServiceStream(context: GatewayRouteContext) {
  const { request, options, auth } = context
  return Effect.gen(function* () {
    if (auth?.authPrincipal !== "computer_token" || !auth.computerId)
      return unauthorized(
        request,
        options,
        "A computer service stream is opened only by a paired computer.",
      )
    const protocol = yield* answerPeerProtocol({
      database: yield* SqliteGatewayDatabase,
      headers: request.headers,
      asking: auth.computerId,
      answering: (yield* LocalComputerIdentity)
        .current()
        .pipe(Effect.map((computer) => computer.computerId)),
    })
    if (protocol !== null) return jsonResponse(request, options, protocol, 426)
    const agreed = askedPeerProtocol(request.headers)
    const task = context.url.searchParams.get("task")
    const place = context.url.searchParams.get("place")
    const query: StreamQuery = {
      space: context.url.searchParams.get("space"),
      port: Number(context.url.searchParams.get("port")),
    }
    if (task !== null) query.task = task
    if (place !== null) query.place = place
    const asked = decodeRequest(query, agreed)
    if (Option.isNone(asked))
      return badRequest(
        request,
        options,
        "A computer service stream names a Space, a Task and a port.",
      )
    const upgraded = yield* Effect.orDie((yield* GatewaySocketUpgrade).upgrade)
    const { write } = yield* upgraded.socket.writer
    if (asked.value.place !== undefined)
      return yield* Effect.scoped(
        servePlacePort({
          socket: upgraded.socket,
          write,
          asking: auth.computerId,
          space: asked.value.space,
          task: asked.value.task,
          place: asked.value.place,
          port: asked.value.port,
          agreed,
        }),
      ).pipe(Effect.as(HttpServerResponse.empty(socketUpgradeResponse({}))))
    const admitted = yield* admit({
      ...asked.value,
      asking: auth.computerId,
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof PrivateNetworkError
          ? cause
          : new PrivateNetworkError({
              code: "destination",
              message:
                "This computer could not read what the Space lists for it.",
            }),
      ),
      Effect.result,
    )
    yield* Effect.logInfo("Computer service stream", {
      peerComputerId: auth.computerId,
      spaceId: asked.value.space,
      taskId: asked.value.task,
      port: asked.value.port,
      outcome: admitted._tag === "Success" ? "open" : "refused",
      ...(admitted._tag === "Failure"
        ? { reason: admitted.failure.message }
        : {}),
    })
    if (admitted._tag === "Failure") {
      yield* write(
        JSON.stringify(
          peerWireForOlder("computer-service.decision", agreed, {
            refused: {
              code:
                admitted.failure.code === "transport"
                  ? "transport"
                  : "destination",
              message: admitted.failure.message,
            },
          }),
        ),
      )
      yield* write(new Socket.CloseEvent(1000))
      return HttpServerResponse.empty(socketUpgradeResponse({}))
    }
    const service: Duplex = admitted.success
    yield* write(
      JSON.stringify(
        peerWireForOlder("computer-service.decision", agreed, { open: true }),
      ),
    )
    const send = (chunk: Uint8Array | string | Socket.CloseEvent) =>
      Effect.runFork(write(chunk).pipe(Effect.ignore))
    service.on("data", (bytes: Buffer) => send(new Uint8Array(bytes)))
    service.once("end", () => send(computerServiceStreamEnd(agreed)))
    service.once("close", () => send(new Socket.CloseEvent(1000)))
    service.on("error", () => service.destroy())
    yield* runSocketRaw(upgraded.socket, (message) => {
      if (typeof message === "string") {
        if (Option.isSome(decodeStreamEnd(message, agreed))) service.end()
        return
      }
      service.write(message)
    }).pipe(
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => service.destroy())),
    )
    return HttpServerResponse.empty(socketUpgradeResponse({}))
  })
}

export const computerServiceStreamNonApiRoutes = {
  "computers.computerService": openComputerServiceStream,
} satisfies GatewayNonApiHandlers
