import { personRef } from "@outer/gate/contracts/context-identity"
import { GATEWAY_HANDLE_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import type { TaskView } from "@outer/gate/contracts/task"
import { Context, Duration, Effect, Layer, Option } from "effect"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"

export type HandleRequest = PeerWireType<"gateway-handle.request">
export type HandleReply = PeerWireType<"gateway-handle.reply">
export type CheckAttachment = Extract<
  HandleReply,
  { kind: "checked" }
>["attachments"][number]
type Host = {
  readonly receive: (
    personId: string,
    peer: string,
    request: HandleRequest,
  ) => Effect.Effect<HandleReply>
  readonly accepts: (
    task: TaskView,
    attachments: ReadonlyArray<CheckAttachment>,
  ) => Effect.Effect<boolean>
}
export const unavailable = { kind: "unavailable" } as const

export class GatewayHandleHost extends Context.Service<
  GatewayHandleHost,
  Host & {
    readonly bind: (service: Host) => Effect.Effect<void>
  }
>()("@outer/distro/GatewayHandleHost") {}

export const gatewayHandleHostLayer = Layer.sync(GatewayHandleHost, () => {
  let current: Host | undefined
  return GatewayHandleHost.of({
    bind: (service) =>
      Effect.sync(() => {
        current = service
      }),
    receive: (personId, peer, request) =>
      current?.receive(personId, peer, request) ?? Effect.succeed(unavailable),
    accepts: (task, attachments) =>
      current?.accepts(task, attachments) ?? Effect.succeed(false),
  })
})

export function answerGatewayHandle(
  personId: string,
  peer: string,
  request: HandleRequest,
) {
  return Effect.gen(function* () {
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    const members = yield* Effect.serviceOption(LeadFeedMembers)
    const host = yield* Effect.serviceOption(GatewayHandleHost)
    if (
      !owner ||
      owner.contextIdentityId !== personId ||
      Option.isNone(members) ||
      Option.isNone(host) ||
      !(yield* members.value.now(owner)).live.has(peer)
    )
      return unavailable
    return yield* host.value.receive(personId, peer, request)
  }).pipe(Effect.orElseSucceed(() => unavailable))
}

export const offersHandles = (personId: string, computerId: string) =>
  Effect.flatMap(ComputerServiceCalls, (services) =>
    services.offers({
      personId,
      computerId,
      service: GATEWAY_HANDLE_SERVICE,
    }),
  )

export const sendHandleRequest = (
  personId: string,
  computerId: string,
  request: HandleRequest,
) =>
  Effect.gen(function* () {
    const members = yield* LeadFeedMembers
    if (!(yield* members.now(personRef(personId))).live.has(computerId))
      return unavailable
    const calls = yield* ComputerServiceCalls
    const ask = calls.ask({
      personId,
      computerId,
      computerName: computerId,
      service: GATEWAY_HANDLE_SERVICE,
      name: "gateway-handle.request",
      value: request,
      within: Duration.seconds(
        request.kind === "call" ? 65 : request.kind === "check" ? 3 : 10,
      ),
      what: "Using a Task's Gateway handle",
      cannot: "route Gateway handles",
      changes: !["check", "list", "select", "validate"].includes(request.kind),
    })
    return yield* ask
  }).pipe(Effect.mapError((cause) => new Error(cause.message)))

export const confirmGatewayRoute = (
  task: TaskView,
  hostComputerId: string,
  digest: string,
) =>
  Effect.gen(function* () {
    const host = yield* GatewayHandleHost
    const response = yield* sendHandleRequest(
      task.identity.personId,
      hostComputerId,
      {
        protocol: 1,
        kind: "check",
        taskId: task.taskId,
        spaceId: task.identity.spaceId,
        hostComputerId,
        digest,
      },
    )
    if (response.kind === "refused")
      return { kind: "refused" as const, refusal: response.message }
    if (
      response.kind !== "checked" ||
      response.digest !== digest ||
      !response.attachments.length
    )
      return null
    return (yield* host.accepts(task, response.attachments))
      ? ("ready" as const)
      : null
  }).pipe(Effect.orElseSucceed(() => null))
