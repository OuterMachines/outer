import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import { Context, Effect, Layer, Option } from "effect"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { LeadFeedMembers } from "#outer/lead/lead-feed-members"

type ChildRequest = PeerWireType<"agent-child.request">
type ChildReply = PeerWireType<"agent-child.reply">
type Reader = (
  personId: string,
  request: Extract<ChildRequest, { kind: "offer" }>,
) => Effect.Effect<ChildReply>

export type ChildConfirmation = string | null | { readonly refusal: string }

type Confirm = (
  taskId: string,
  seat: ExecutionSurfaceReservationReceipt["taskSeat"],
  selected?: string,
) => Effect.Effect<ChildConfirmation>

const unavailable: ChildReply = { protocol: 1, kind: "unavailable" }

export class AgentChildHost extends Context.Service<
  AgentChildHost,
  {
    readonly offer: Reader
    readonly confirm: Confirm
    readonly install: (reader: Reader, confirm: Confirm) => Effect.Effect<void>
  }
>()("@outer/distro/AgentChildHost") {}

export const agentChildHostLayer = Layer.effect(
  AgentChildHost,
  Effect.sync(() => {
    let read: Reader | undefined
    let confirm: Confirm | undefined
    return AgentChildHost.of({
      offer: (personId, request) =>
        read ? read(personId, request) : Effect.succeed(unavailable),
      confirm: (taskId, seat, selected) =>
        confirm ? confirm(taskId, seat, selected) : Effect.succeed(null),
      install: (reader, check) =>
        Effect.sync(() => {
          read = reader
          confirm = check
        }),
    })
  }),
)

export function answerAgentChild(
  personId: string,
  peer: string,
  request: ChildRequest,
) {
  return Effect.gen(function* () {
    const host = yield* Effect.serviceOption(AgentChildHost)
    const members = yield* Effect.serviceOption(LeadFeedMembers)
    const owner = yield* (yield* SpacePlaceAttachments).hostOwner
    if (
      Option.isNone(host) ||
      Option.isNone(members) ||
      !owner ||
      owner.contextIdentityId !== personId ||
      !(yield* members.value.now(owner)).live.has(peer)
    )
      return unavailable
    if (request.kind === "support")
      return { protocol: 1, kind: "supported" } satisfies ChildReply
    return yield* host.value.offer(personId, request)
  }).pipe(Effect.orElseSucceed(() => unavailable))
}
