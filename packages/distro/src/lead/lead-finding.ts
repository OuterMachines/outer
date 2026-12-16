import { newerCopy } from "#outer/lead/lead-ports"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import { RemovedByLead } from "#outer/computers/removed-by-lead"
import type { ComputerPeer } from "@outer/gate/contracts/computer-pairing"
import type {
  LeadCursor,
  LeadOwner,
  LeadTerm,
} from "@outer/gate/contracts/lead"
import {
  LeadComputerStatusValueSchema,
  leadComputerStatusKey,
} from "@outer/gate/contracts/lead-computer-status"
import { LEAD_PROTOCOLS_SPOKEN } from "@outer/gate/contracts/lead-connection-wire"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Queue,
  Schema,
} from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import {
  holdPeerComputerAddresses,
  verifyPeerComputerAddresses,
} from "#outer/computers/computer-address-exchange"
import { fleetPairId } from "#outer/computers/computer-journal"
import { FleetMembership } from "#outer/computers/fleet-membership"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { LeadClients } from "#outer/lead/lead-client"
import { dialLead, type LeadLink } from "#outer/lead/lead-connection-dial"

export const LEAD_UNHEARD_GRACE_MILLIS = 60_000

const SURVEY_WITHIN = Duration.seconds(3)
const HIGHER_RETRY_MILLIS = 1_000
const EXPECTED_RETRY_MILLIS = 50
const REDIRECTS = 3

type Reached =
  | {
      readonly kind: "leads"
      readonly computer: string
      readonly link: LeadLink
      readonly provisional: boolean
    }
  | {
      readonly kind: "follows"
      readonly computer: string
      readonly follows: string | null
      readonly followed: ComputerPeer | undefined
      readonly held: LeadCursor | null
      readonly cannotLead: boolean
      readonly why: string
    }
  | {
      readonly kind: "unreached" | "incompatible"
      readonly computer: string
      readonly why: string
    }

const decodeStatus = Schema.decodeUnknownOption(LeadComputerStatusValueSchema)

const fleetPeer = (owner: LeadOwner, computer: string) =>
  Effect.gen(function* () {
    if (owner.kind !== "context_identity") return undefined
    const fleet = yield* (yield* FleetMembership)
      .computers({ personId: owner.contextIdentityId, owner })
      .pipe(Effect.option)
    if (Option.isNone(fleet)) return undefined
    return [...fleet.value.members.values()].find(
      (peer) => peer.identity.computerId === computer,
    )
  })

const holdIntroducedComputer = (personId: string, peer: ComputerPeer) =>
  Effect.gen(function* () {
    const self = yield* (yield* ComputerKeyService).current()
    if (self.computer.computerId === peer.identity.computerId) return null
    const pairings = yield* OuterComputerPairingRepository
    const known = yield* pairings.getPairedComputerByPeer({
      personId,
      peerComputerId: peer.identity.computerId,
    })
    if (known !== null && known.status === "active" && known.revokedAt === null)
      return known
    const pairId = yield* fleetPairId({
      personId,
      self: {
        computerId: self.computer.computerId,
        keyId: self.computerKey.keyId,
      },
      peer,
    })
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* pairings.upsertPairedComputer({
      pairId,
      personId,
      peer: peer.identity,
      peerKey: peer.computerKey,
      peerRecipientKey: peer.recipientKey,
      peerGatewayUrl: peer.gatewayUrl,
      peerPointer: null,
      peerAddresses: null,
      machineIdHash: null,
      approval: "fleet",
      status: "active",
      createdAt: at,
      updatedAt: at,
      revokedAt: null,
    })
    yield* Effect.logInfo(
      "This computer now knows a computer of its person that it was told of.",
      { personId, computer: peer.identity.computerId, pairId },
    )
    return yield* pairings.getPairedComputerByPeer({
      personId,
      peerComputerId: peer.identity.computerId,
    })
  })

const withStatusAddresses = (owner: LeadOwner, pair: GatewayPairedComputer) =>
  Effect.gen(function* () {
    const answer = yield* (yield* LeadClients)
      .of(owner)
      .read({ keys: [leadComputerStatusKey(pair.peer.computerId)] })
    if (answer.outcome !== "read") return pair
    const status = Option.flatMap(
      Option.fromUndefinedOr(answer.objects[0]),
      (object) => decodeStatus(object.value),
    )
    if (Option.isNone(status) || status.value.addresses === null) return pair
    const document = status.value.addresses
    const held = pair.peerAddresses?.payload.generation ?? 0
    if (document.payload.generation <= held) return pair
    if (!(yield* verifyPeerComputerAddresses(pair, document))) return pair
    yield* holdPeerComputerAddresses(pair, document)
    yield* Effect.logInfo(
      "This computer dials another computer at the addresses its status object names.",
      {
        code: "status_addresses_held",
        computer: pair.peer.computerId,
        generation: document.payload.generation,
        held,
      },
    )
    return { ...pair, peerAddresses: document }
  })

const pairToDial = (owner: LeadOwner, computer: string) =>
  Effect.gen(function* () {
    if (owner.kind !== "context_identity") return null
    const pairings = yield* OuterComputerPairingRepository
    const known = yield* pairings.getPairedComputerByPeer({
      personId: owner.contextIdentityId,
      peerComputerId: computer,
    })
    const pair =
      known !== null && known.status === "active" && known.revokedAt === null
        ? known
        : yield* fleetPeer(owner, computer).pipe(
            Effect.flatMap((peer) =>
              peer === undefined
                ? Effect.succeed(null)
                : holdIntroducedComputer(owner.contextIdentityId, peer),
            ),
          )
    if (pair === null || pair.status !== "active") return null
    return yield* withStatusAddresses(owner, pair).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "This computer could not read another computer's addresses from its copy of the feed; it dials the addresses it held.",
              { computer, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(pair)),
      ),
    )
  })

const leadProtocolApart = (input: {
  readonly lead: { readonly computerId: string; readonly displayName: string }
  readonly leads: { readonly oldest: number; readonly newest: number }
}) =>
  Effect.gen(function* () {
    const { lead, leads } = input
    const here = LEAD_PROTOCOLS_SPOKEN
    const ranges = `${lead.displayName} speaks lead protocols ${leads.oldest} to ${leads.newest} and this computer ${here.oldest} to ${here.newest}`
    if (leads.oldest <= here.newest)
      return `Update Outer on ${lead.displayName}, your lead: ${ranges}, so this computer cannot follow it until then. What this computer does meanwhile waits here and goes to your lead once they meet.`
    const self = yield* (yield* LocalComputerIdentity)
      .named()
      .pipe(Effect.option)
    const name = Option.match(self, {
      onNone: () => "this computer",
      onSome: (computer) => computer.name,
    })
    return `Update Outer on ${name}: ${ranges}, so it cannot follow your lead until then. What it does meanwhile waits on it and goes to your lead once it is updated.`
  })

const dialOne = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly computer: string
  readonly heard: LeadCursor
  readonly terms: ReadonlyArray<LeadTerm>
  readonly declines: boolean
  readonly displaces?: boolean
  readonly within: Duration.Duration
}) =>
  Effect.gen(function* () {
    const pair = yield* pairToDial(input.owner, input.computer)
    if (pair === null)
      return {
        kind: "unreached",
        computer: input.computer,
        why: `${input.computer} is not a computer this computer can reach yet`,
      } satisfies Reached
    const greeting = {
      protocol: LEAD_PROTOCOLS_SPOKEN,
      computer: input.self,
      owner: input.owner,
      heard: input.heard,
      terms: input.terms,
    }
    const declined = input.declines
      ? { ...greeting, declinesHandOff: true }
      : greeting
    const dialed = yield* dialLead({
      pair,
      hello:
        input.displaces === true ? { ...declined, displaces: true } : declined,
    }).pipe(
      Effect.timeoutOption(input.within),
      Effect.flatMap((result) =>
        Effect.gen(function* () {
          if (Option.isNone(result)) return result
          const updater = yield* Effect.serviceOption(OwnOuterUpdater)
          if (result.value.kind === "welcome") {
            if (Option.isSome(updater))
              yield* updater.value.heardLeadProtocol(pair.peer.computerId, null)
            return result
          }
          const answer = result.value.answer
          if (
            answer.reason === "protocol_unsupported" &&
            answer.protocol !== undefined
          ) {
            if (Option.isSome(updater))
              yield* updater.value.heardLeadProtocol(
                pair.peer.computerId,
                answer.protocol,
              )
            const message = yield* leadProtocolApart({
              lead: pair.peer,
              leads: answer.protocol,
            })
            return Option.some({
              ...result.value,
              answer: { ...answer, message },
            })
          }
          if (answer.reason === "removed") {
            const removed = yield* Effect.serviceOption(RemovedByLead)
            if (Option.isSome(removed)) yield* removed.value.told(pair)
          }
          return result
        }),
      ),
      Effect.map(
        Option.match({
          onNone: () =>
            ({
              kind: "unreached",
              computer: input.computer,
              why: `${pair.peer.displayName} did not answer within ${Duration.toSeconds(input.within)} s`,
            }) satisfies Reached,
          onSome: (answer): Reached =>
            answer.kind === "welcome"
              ? {
                  kind: "leads",
                  computer: input.computer,
                  link: answer.link,
                  provisional: answer.link.welcome.provisional === true,
                }
              : answer.answer.reason === "not_lead"
                ? {
                    kind: "follows",
                    computer: input.computer,
                    follows: answer.answer.follows ?? null,
                    followed: answer.followed,
                    held: answer.answer.held ?? null,
                    cannotLead: answer.answer.cannotLead === true,
                    why: `${pair.peer.displayName} does not lead: ${answer.answer.message}`,
                  }
                : {
                    kind:
                      answer.answer.reason === "protocol_unsupported"
                        ? "incompatible"
                        : "unreached",
                    computer: input.computer,
                    why: `${pair.peer.displayName} refused: ${answer.answer.message}`,
                  },
        }),
      ),
    )
    return dialed
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.succeed<Reached>({
            kind: "unreached",
            computer: input.computer,
            why: `${input.computer}: ${Cause.pretty(cause).split("\n")[0]}`,
          }),
    ),
  )

export const tellDisplaced = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly computer: string
  readonly heard: LeadCursor
  readonly terms: ReadonlyArray<LeadTerm>
}) =>
  dialOne({
    ...input,
    declines: false,
    displaces: true,
    within: SURVEY_WITHIN,
  }).pipe(
    Effect.flatMap(
      (answer): Effect.Effect<Reached> =>
        answer.kind === "leads"
          ? answer.link
              .close(
                "this computer only told that computer that it took the lead from it",
              )
              .pipe(Effect.as(answer))
          : Effect.succeed(answer),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.succeed<Reached>({
            kind: "unreached",
            computer: input.computer,
            why: `${input.computer}: ${Cause.pretty(cause).split("\n")[0]}`,
          }),
    ),
  )

export const surveyLeads = (input: {
  readonly owner: LeadOwner
  readonly self: string
  readonly computers: ReadonlyArray<string>
  readonly heard: LeadCursor
  readonly terms: ReadonlyArray<LeadTerm>
  readonly declinedFrom?: string | null
  readonly within?: Duration.Duration
  readonly redirectsTo?: (computer: string) => boolean
  readonly order?: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const within = input.within ?? SURVEY_WITHIN
    const reached = new Map<string, Reached>()
    const depth = new Map<string, number>()
    const running = new Map<string, Fiber.Fiber<void>>()
    const answers = yield* Queue.unbounded<Reached>()
    const launch = (computer: string, at: number) =>
      Effect.gen(function* () {
        if (
          computer === input.self ||
          reached.has(computer) ||
          running.has(computer)
        )
          return
        depth.set(computer, at)
        const fiber = yield* dialOne({
          owner: input.owner,
          self: input.self,
          computer,
          heard: input.heard,
          terms: input.terms,
          declines: computer === input.declinedFrom,
          within,
        }).pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Queue.offer(
              answers,
              Exit.isSuccess(exit)
                ? exit.value
                : {
                    kind: "unreached",
                    computer,
                    why: `${computer}: ${Cause.pretty(exit.cause).split("\n")[0]}`,
                  },
            ),
          ),
          Effect.asVoid,
          Effect.forkChild,
        )
        running.set(computer, fiber)
      })
    const introduce = (answer: Reached) =>
      answer.kind === "follows" &&
      answer.follows !== null &&
      answer.followed?.identity.computerId === answer.follows &&
      input.owner.kind === "context_identity"
        ? holdIntroducedComputer(
            input.owner.contextIdentityId,
            answer.followed,
          ).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "This computer could not keep a computer it was told of.",
                    { cause: Cause.pretty(cause) },
                  ),
            ),
          )
        : Effect.void
    const decided = (order: ReadonlyArray<string>) => {
      const welcomed = [...reached.values()].flatMap((one) =>
        one.kind === "leads" && !one.provisional
          ? [rankIn(order, one.computer)]
          : [],
      )
      if (welcomed.length === 0) return false
      const best = Math.min(...welcomed)
      return [...running.keys()].every(
        (computer) => rankIn(order, computer) > best,
      )
    }
    for (const computer of new Set(input.computers)) yield* launch(computer, 0)
    while (running.size > 0) {
      const answer = yield* Queue.take(answers)
      running.delete(answer.computer)
      reached.set(answer.computer, answer)
      yield* introduce(answer)
      const at = depth.get(answer.computer) ?? 0
      if (
        answer.kind === "follows" &&
        answer.follows !== null &&
        at < REDIRECTS &&
        (input.redirectsTo?.(answer.follows) ?? true)
      )
        yield* launch(answer.follows, at + 1)
      if (
        running.size > 0 &&
        input.order !== undefined &&
        decided(input.order)
      ) {
        const left = [...running.values()]
        running.clear()
        yield* Effect.forkDetach(
          Effect.gen(function* () {
            for (const fiber of left) yield* Fiber.await(fiber)
            for (;;) {
              const late = yield* Queue.poll(answers)
              if (Option.isNone(late)) return
              if (late.value.kind === "leads")
                yield* late.value.link.close(
                  "this computer chose its lead before this answer came",
                )
            }
          }),
        )
      }
    }
    return [...reached.values()]
  })

type LeadChoice =
  | {
      readonly kind: "follow"
      readonly reached: Extract<Reached, { kind: "leads" }>
    }
  | {
      readonly kind: "lead"
      readonly at: number
      readonly why: string
      readonly how: "planned" | "quorum" | "person" | "alone"
    }
  | {
      readonly kind: "wait"
      readonly why: string
      readonly retryMillis: number
    }

export const rankIn = (order: ReadonlyArray<string>, computer: string) => {
  const at = order.indexOf(computer)
  return at === -1 ? order.length : at
}

export const chooseLead = (input: {
  readonly order: ReadonlyArray<string>
  readonly self: string
  readonly reached: ReadonlyArray<Reached>
  readonly held: LeadCursor
  readonly handedTo: string | null
  readonly heardAt: number
  readonly now: number
  readonly personWaits: boolean
  readonly manualTakeOver?: boolean
  readonly expect: string | null
  readonly passedOver: ReadonlyArray<string>
  readonly passedOverBeaten?: ReadonlyArray<string>
  readonly declinedFrom: string | null
  readonly handoverPending: boolean
}): LeadChoice => {
  const rank = (computer: string) => rankIn(input.order, computer)
  const byRank = (left: Reached, right: Reached) =>
    rank(left.computer) - rank(right.computer) ||
    compareCanonicalText(left.computer, right.computer)
  const unable = new Set(
    input.reached.flatMap((one) =>
      one.kind === "follows" && one.cannotLead ? [one.computer] : [],
    ),
  )
  const reached = input.reached.filter((one) => !unable.has(one.computer))
  const leads = reached
    .filter(
      (one): one is Extract<Reached, { kind: "leads" }> => one.kind === "leads",
    )
    .toSorted(
      (left, right) =>
        Number(left.provisional) - Number(right.provisional) ||
        byRank(left, right),
    )
  const first = leads[0]
  if (first !== undefined) return { kind: "follow", reached: first }
  for (const one of reached)
    if (one.kind === "incompatible")
      return { kind: "wait", retryMillis: HIGHER_RETRY_MILLIS, why: one.why }
  if (
    input.expect !== null &&
    input.expect !== input.self &&
    !unable.has(input.expect)
  )
    return {
      kind: "wait",
      retryMillis: EXPECTED_RETRY_MILLIS,
      why: `The lead was handed to ${input.expect}, which does not lead yet.`,
    }
  if (input.handedTo === input.self)
    return {
      kind: "lead",
      at: input.now,
      how: "planned",
      why: "The lead handed this computer the lead and no other lead is in reach.",
    }
  const newest = input.held.term
  const others = input.order.filter(
    (computer) => computer !== input.self && !unable.has(computer),
  )
  const quorum = Math.floor((others.length + 1) / 2) + 1
  const answered = others.flatMap((computer) => {
    const found = reached.find(
      (one): one is Extract<Reached, { kind: "follows" }> =>
        one.computer === computer && one.kind === "follows",
    )
    return found === undefined ? [] : [found]
  })
  const idle = answered.filter((one) => one.follows === null)
  const participating = 1 + idle.length
  const hasQuorum = others.length === 0 || participating >= quorum
  const noneLeads = others.length > 0 && idle.length === others.length
  const noneReachedLeads =
    answered.length > 0 && idle.length === answered.length
  const copiesKnown = idle.every((one) => one.held !== null)
  const ahead = idle
    .filter(
      (one) =>
        one.held !== null &&
        (newerCopy(one.held, input.held) ||
          (!input.manualTakeOver &&
            !newerCopy(input.held, one.held) &&
            rank(one.computer) < rank(input.self))),
    )
    .toSorted(
      (left, right) =>
        (left.held !== null &&
        right.held !== null &&
        newerCopy(left.held, right.held)
          ? -1
          : left.held !== null &&
              right.held !== null &&
              newerCopy(right.held, left.held)
            ? 1
            : 0) || byRank(left, right),
    )
  const newestHolder = ahead[0]
  if (noneLeads && newest !== null && copiesKnown && newestHolder === undefined)
    return {
      kind: "lead",
      at: input.now,
      how: "quorum",
      why: "Every other computer of the order answered that it leads no one and follows no one, and this computer holds the newest copy of the owner's feed.",
    }
  if (
    noneLeads &&
    newest !== null &&
    !copiesKnown &&
    others.every((computer) => rank(computer) > rank(input.self))
  )
    return {
      kind: "lead",
      at: input.now,
      how: "quorum",
      why: "Every other computer of the order answered and none leads or follows a lead, and this computer ranks first of them.",
    }
  if (
    noneReachedLeads &&
    newestHolder !== undefined &&
    newestHolder.held !== null
  )
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: `No computer this computer reaches leads, and ${newestHolder.computer} holds a copy of the owner's feed at least as new as this computer's (revision ${newestHolder.held.revision}${newestHolder.held.term === null ? "" : ` of term ${newestHolder.held.term.term}`}), so it leads first and this computer follows it.`,
    }
  if ((input.personWaits || input.manualTakeOver) && newest !== null)
    return {
      kind: "lead",
      at: input.now,
      how: "person",
      why: input.manualTakeOver
        ? "The person took over as lead on this computer."
        : "A person is waiting on this computer and no lead is in reach.",
    }
  const above = reached
    .filter(
      (one) =>
        one.kind === "follows" &&
        rank(one.computer) < rank(input.self) &&
        !(
          noneReachedLeads &&
          newest !== null &&
          one.held !== null &&
          newerCopy(input.held, one.held)
        ),
    )
    .toSorted(byRank)
  const waitFor = above[0]
  if (waitFor !== undefined)
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: `${waitFor.computer} ranks above this computer and is in reach, so this computer waits for it to lead.`,
    }
  const passedOverBeaten = input.passedOverBeaten ?? []
  const beatenSet = new Set(passedOverBeaten)
  const provisionalAbove = input.passedOver
    .filter(
      (computer) =>
        !beatenSet.has(computer) && rank(computer) < rank(input.self),
    )
    .toSorted((left, right) => rank(left) - rank(right))[0]
  if (provisionalAbove !== undefined)
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: `${provisionalAbove} leads provisionally, ranks above this computer and is in reach, so this computer leads no term of its own and follows it once its term stands.`,
    }
  if (newest === null)
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: "This computer holds none of its owner's feed yet, so it waits until it reaches the owner's lead.",
    }
  if (passedOverBeaten.length > 0 && !input.handoverPending) {
    const quorumWithBeaten =
      others.length === 0 || participating + passedOverBeaten.length >= quorum
    return {
      kind: "lead",
      at: input.now,
      how: quorumWithBeaten ? "quorum" : "alone",
      why: `${passedOverBeaten.join(", ")} leads only provisionally without entries this computer holds, so this computer leads and lets it follow.`,
    }
  }
  const declined = reached.find(
    (one) =>
      one.kind === "follows" &&
      one.computer === input.declinedFrom &&
      one.follows === null,
  )
  if (declined !== undefined)
    return {
      kind: "lead",
      at: input.now,
      how: hasQuorum ? "quorum" : "alone",
      why: `${declined.computer} handed this computer the lead, which it could not take up, and answers that it does not lead, so this computer leads.`,
    }
  const lost = input.handedTo ?? newest.lead
  const fellowFirst = reached.find(
    (one) =>
      one.kind === "follows" &&
      one.follows === lost &&
      one.computer !== input.self &&
      (one.held === null
        ? rank(one.computer) < rank(input.self)
        : newerCopy(one.held, input.held) ||
          (!newerCopy(input.held, one.held) &&
            rank(one.computer) < rank(input.self))),
  )
  if (unable.has(lost) && fellowFirst !== undefined)
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: `${lost}, the lead this computer followed, cannot lead, and ${fellowFirst.computer}, which followed it too, holds a copy at least as new or ranks first, so it leads and this computer follows it.`,
    }
  if (unable.has(lost))
    return {
      kind: "lead",
      at: input.now,
      how: hasQuorum ? "quorum" : "alone",
      why: `${lost}, the lead this computer followed, answers that its store takes no write and it cannot lead, so this computer leads without waiting out the grace.`,
    }
  if (input.handoverPending)
    return {
      kind: "wait",
      retryMillis: HIGHER_RETRY_MILLIS,
      why: "This computer was restored from a backup and none of its former paired computers has taken it in place of the computer it was restored from yet, so it leads no term on the grace; it follows the owner's lead once one pairs with it, and leads only provisionally for a person who uses it meanwhile.",
    }
  const at = input.heardAt + LEAD_UNHEARD_GRACE_MILLIS
  const quorumOnGrace = hasQuorum && copiesKnown && newestHolder === undefined
  return {
    kind: "lead",
    at,
    how: quorumOnGrace ? "quorum" : "alone",
    why:
      lost === input.self
        ? `This computer led its owner's feed before it started or woke, and no lead is in reach since ${new Date(input.heardAt).toISOString()}; it leads in a new term once ${LEAD_UNHEARD_GRACE_MILLIS / 1000} s have passed since then, unless a computer it reaches leads first.`
        : `${lost}, the lead this computer followed, has been unheard since ${new Date(input.heardAt).toISOString()}; this computer leads once it has been unheard for ${LEAD_UNHEARD_GRACE_MILLIS / 1000} s, unless a computer it reaches leads first.`,
  }
}
