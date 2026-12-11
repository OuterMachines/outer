import { createHmac } from "node:crypto"
import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import {
  type LeadChannelOffer,
  LEAD_CHANNEL_CLOSE,
  type LeadDirect,
} from "@outer/gate/contracts/lead-channel"
import {
  LeadComputerStatusValueSchema,
  leadComputerStatusKey,
} from "@outer/gate/contracts/lead-computer-status"
import type { LeadConnectionView } from "@outer/gate/contracts/lead-connection"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Option,
  Schema,
  Stream,
} from "effect"
import { ComputerAddresses } from "#outer/computers/computer-addresses"
import { verifyPeerComputerAddresses } from "#outer/computers/computer-address-exchange"
import {
  PeerDial,
  type PeerTarget,
  type PeerTransportFailed,
} from "#outer/fleet/peer-dial"
import { LeadClients } from "#outer/lead/lead-client"
import type { Wire } from "#outer/lead/lead-channel-end"
import { LeadMembers } from "#outer/lead/lead-members"

export type ChannelSnapshot = NonNullable<
  LeadConnectionView["channels"]
>[number]
export type DirectReceiver = (wire: Wire) => Effect.Effect<boolean>
type Route = { readonly target: PeerTarget; readonly label: string }
type Channel = {
  readonly owner: LeadOwner
  readonly peer: string
  readonly opener: string
  readonly offer: LeadChannelOffer
  readonly channel: string
  readonly ticket: string
  readonly plan: LeadDirect
  readonly reverse: Deferred.Deferred<void>
  readonly computer: string
}

const status = Schema.decodeUnknownOption(LeadComputerStatusValueSchema)
const tokenOf = (
  input: Channel,
  dialer: string,
  round: number,
  secret: string,
) =>
  createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "outer-direct-v1",
        leadOwnerId(input.owner),
        input.channel,
        input.opener,
        input.offer,
        input.plan.use,
        dialer,
        round,
      ]),
    )
    .digest("base64url")

export const directNetwork = (
  connect: (
    target: PeerTarget,
    token: string,
  ) => Effect.Effect<Wire, PeerTransportFailed>,
) =>
  Effect.gen(function* () {
    const listeners = new Map<string, DirectReceiver>()
    const clients = yield* LeadClients
    const members = yield* LeadMembers
    const verifier = yield* FleetEd25519Verifier
    const dial = yield* PeerDial
    const addresses = yield* ComputerAddresses
    let revision = 0
    const preferred = new Map<string, string>()
    const generations = new Map<string, number>()
    const changed = () => {
      revision++
      preferred.clear()
    }
    yield* Effect.forkScoped(
      Stream.runForEach(addresses.changes, () => Effect.sync(changed)),
    )
    const claim = (token: string) => {
      const listener = listeners.get(token)
      listeners.delete(token)
      return listener
    }
    const routes = (owner: LeadOwner, computer: string) =>
      Effect.gen(function* () {
        const answer = yield* clients
          .of(owner)
          .read({ keys: [leadComputerStatusKey(computer)] })
          .pipe(Effect.option)
        if (Option.isNone(answer) || answer.value.outcome !== "read") return []
        const read = status(answer.value.objects[0]?.value)
        if (Option.isNone(read) || !read.value.addresses) return []
        const document = read.value.addresses
        const key = yield* members.keyOf({ owner, computer })
        if (
          Option.isNone(key) ||
          !(yield* verifyPeerComputerAddresses(
            { peer: { computerId: computer }, peerKey: key.value },
            document,
          ).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
        )
          return []
        const id = leadOwnerId(owner) + "|" + computer
        if (generations.get(id) !== document.payload.generation) {
          if (generations.has(id)) changed()
          generations.set(id, document.payload.generation)
        }
        return dial
          .directTargets(document)
          .flatMap((target): Route[] => {
            if (
              target.trust === "none" ||
              !target.origin.startsWith("https://")
            )
              return []
            const entry = document.payload.addresses.find(
              (a) =>
                a.optionId === target.optionId &&
                new URL(a.url).origin === target.origin,
            )
            return [
              { target, label: target.via ?? entry?.routeKind ?? "network" },
            ]
          })
          .sort(
            (a, b) =>
              Number(b.label === "local") - Number(a.label === "local") ||
              Number(b.target.origin === preferred.get(id)) -
                Number(a.target.origin === preferred.get(id)),
          )
      })
    const attempt = (
      input: Channel,
      round: number,
      previous: Route | undefined,
      secret: string,
    ) =>
      Effect.gen(function* () {
        const backwards = round % 2 === 1
        const dialing = (input.plan.dialer === input.computer) !== backwards
        const token = tokenOf(
          input,
          dialing ? input.computer : input.peer,
          round,
          secret,
        )
        const candidates =
          round >= 2
            ? previous
              ? [previous]
              : []
            : yield* routes(input.owner, dialing ? input.peer : input.computer)
        const budget =
          round >= 2
            ? 500
            : input.plan.only
              ? 450
              : candidates.some((r) => r.label !== "local")
                ? 1600
                : 500
        if (!dialing) {
          const waiting = yield* Deferred.make<Wire>()
          const accept: DirectReceiver = (wire) =>
            Deferred.succeed(waiting, wire)
          const ready = Deferred.await(waiting).pipe(
            Effect.timeoutOption(Duration.millis(budget + 100)),
          )
          const accepted = yield* Effect.acquireUseRelease(
            Effect.sync(() => listeners.set(token, accept)),
            () =>
              round === 0 && input.plan.reverse
                ? Effect.raceFirst(
                    ready,
                    Deferred.await(input.reverse).pipe(
                      Effect.as(Option.none<Wire>()),
                    ),
                  )
                : ready,
            () => Effect.sync(() => listeners.delete(token)),
          )
          if (Option.isNone(accepted)) return undefined
          const wire = accepted.value
          return { wire, route: undefined, label: "incoming" }
        }
        if (!candidates.length) return undefined
        const start = yield* Clock.currentTimeMillis
        const deadline = start + budget
        let delay = 15
        while (true) {
          for (const route of candidates) {
            const left = deadline - (yield* Clock.currentTimeMillis)
            if (left <= 0) return undefined
            const slice =
              candidates.length === 1
                ? left
                : Math.min(
                    left,
                    Math.max(150, Math.floor(budget / candidates.length)),
                  )
            const opened = yield* connect(route.target, token).pipe(
              Effect.timeoutOption(Duration.millis(slice)),
              Effect.orElseSucceed(() => Option.none<Wire>()),
            )
            if (Option.isSome(opened)) {
              preferred.set(
                leadOwnerId(input.owner) + "|" + input.peer,
                route.target.origin,
              )
              return { wire: opened.value, route, label: route.label }
            }
          }
          const now = yield* Clock.currentTimeMillis
          if (now >= deadline || (round < 2 && now - start > 120))
            return undefined
          yield* Effect.sleep(Duration.millis(Math.min(delay, deadline - now)))
          delay = Math.min(100, delay * 2)
        }
      })
    const direct = (input: Channel) => {
      let secret = input.ticket
      let established = false
      let last: Route | undefined
      let direction = 0
      let next = 2
      const open = Effect.gen(function* () {
        const rounds = established
          ? [next + direction]
          : input.plan.reverse
            ? [0, 1]
            : [0]
        if (established) next += 2
        for (const round of rounds) {
          const result = yield* attempt(input, round, last, secret)
          if (!result) {
            if (
              round === 0 &&
              input.plan.reverse &&
              input.plan.dialer === input.computer
            )
              yield* clients
                .of(input.owner)
                .open({
                  address: { computer: input.peer, offer: input.offer },
                  use: input.plan.use,
                  reverse: input.channel,
                })
                .pipe(Effect.ignore, Effect.forkScoped)
            continue
          }
          yield* Effect.addFinalizer(() =>
            result.wire.close(LEAD_CHANNEL_CLOSE.resume),
          )
          established = true
          direction = round % 2
          last = result.route
          return { ...result.wire, directRoute: result.label }
        }
        return undefined
      })
      return {
        open,
        authenticated: (key: string) => {
          secret = key
        },
      }
    }
    return { claim, direct, revision: () => revision, routes }
  })
