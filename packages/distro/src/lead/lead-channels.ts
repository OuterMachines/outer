import { makeEgress, trafficOf } from "#outer/lead/channel-traffic"
import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import {
  LEAD_CHANNEL_CLOSE,
  LEAD_CHANNEL_HELLO,
  LEAD_CHANNEL_JOIN_WITHIN_MILLIS,
  LEAD_CHANNEL_MESSAGE_BYTES,
  LEAD_CHANNEL_REJECT,
  LEAD_CHANNEL_REJECTS,
  LEAD_CHANNEL_RESUME,
  LEAD_CHANNEL_STREAM_VERSION,
  LEAD_CHANNEL_RESUME_WITHIN_MILLIS,
  LEAD_CHANNEL_TICKET_BYTES,
  LEAD_CHANNEL_TOKEN_BYTES,
  LEAD_CHANNEL_WELCOME,
  LEAD_CHANNEL_WINDOW_BYTES,
  LEAD_CHANNELS_PER_COMPUTER,
  LEAD_PORT_CHANNELS_PER_COMPUTER,
  type LeadChannelInvite,
  type LeadChannelOffer,
  type LeadChannelReject,
} from "@outer/gate/contracts/lead-channel"
import { LeadStatusOffersClearSchema } from "@outer/gate/contracts/lead-clear"
import { leadComputerStatusKey } from "@outer/gate/contracts/lead"
import {
  LeadOpenSchema,
  type LeadHello,
  type LeadOpen,
  type LeadOpenAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  type Scope,
} from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import { LeadMembers } from "#outer/lead/lead-members"
import { outerLeadObjects } from "#outer/lead/lead-schema"

type PathFeatures = { probes?: true; migration?: true }

export type LeadChannelClose = {
  readonly code: number
  readonly reason: string
}

export type LeadChannelLeg = {
  readonly send: (message: Uint8Array) => Effect.Effect<void>
  readonly buffered: () => number
  readonly close: (close: LeadChannelClose) => Effect.Effect<void>
}

type LeadChannelArrival = {
  readonly channel: string
  readonly side: 0 | 1
  readonly leg: symbol
}

type LeadChannelSession = {
  readonly computer: string
  readonly owner: LeadOwner
}

type Side = {
  readonly computer: string
  ticket: string | null
  token: string | null
  previousToken: string | null
  tokenConfirmed: boolean
  leg: LeadChannelLeg | null
  legId: symbol | null
  attachedAt: number
  welcomed: boolean
  waiting: Array<Uint8Array>
}

type Channel = {
  readonly generation: number
  readonly id: string
  readonly ownerRef: LeadOwner
  readonly owner: string
  readonly offer: LeadChannelOffer
  readonly use: LeadOpen["use"]
  readonly sides: readonly [Side, Side]
  readonly openedAt: number
  joined: boolean
  joinedAt: number
  droppedAt: number | null
  joins: number
  readonly forwarded: [number, number]
}

type InviteDelivery = (invite: LeadChannelInvite) => Effect.Effect<boolean>

type LeadChannelReach = "connected" | "leaving" | "left"

type Listening = {
  readonly direct: LeadHello["direct"]
  readonly deliver: InviteDelivery
  readonly since: number
}

type LocalInviteDelivery = (
  owner: LeadOwner,
  invite: LeadChannelInvite,
) => Effect.Effect<boolean>

type Leads = (owner: LeadOwner) => Effect.Effect<boolean>

type LeadStanding = {
  leads: Leads | null
}

type LeadChannelsApi = {
  readonly governedBy: (leads: Leads) => Effect.Effect<void>
  readonly stoppedLeading: (owner: LeadOwner) => Effect.Effect<void>
  readonly startedLeading: Effect.Effect<void>
  readonly open: (
    session: LeadChannelSession,
    request: LeadOpen,
  ) => Effect.Effect<LeadOpenAnswer>
  readonly arrive: (input: {
    readonly computer: string
    readonly first: Uint8Array
    readonly leg: LeadChannelLeg
  }) => Effect.Effect<LeadChannelArrival | null>
  readonly forward: (
    arrival: LeadChannelArrival,
    message: Uint8Array,
  ) => Effect.Effect<void>
  readonly left: (
    arrival: LeadChannelArrival,
    close: LeadChannelClose,
  ) => Effect.Effect<void>
  readonly listen: (
    owner: LeadOwner,
    computer: string,
    direct: LeadHello["direct"],
    deliver: InviteDelivery,
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly listenHere: (
    deliver: LocalInviteDelivery,
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly connected: Effect.Effect<ReadonlySet<string>>
  readonly reach: (computer: string) => Effect.Effect<LeadChannelReach>
  readonly connectedChanged: Effect.Effect<
    PubSub.Subscription<string>,
    never,
    Scope.Scope
  >
}

export class LeadChannels extends Context.Service<
  LeadChannels,
  LeadChannelsApi
>()("@outer/distro/LeadChannels") {}

const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadStatusOffersClearSchema),
)

const randomText = (bytes: number) =>
  Effect.sync(() =>
    Base64Url.encode(crypto.getRandomValues(new Uint8Array(bytes))),
  )

const rejection = (reason: LeadChannelReject) =>
  Uint8Array.of(LEAD_CHANNEL_REJECT, LEAD_CHANNEL_REJECTS[reason])

const welcomeOf = (token: string) =>
  Effect.sync(() => {
    const bytes = Base64Url.decode(token)
    const message = new Uint8Array(2 + LEAD_CHANNEL_TOKEN_BYTES + 4)
    message[0] = LEAD_CHANNEL_WELCOME
    message[1] = LEAD_CHANNEL_STREAM_VERSION
    if (bytes._tag === "Success") message.set(bytes.success, 2)
    new DataView(message.buffer).setUint32(
      2 + LEAD_CHANNEL_TOKEN_BYTES,
      LEAD_CHANNEL_RESUME_WITHIN_MILLIS,
      true,
    )
    return message
  })

const LEAD_CHANNEL_BACK_WITHOUT_RESUMING_MILLIS = 5_000
const LEAD_CHANNEL_LEFT_GRACE_MILLIS = 5_000

const MOST_BUFFERED =
  LEAD_CHANNEL_WINDOW_BYTES + 2 * (LEAD_CHANNEL_MESSAGE_BYTES + 1)

const ownerKey = (owner: LeadOwner, computer: string) =>
  `${owner.kind}:${leadOwnerId(owner)}|${computer}`

export const leadChannelsLayer = Layer.effect(
  LeadChannels,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const members = yield* LeadMembers
    const standing: LeadStanding = { leads: null }
    const leadsNow = (owner: LeadOwner) =>
      standing.leads === null ? Effect.succeed(true) : standing.leads(owner)
    const channels = new Map<string, Channel>()
    const egress = yield* makeEgress
    const byTicket = new Map<
      string,
      { readonly channel: string; readonly side: 0 | 1 }
    >()
    const byToken = new Map<
      string,
      { readonly channel: string; readonly side: 0 | 1 }
    >()
    const listeners = new Map<string, Map<symbol, Listening>>()
    const here = new Map<symbol, LocalInviteDelivery>()
    const changes = yield* PubSub.unbounded<string>()
    const leadingSince = { at: yield* Clock.currentTimeMillis }
    const seen = new Map<
      string,
      { readonly connected: boolean; readonly at: number }
    >()
    const self = members.self.pipe(
      Effect.tapError((cause) =>
        Effect.logWarning(
          "The lead could not read this computer's key, so it delivers no channel to this computer itself.",
          { cause: cause.message },
        ),
      ),
      Effect.option,
      Effect.map(Option.getOrUndefined),
    )
    const newest = <A>(held: Map<symbol, A> | undefined) =>
      held === undefined ? undefined : [...held.values()].at(-1)
    const forget = (channel: Channel) =>
      Effect.sync(() => {
        if (channels.get(channel.id) === channel) channels.delete(channel.id)
        for (const side of channel.sides) {
          if (side.ticket !== null) byTicket.delete(side.ticket)
          if (side.token !== null) byToken.delete(side.token)
          if (side.previousToken !== null) byToken.delete(side.previousToken)
        }
      })
    const end = (
      channel: Channel,
      how: "ended" | "stopping" | LeadChannelReject,
    ) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("A channel through the lead ended.", {
          channel: channel.id,
          offer: channel.offer,
          from: channel.sides[0].computer,
          to: channel.sides[1].computer,
          how,
          joins: channel.joins,
          forwarded: channel.forwarded,
        })
        yield* forget(channel)
        for (const side of channel.sides) {
          const leg = side.leg
          side.leg = null
          side.legId = null
          if (leg === null) continue
          if (how !== "ended" && how !== "stopping" && !side.welcomed)
            yield* leg.send(rejection(how))
          yield* leg.close(
            how === "ended"
              ? LEAD_CHANNEL_CLOSE.ended
              : how === "stopping"
                ? LEAD_CHANNEL_CLOSE.stopping
                : LEAD_CHANNEL_CLOSE.gone,
          )
        }
      })
    const statusOffers = (owner: string, computer: string) =>
      database.db
        .select({ valueJson: outerLeadObjects.valueJson })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, owner),
            eq(outerLeadObjects.key, leadComputerStatusKey(computer)),
          ),
        )
        .all()
        .pipe(
          Effect.map((rows) =>
            Option.match(
              Option.flatMap(Option.fromUndefinedOr(rows[0]), (row) =>
                decodeStatus(row.valueJson),
              ),
              {
                onNone: () => undefined,
                onSome: (status) => status,
              },
            ),
          ),
          Effect.orElseSucceed(() => undefined),
        )
    const countOf = (owner: string, computer: string, use: LeadOpen["use"]) => {
      let count = 0
      for (const channel of channels.values())
        if (
          channel.owner === owner &&
          channel.use === use &&
          channel.sides.some((side) => side.computer === computer)
        )
          count += 1
      return count
    }
    const deliverTo = (
      owner: LeadOwner,
      computer: string,
      invite: LeadChannelInvite,
    ) =>
      Effect.gen(function* () {
        if (computer === (yield* self)) {
          const local = newest(here)
          return local === undefined ? false : yield* local(owner, invite)
        }
        const remote = newest(listeners.get(ownerKey(owner, computer)))
        if (
          !remote ||
          ((invite.direct || invite.resume || invite.reverse) &&
            remote.direct?.version !== 1) ||
          (invite.direct?.stream?.migration &&
            !remote.direct?.stream?.migration) ||
          (invite.direct?.stream?.probes && !remote.direct?.stream?.probes)
        )
          return false
        return yield* remote.deliver(invite)
      })
    const reachable = (owner: LeadOwner, computer: string) =>
      Effect.gen(function* () {
        if (computer === (yield* self)) return here.size > 0
        return (listeners.get(ownerKey(owner, computer))?.size ?? 0) > 0
      })
    const open: LeadChannelsApi["open"] = (session, request) =>
      opening(session, request).pipe(
        Effect.tap((answer) =>
          answer.outcome === "opened"
            ? Effect.void
            : Effect.logInfo("The lead refused to open a channel.", {
                from: session.computer,
                reason: answer.reason,
                message: answer.message,
              }),
        ),
      )
    const opening: LeadChannelsApi["open"] = (session, request) =>
      Effect.gen(function* () {
        const asked = Schema.decodeUnknownOption(LeadOpenSchema)(request)
        if (Option.isNone(asked))
          return {
            outcome: "refused",
            reason: "invalid",
            message: "The open request does not decode.",
          } satisfies LeadOpenAnswer
        const { computer: target, offer } = asked.value.address
        const { use, relay, direct, reverse: reverseChannel } = asked.value
        const opener = relay?.opener ?? session.computer
        const other = session.computer === opener ? target : opener
        if (
          (session.computer !== opener && session.computer !== target) ||
          (reverseChannel && (direct || relay)) ||
          (relay && direct)
        )
          return {
            outcome: "refused",
            reason: "invalid",
            message: "A relay must name the original channel participants.",
          } satisfies LeadOpenAnswer
        const owner = leadOwnerId(session.owner)
        const removed = yield* members.removedComputers(session.owner)
        if (removed.includes(opener) || removed.includes(target))
          return {
            outcome: "refused",
            reason: "not_served",
            message: "A computer has left this account.",
          } satisfies LeadOpenAnswer
        if (
          Option.isNone(
            yield* members.keyOf({
              computer: opener,
              owner: session.owner,
            }),
          )
        )
          return {
            outcome: "refused",
            reason: "not_served",
            message: `${session.computer} is not one of the computers of the owner whose lead it asked.`,
          } satisfies LeadOpenAnswer
        if (target === opener)
          return {
            outcome: "refused",
            reason: "invalid",
            message: "A computer opens no channel to itself.",
          } satisfies LeadOpenAnswer
        const provider = yield* statusOffers(owner, target)
        if (
          Option.isNone(
            yield* members.keyOf({ computer: target, owner: session.owner }),
          ) ||
          !provider?.offers.includes(offer)
        )
          return {
            outcome: "refused",
            reason: "not_offered",
            message: `${target} offers no ${offer} through this lead.`,
          } satisfies LeadOpenAnswer
        const before = seen.get(other)
        const endedAt =
          before === undefined
            ? leadingSince.at
            : before.connected
              ? null
              : before.at
        const waitFor =
          endedAt === null
            ? 0
            : LEAD_CHANNEL_LEFT_GRACE_MILLIS -
              ((yield* Clock.currentTimeMillis) - endedAt)
        if (
          !relay &&
          !reverseChannel &&
          direct !== "only" &&
          !(yield* reachable(session.owner, other)) &&
          waitFor > 0
        )
          yield* Effect.scoped(
            Effect.gen(function* () {
              const heard = yield* PubSub.subscribe(changes)
              while (!(yield* reachable(session.owner, other)))
                if ((yield* PubSub.take(heard)) === other)
                  yield* Effect.sleep(Duration.millis(50))
            }),
          ).pipe(Effect.timeoutOption(Duration.millis(waitFor)))
        if (!(yield* reachable(session.owner, other)))
          return {
            outcome: "refused",
            reason: "unreachable",
            message: `${target} holds no connection to its lead now.`,
          } satisfies LeadOpenAnswer
        const local = yield* self
        const capabilities = (computer: string): LeadHello["direct"] =>
          computer === local
            ? { version: 1, dial: true, listen: true }
            : newest(listeners.get(ownerKey(session.owner, computer)))?.direct
        const caller = capabilities(opener)
        const server = capabilities(target)
        const compatible = caller?.version === 1 && server?.version === 1
        if (reverseChannel) {
          if (compatible && caller.listen && server.dial) {
            const ticket = yield* randomText(LEAD_CHANNEL_TICKET_BYTES)
            if (
              yield* deliverTo(session.owner, target, {
                channel: reverseChannel,
                ticket,
                offer,
                from: opener,
                reverse: true,
              })
            )
              return {
                outcome: "opened",
                channel: reverseChannel,
                ticket,
              } satisfies LeadOpenAnswer
          }
          return {
            outcome: "refused",
            reason: "unreachable",
            message: "This computer cannot reverse the dial.",
          } satisfies LeadOpenAnswer
        }
        if (direct && compatible && opener !== local && target !== local) {
          const source = yield* statusOffers(owner, opener)
          const forward =
            caller.dial &&
            server.listen &&
            provider.addresses?.payload.addresses.some(
              (a) => a.trust !== "none",
            )
          const reverse =
            server.dial &&
            caller.listen &&
            source?.addresses?.payload.addresses.some((a) => a.trust !== "none")
          const delayed =
            caller.stream?.migration &&
            server.stream?.migration &&
            caller.stream.probes &&
            server.stream.probes &&
            caller.dial &&
            server.listen &&
            direct !== "only"
          if (forward || reverse || delayed) {
            const channel = `ch_${yield* randomText(16)}`
            const ticket = yield* randomText(LEAD_CHANNEL_TICKET_BYTES)
            const features: PathFeatures = {}
            if (caller.stream?.probes && server.stream?.probes) {
              features.probes = true
              if (caller.stream.migration && server.stream.migration)
                features.migration = true
            }
            const plan = {
              version: 1 as const,
              dialer: forward || !reverse ? opener : target,
              use,
              reverse: !!(forward && reverse),
              only: direct === "only",
              stream: {
                ...features,
                receiveWindowBytes: Math.min(
                  LEAD_CHANNEL_WINDOW_BYTES,
                  caller.stream?.receiveWindowBytes ??
                    LEAD_CHANNEL_WINDOW_BYTES,
                  server.stream?.receiveWindowBytes ??
                    LEAD_CHANNEL_WINDOW_BYTES,
                ),
                maxMessageBytes: Math.min(
                  LEAD_CHANNEL_MESSAGE_BYTES,
                  caller.stream?.maxMessageBytes ?? LEAD_CHANNEL_MESSAGE_BYTES,
                  server.stream?.maxMessageBytes ?? LEAD_CHANNEL_MESSAGE_BYTES,
                ),
              },
            }
            if (
              yield* deliverTo(session.owner, target, {
                channel,
                ticket,
                offer,
                from: opener,
                direct: plan,
              })
            )
              return {
                outcome: "opened",
                channel,
                ticket,
                direct: plan,
              } satisfies LeadOpenAnswer
          }
        }
        if (direct === "only" || (relay && !compatible))
          return {
            outcome: "refused",
            reason: "unreachable",
            message: "The requested channel transport is unavailable.",
          } satisfies LeadOpenAnswer
        const sideIndex = session.computer === opener ? 0 : 1
        const id = relay?.channel ?? `ch_${yield* randomText(16)}`
        const callerTicket = yield* randomText(LEAD_CHANNEL_TICKET_BYTES)
        const targetTicket = yield* randomText(LEAD_CHANNEL_TICKET_BYTES)
        const openedAt = yield* Clock.currentTimeMillis
        const previous = channels.get(id)
        if (previous) {
          const ticket = previous.sides[sideIndex].ticket
          if (
            relay &&
            previous.owner === owner &&
            previous.offer === offer &&
            previous.use === use &&
            previous.generation === relay.generation &&
            previous.sides[0].computer === opener &&
            previous.sides[1].computer === target &&
            ticket !== null
          )
            return {
              outcome: "opened",
              channel: id,
              ticket,
            } satisfies LeadOpenAnswer
          return {
            outcome: "refused",
            reason: "invalid",
            message: "This channel already has another relay.",
          } satisfies LeadOpenAnswer
        }
        const most =
          use === "calls"
            ? LEAD_CHANNELS_PER_COMPUTER
            : LEAD_PORT_CHANNELS_PER_COMPUTER
        if (
          countOf(owner, opener, use) >= most ||
          countOf(owner, target, use) >= most
        )
          return {
            outcome: "refused",
            reason: "too_many",
            message:
              use === "calls"
                ? `A computer holds at most ${LEAD_CHANNELS_PER_COMPUTER} call channels through its lead at once.`
                : `A computer holds at most ${LEAD_PORT_CHANNELS_PER_COMPUTER} port connections through its lead at once.`,
          } satisfies LeadOpenAnswer
        const side = (computer: string, ticket: string): Side => ({
          computer,
          ticket,
          token: null,
          previousToken: null,
          tokenConfirmed: false,
          leg: null,
          legId: null,
          attachedAt: 0,
          welcomed: false,
          waiting: [],
        })
        const channel: Channel = {
          id,
          ownerRef: session.owner,
          owner,
          offer,
          use,
          sides: [side(opener, callerTicket), side(target, targetTicket)],
          openedAt,
          generation: relay?.generation ?? 0,
          joined: false,
          joinedAt: 0,
          droppedAt: null,
          joins: 0,
          forwarded: [0, 0],
        }
        channels.set(id, channel)
        byTicket.set(callerTicket, { channel: id, side: 0 })
        byTicket.set(targetTicket, { channel: id, side: 1 })
        const delivered = yield* deliverTo(session.owner, other, {
          channel: id,
          ticket: sideIndex === 0 ? targetTicket : callerTicket,
          ...(relay ? { resume: relay.generation } : {}),
          from: session.computer,
          offer,
        }).pipe(Effect.orElseSucceed(() => false))
        if (!delivered) {
          yield* forget(channel)
          return {
            outcome: "refused",
            reason: "unreachable",
            message: `${target} could not be told of the channel.`,
          } satisfies LeadOpenAnswer
        }
        return {
          outcome: "opened",
          channel: id,
          ticket: sideIndex === 0 ? callerTicket : targetTicket,
        } satisfies LeadOpenAnswer
      })
    const join = (channel: Channel) =>
      Effect.gen(function* () {
        for (const side of channel.sides) {
          if (side.ticket !== null) byTicket.delete(side.ticket)
          side.ticket = null
          if (side.token === null || side.tokenConfirmed) {
            if (side.previousToken !== null) byToken.delete(side.previousToken)
            side.previousToken = side.token
            side.token = yield* randomText(LEAD_CHANNEL_TOKEN_BYTES)
            side.tokenConfirmed = false
            byToken.set(side.token, {
              channel: channel.id,
              side: channel.sides.indexOf(side) === 0 ? 0 : 1,
            })
          }
        }
        channel.joined = true
        channel.joinedAt = yield* Clock.currentTimeMillis
        channel.droppedAt = null
        channel.joins += 1
        yield* Effect.logInfo(
          channel.joins === 1
            ? "The lead joined a channel."
            : "The lead joined a channel again after a drop.",
          {
            channel: channel.id,
            offer: channel.offer,
            from: channel.sides[0].computer,
            to: channel.sides[1].computer,
            forwarded: channel.forwarded,
          },
        )
        for (const side of channel.sides) {
          if (side.leg === null || side.token === null) continue
          yield* side.leg.send(yield* welcomeOf(side.token))
          side.welcomed = true
          for (const message of side.waiting.splice(0))
            yield* side.leg.send(message)
        }
      })
    const drop = (channel: Channel) =>
      Effect.gen(function* () {
        channel.joined = false
        channel.droppedAt = yield* Clock.currentTimeMillis
        for (const side of channel.sides) {
          const leg = side.leg
          side.leg = null
          side.legId = null
          side.welcomed = false
          side.waiting = []
          if (leg !== null) yield* leg.close(LEAD_CHANNEL_CLOSE.resume)
        }
      })
    const refuse = (leg: LeadChannelLeg, reason: LeadChannelReject) =>
      leg
        .send(rejection(reason))
        .pipe(Effect.andThen(leg.close(LEAD_CHANNEL_CLOSE.protocol)))
    const arrive: LeadChannelsApi["arrive"] = (input) =>
      Effect.gen(function* () {
        const kind = input.first[0]
        const key = input.first.subarray(2, 2 + LEAD_CHANNEL_TICKET_BYTES)
        if (
          (kind !== LEAD_CHANNEL_HELLO && kind !== LEAD_CHANNEL_RESUME) ||
          key.byteLength !== LEAD_CHANNEL_TICKET_BYTES
        ) {
          yield* refuse(input.leg, "malformed")
          return null
        }
        if (input.first[1] !== LEAD_CHANNEL_STREAM_VERSION) {
          yield* refuse(input.leg, "version")
          return null
        }
        const text = Base64Url.encode(key)
        const found =
          kind === LEAD_CHANNEL_HELLO ? byTicket.get(text) : byToken.get(text)
        const channel =
          found === undefined ? undefined : channels.get(found.channel)
        if (found === undefined || channel === undefined) {
          yield* refuse(input.leg, "unknown")
          return null
        }
        if (!(yield* leadsNow(channel.ownerRef))) {
          yield* end(channel, "stopping")
          yield* refuse(input.leg, "unknown")
          return null
        }
        const side = channel.sides[found.side]
        if (side.computer !== input.computer) {
          yield* refuse(input.leg, "unknown")
          return null
        }
        if (!(yield* reachable(channel.ownerRef, input.computer))) {
          yield* Effect.logDebug(
            "A computer that holds no connection to this lead tried to join a channel; it tries again once it is connected.",
            { channel: channel.id, computer: input.computer },
          )
          yield* input.leg.close(LEAD_CHANNEL_CLOSE.resume)
          return null
        }
        if (side.leg !== null) {
          if (kind === LEAD_CHANNEL_HELLO) {
            yield* refuse(input.leg, "taken")
            return null
          }
          yield* drop(channel)
        } else if (kind === LEAD_CHANNEL_RESUME && channel.joined)
          yield* drop(channel)
        const legId = Symbol(channel.id)
        if (kind === LEAD_CHANNEL_RESUME && text === side.token)
          side.tokenConfirmed = true
        side.leg = input.leg
        side.legId = legId
        side.attachedAt = yield* Clock.currentTimeMillis
        side.welcomed = false
        side.waiting = []
        const other = channel.sides[found.side === 0 ? 1 : 0]
        if (other.leg !== null) yield* join(channel)
        return { channel: channel.id, side: found.side, leg: legId }
      })
    const current = (arrival: LeadChannelArrival) => {
      const channel = channels.get(arrival.channel)
      if (channel === undefined) return undefined
      return channel.sides[arrival.side].legId === arrival.leg
        ? channel
        : undefined
    }
    const forward: LeadChannelsApi["forward"] = (arrival, message) =>
      Effect.gen(function* () {
        const channel = current(arrival)
        if (channel === undefined || !channel.joined) return
        const other = channel.sides[arrival.side === 0 ? 1 : 0]
        if (other.leg === null) return
        const waitingBytes = other.waiting.reduce(
          (sum, waiting) => sum + waiting.byteLength,
          0,
        )
        if (
          other.leg.buffered() + waitingBytes + message.byteLength >
          MOST_BUFFERED
        ) {
          yield* Effect.logWarning(
            "A computer sent more on a channel than its window allows; the lead ends the channel.",
            {
              channel: channel.id,
              computer: channel.sides[arrival.side].computer,
            },
          )
          yield* forget(channel)
          for (const side of channel.sides) {
            const leg = side.leg
            side.leg = null
            side.legId = null
            if (leg !== null) yield* leg.close(LEAD_CHANNEL_CLOSE.window)
          }
          return
        }
        channel.forwarded[arrival.side] += message.byteLength
        if (!other.welcomed) {
          other.waiting.push(message)
          return
        }
        const leg = other.leg
        if (message.byteLength <= 64) yield* leg.send(message)
        else
          yield* Effect.acquireUseRelease(
            egress.reserve(
              channel.owner + "|" + other.computer,
              trafficOf(channel.offer, message.byteLength),
              message.byteLength,
            ),
            () =>
              current(arrival) === channel && leg === other.leg
                ? leg.send(message)
                : Effect.void,
            (permit) => Effect.sync(permit.release),
          )
      })
    const left: LeadChannelsApi["left"] = (arrival, close) =>
      Effect.gen(function* () {
        const channel = current(arrival)
        if (channel === undefined) return
        const side = channel.sides[arrival.side]
        side.leg = null
        side.legId = null
        if (close.code === LEAD_CHANNEL_CLOSE.ended.code) {
          yield* end(channel, "ended")
          return
        }
        if (channel.joined) {
          yield* drop(channel)
          return
        }
        side.welcomed = false
        side.waiting = []
      })
    const listen: LeadChannelsApi["listen"] = (
      owner,
      computer,
      direct,
      deliver,
    ) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const key = ownerKey(owner, computer)
          const id = Symbol(key)
          const now = yield* Clock.currentTimeMillis
          const before = seen.get(computer)
          const staleBefore =
            before !== undefined && !before.connected ? before.at : now
          seen.set(computer, { connected: true, at: now })
          const held = listeners.get(key) ?? new Map<symbol, Listening>()
          held.set(id, {
            direct,
            deliver,
            since: yield* Clock.currentTimeMillis,
          })
          listeners.set(key, held)
          for (const channel of Array.from(channels.values()))
            if (
              channel.joined &&
              leadOwnerId(channel.ownerRef) === leadOwnerId(owner) &&
              channel.sides.some(
                (side) =>
                  side.computer === computer &&
                  side.leg !== null &&
                  side.attachedAt < staleBefore,
              )
            ) {
              yield* Effect.logInfo(
                "A computer came back to its lead with a channel joined from before it left; the lead drops the channel so both ends resume it.",
                { channel: channel.id, computer },
              )
              yield* drop(channel)
            }
          return { key, id }
        }).pipe(Effect.tap(() => PubSub.publish(changes, computer))),
        ({ key, id }) =>
          Effect.gen(function* () {
            const held = listeners.get(key)
            held?.delete(id)
            if (held !== undefined && held.size > 0) return
            listeners.delete(key)
            if (
              ![...listeners.keys()].some((other) =>
                other.endsWith(`|${computer}`),
              )
            )
              seen.set(computer, {
                connected: false,
                at: yield* Clock.currentTimeMillis,
              })
            for (const channel of Array.from(channels.values()))
              if (
                channel.joined &&
                leadOwnerId(channel.ownerRef) === leadOwnerId(owner) &&
                channel.sides.some(
                  (side) => side.computer === computer && side.leg !== null,
                )
              ) {
                yield* Effect.logInfo(
                  "A computer's connection to its lead ended with a channel joined; the lead drops the channel so both ends resume it if they can.",
                  { channel: channel.id, computer },
                )
                yield* drop(channel)
              }
          }).pipe(Effect.andThen(PubSub.publish(changes, computer))),
      ).pipe(Effect.asVoid)
    const listenHere: LeadChannelsApi["listenHere"] = (deliver) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const id = Symbol("here")
          here.set(id, deliver)
          return id
        }),
        (id) => Effect.sync(() => here.delete(id)),
      ).pipe(Effect.asVoid)
    const backWithoutResuming = (channel: Channel, now: number) =>
      channel.droppedAt !== null &&
      channel.sides.some((side) => {
        if (side.leg !== null) return false
        const back = newest(
          listeners.get(ownerKey(channel.ownerRef, side.computer)),
        )
        return (
          back !== undefined &&
          channel.droppedAt !== null &&
          back.since > channel.joinedAt &&
          now - Math.max(back.since, channel.droppedAt) >
            LEAD_CHANNEL_BACK_WITHOUT_RESUMING_MILLIS
        )
      })
    const sweep = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      for (const channel of Array.from(channels.values())) {
        const overdue =
          channel.droppedAt === null
            ? !channel.joined &&
              now - channel.openedAt > LEAD_CHANNEL_JOIN_WITHIN_MILLIS
            : now - channel.droppedAt > LEAD_CHANNEL_RESUME_WITHIN_MILLIS ||
              backWithoutResuming(channel, now)
        if (overdue) {
          yield* end(channel, "unavailable")
          continue
        }
        if (!(yield* leadsNow(channel.ownerRef)))
          yield* end(channel, "stopping")
      }
    })
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep(Duration.seconds(1)).pipe(Effect.andThen(sweep)),
      ),
    )
    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        [...channels.values()],
        (channel) => end(channel, "stopping"),
        {
          discard: true,
        },
      ),
    )
    const connected = Effect.sync((): ReadonlySet<string> => {
      const found = new Set<string>()
      for (const key of listeners.keys()) {
        const computer = key.split("|").at(-1)
        if (computer !== undefined) found.add(computer)
      }
      return found
    })
    const reachOf = (computer: string) =>
      Effect.gen(function* () {
        if ((yield* connected).has(computer)) return "connected" as const
        for (const channel of channels.values())
          if (
            channel.joined &&
            channel.sides.some(
              (side) => side.computer === computer && side.leg !== null,
            )
          )
            return "connected" as const
        const known = seen.get(computer)
        return (yield* Clock.currentTimeMillis) -
          (known?.at ?? leadingSince.at) <
          LEAD_CHANNEL_LEFT_GRACE_MILLIS
          ? ("leaving" as const)
          : ("left" as const)
      })
    const stoppedLeading: LeadChannelsApi["stoppedLeading"] = (owner) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const ending = [...channels.values()].filter(
          (channel) => leadOwnerId(channel.ownerRef) === id,
        )
        if (ending.length > 0)
          yield* Effect.logInfo(
            "This computer no longer leads an owner; the channels it joined for that owner end.",
            { owner: id, channels: ending.length },
          )
        yield* Effect.forEach(ending, (channel) => end(channel, "stopping"), {
          discard: true,
        })
      })
    return LeadChannels.of({
      governedBy: (leads) =>
        Effect.sync(() => {
          standing.leads = leads
        }),
      stoppedLeading,
      startedLeading: Effect.gen(function* () {
        leadingSince.at = yield* Clock.currentTimeMillis
        seen.clear()
      }),
      connected,
      reach: reachOf,
      connectedChanged: PubSub.subscribe(changes),
      open,
      arrive,
      forward,
      left,
      listen,
      listenHere,
    })
  }),
)
