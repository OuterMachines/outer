import {
  COMPUTER_LEAD_PATH,
  type ComputerLeadAnswer,
  type ComputerLeadAsk,
  type ComputerLeadGrant,
  type ComputerLeadOverview,
  ComputerLeadPeerRequestSchema,
  type ComputerLeadPurpose,
  type ComputerLeadSeat,
} from "@outer/gate/contracts/computer-lead"
import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Cause, Clock, Duration, Effect, Option, PubSub, Schema } from "effect"
import {
  ComputerAvailability,
  SEAT_TAKEOVER_SILENCE_MILLIS,
} from "#outer/fleet/computer-availability"
import { computerLeadTermKind } from "#outer/fleet/computer-lead-journal"
import {
  currentLeadTerm,
  type LeadMember,
  leadOffice,
  rankComputers,
} from "#outer/fleet/computer-lead-rank"
import {
  freshLeadReports,
  grantedLeadSeat,
  holdLeadGrants,
  type LeadStanding,
  leadStandingOf,
  recordLeadGrant,
  setLeadStanding,
} from "#outer/fleet/computer-lead-state"
import { askComputer } from "#outer/fleet/computer-peer-request"
import { holderSilence } from "#outer/fleet/unattended-hold"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  answerRunAsksWith,
  askPeerToStartRun,
  type RunAskAnswer,
  type RunAsk,
} from "#outer/fleet/feed-socket"
import { resolveCurrentTaskFleetSeatDecision } from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { eq } from "drizzle-orm"
import {
  announceFleetChange,
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import { Journal } from "#outer/journal/journal"
import { COMPUTERS_SUBJECT } from "#outer/computers/computer-journal"
import {
  type FleetComputers,
  FleetMembership,
} from "#outer/computers/fleet-membership"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"

export const LEAD_ROUND_EVERY_MILLIS = 10_000
const LEAD_FLEET_CHANGES: ReadonlySet<string> = new Set(["paired", "lead"])

const fleetsRead = {
  stale: true,
  byPerson: new Map<string, FleetComputers>(),
}
const LEAD_ASK_TIMEOUT_MILLIS = 10_000

type LeadDecision =
  | { readonly kind: "undecided" }
  | { readonly kind: "lead"; readonly standing: LeadStanding }
  | {
      readonly kind: "follower"
      readonly lead: string
      readonly standing: LeadStanding
    }

export const leadDecisionForPerson = (personId: string) =>
  leadStandingOf(personId).pipe(
    Effect.map((found): LeadDecision => {
      if (Option.isNone(found)) return { kind: "undecided" }
      const standing = found.value
      if (!standing.on)
        return standing.ranked.every((computerId) => computerId === standing.me)
          ? { kind: "lead", standing }
          : { kind: "undecided" }
      const office = standing.office
      if (office.kind === "acting") return { kind: "lead", standing }
      return {
        kind: "follower",
        lead: office.kind === "following" ? office.lead : standing.term.lead,
        standing,
      }
    }),
  )

const membersOf = (fleet: FleetComputers): ReadonlyArray<LeadMember> => {
  const found = new Map<string, LeadMember>()
  for (const [key, peer] of fleet.members) {
    const computerId = peer.identity.computerId
    const own =
      computerId === fleet.firstApprover ? "" : (fleet.addedAt.get(key) ?? "")
    const inherited = fleet.inheritedSince.get(computerId)
    const addedAt =
      inherited !== undefined && compareCanonicalText(inherited, own) < 0
        ? inherited
        : own
    const prior = found.get(computerId)
    if (prior === undefined || addedAt < prior.addedAt)
      found.set(computerId, {
        computerId,
        addedAt,
        hosted: fleet.hosted.has(computerId),
      })
  }
  return [...found.values()]
}

export const leadOverviewOf = (input: {
  readonly fleet: FleetComputers
  readonly standing: Option.Option<LeadStanding>
}): ComputerLeadOverview => {
  const rank = rankComputers({
    members: membersOf(input.fleet),
    orders: input.fleet.leadOrders,
    successors: input.fleet.successors,
  })
  const term = currentLeadTerm({
    terms: input.fleet.leadTerms,
    ranked: rank.ranked,
  })
  const standing = Option.getOrUndefined(input.standing)
  return {
    order: rank.ranked,
    chosen: rank.chosen,
    on: standing?.on ?? false,
    acting: standing?.on === true ? term.lead : (rank.ranked[0] ?? null),
    term: term.term,
    since: term.since,
    reason: term.reason,
    away: term.away,
  }
}

const encodeRequest = Schema.encodeEffect(
  Schema.fromJsonString(ComputerLeadPeerRequestSchema),
)

const ask = (input: {
  readonly person: ContextIdentityRef
  readonly computerId: string
  readonly body: typeof ComputerLeadPeerRequestSchema.Type
}) =>
  Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    return yield* askComputer({
      person: input.person,
      computerId: input.computerId,
      computerName: yield* pairedComputerName(pairings, input.computerId),
      path: COMPUTER_LEAD_PATH,
      body: yield* encodeRequest(input.body),
      request: "computer-lead.request",
      reply: "computer-lead.reply",
      timeout: Duration.millis(LEAD_ASK_TIMEOUT_MILLIS),
    })
  })

const askLeadForSeats = (input: {
  readonly personId: string
  readonly lead: string
  readonly asks: ReadonlyArray<ComputerLeadAsk>
}) =>
  Effect.gen(function* () {
    const reply = yield* ask({
      person: personRef(input.personId),
      computerId: input.lead,
      body: { kind: "ask", personId: input.personId, asks: input.asks },
    })
    const answers: ReadonlyArray<ComputerLeadAnswer> =
      reply.kind === "answers" ? reply.answers : []
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    yield* holdLeadGrants(
      answers.flatMap((answer) =>
        answer.kind === "granted" && answer.grant.taker === me
          ? [answer.grant]
          : [],
      ),
    )
    return answers
  })

export const askLeadForSeat = (input: {
  readonly personId: string
  readonly seat: ComputerLeadSeat
  readonly purpose: ComputerLeadPurpose
}) =>
  Effect.gen(function* () {
    const decision = yield* leadDecisionForPerson(input.personId)
    if (decision.kind !== "follower") return Option.none<ComputerLeadAnswer>()
    const answers = yield* askLeadForSeats({
      personId: input.personId,
      lead: decision.lead,
      asks: [{ seat: input.seat, purpose: input.purpose }],
    })
    return Option.fromNullishOr(answers[0])
  })

export const pushLeadGrants = (input: {
  readonly personId: string
  readonly taker: string
  readonly grants: ReadonlyArray<ComputerLeadGrant>
}) =>
  ask({
    person: personRef(input.personId),
    computerId: input.taker,
    body: { kind: "grants", personId: input.personId, grants: input.grants },
  })

export const leadGrantFor = (input: {
  readonly personId: string
  readonly seat: ComputerLeadSeat
  readonly purpose: ComputerLeadPurpose
  readonly taker: string
}) =>
  Effect.gen(function* () {
    const decision = yield* leadDecisionForPerson(input.personId)
    if (decision.kind !== "lead") return Option.none<ComputerLeadGrant>()
    const prior = yield* grantedLeadSeat(input.seat)
    if (Option.isSome(prior)) return prior
    const term = decision.standing.term
    const grant: ComputerLeadGrant = {
      seat: input.seat,
      purpose: input.purpose,
      taker: input.taker,
      term: { term: term.term, lead: term.lead, entryId: term.entryId },
    }
    yield* recordLeadGrant(grant)
    return Option.some(grant)
  })

export const answerLeadAsks = (input: {
  readonly personId: string
  readonly asker: string
  readonly asks: ReadonlyArray<ComputerLeadAsk>
}) =>
  Effect.gen(function* () {
    const decision = yield* leadDecisionForPerson(input.personId)
    const availability = yield* ComputerAvailability
    const pairings = yield* OuterComputerPairingRepository
    const now = yield* Clock.currentTimeMillis
    const answers: Array<ComputerLeadAnswer> = []
    for (const asked of input.asks) {
      const seat = asked.seat
      if (decision.kind !== "lead") {
        const lead = decision.kind === "undecided" ? null : decision.lead
        answers.push({
          kind: "refused",
          seat,
          message:
            lead === null
              ? "This computer does not decide for the person's computers."
              : `This computer does not lead the person's computers; ${yield* pairedComputerName(pairings, lead)} does.`,
          possibleAt: null,
        })
        continue
      }
      const me = decision.standing.me
      const holderName = yield* pairedComputerName(pairings, seat.holder)
      if (seat.holder === me) {
        answers.push({
          kind: "refused",
          seat,
          message:
            "The lead holds this seat itself, so what waits on it goes to the lead.",
          possibleAt: null,
        })
        continue
      }
      const removed = !decision.standing.ranked.includes(seat.holder)
      if (!removed) {
        const away = (yield* availability.away([seat.holder])).has(seat.holder)
        const { silent, needed } = yield* holderSilence(seat.holder)
        if (!away || silent < needed) {
          answers.push({
            kind: "refused",
            seat,
            message: away
              ? `The lead last heard ${holderName} too recently to move its seat; it moves if ${holderName} stays silent.`
              : `The lead hears ${holderName}, which holds this seat, so it stays there.`,
            possibleAt: away
              ? new Date(now + needed - silent).toISOString()
              : null,
          })
          continue
        }
      }
      const grant = yield* leadGrantFor({
        personId: input.personId,
        seat,
        purpose: asked.purpose,
        taker: input.asker,
      })
      if (Option.isSome(grant))
        answers.push({ kind: "granted", grant: grant.value })
    }
    return answers
  })

export const receiveLeadGrants = (input: {
  readonly personId: string
  readonly from: string
  readonly grants: ReadonlyArray<ComputerLeadGrant>
}) =>
  Effect.gen(function* () {
    const me = (yield* (yield* LocalComputerIdentity).current()).computerId
    const standing = yield* leadStandingOf(input.personId)
    const term = Option.map(standing, (found) => found.term)
    const kept = input.grants.filter(
      (grant) =>
        grant.taker === me &&
        grant.term.lead === input.from &&
        Option.match(term, {
          onNone: () => false,
          onSome: (held) =>
            held.lead === input.from || grant.term.term > held.term,
        }),
    )
    if (kept.length === 0)
      return {
        kind: "refused",
        message:
          "This computer does not follow the computer that sent these grants as its lead.",
      } as const
    yield* holdLeadGrants(kept)
    yield* announceFleetChange(yield* SqliteGatewayDatabase, "lead")
    return { kind: "taken" } as const
  })

const leadRound = Effect.gen(function* () {
  const membership = yield* FleetMembership
  const availability = yield* ComputerAvailability
  const journal = yield* Journal
  const me = (yield* (yield* LocalComputerIdentity).current()).computerId
  let anyOn = false
  let crossesAt: number | null = null
  if (fleetsRead.stale) {
    fleetsRead.stale = false
    fleetsRead.byPerson.clear()
  }
  for (const person of yield* membership.people) {
    const cached = fleetsRead.byPerson.get(person.personId)
    const fleet = cached ?? (yield* membership.computers(person))
    fleetsRead.byPerson.set(person.personId, fleet)
    const members = membersOf(fleet)
    const rank = rankComputers({
      members,
      orders: fleet.leadOrders,
      successors: fleet.successors,
    })
    const term = currentLeadTerm({
      terms: fleet.leadTerms,
      ranked: rank.ranked,
    })
    const others = rank.ranked.filter((computerId) => computerId !== me)
    const on = rank.ranked.includes(me) && others.length > 0
    const heardSet = yield* availability.reachable(others)
    const silence = new Map<string, number>()
    for (const computerId of others)
      silence.set(computerId, yield* availability.silentFor(computerId))
    const looked = yield* Clock.currentTimeMillis
    for (const computerId of others) {
      const silent = silence.get(computerId) ?? 0
      if (!heardSet.has(computerId) && silent < SEAT_TAKEOVER_SILENCE_MILLIS) {
        const at = looked + SEAT_TAKEOVER_SILENCE_MILLIS - silent + 1_000
        crossesAt = crossesAt === null ? at : Math.min(crossesAt, at)
      }
    }
    const reports = yield* freshLeadReports(person.personId)
    const office = on
      ? leadOffice({
          me,
          ranked: rank.ranked,
          term,
          revision: rank.revision,
          heard: (computerId) => heardSet.has(computerId),
          silentEnough: (computerId) =>
            (silence.get(computerId) ?? 0) >= SEAT_TAKEOVER_SILENCE_MILLIS,
          reported: (computerId) => reports.get(computerId)?.lead,
          ledBefore: fleet.leadTerms.some((held) => held.value.lead === me),
        })
      : ({ kind: "following", lead: term.lead } as const)
    const rivals = [...reports].flatMap(([computerId, report]) =>
      computerId !== me &&
      heardSet.has(computerId) &&
      report.lead.lead === computerId
        ? [{ computerId, term: report.lead.term, entryId: report.lead.entryId }]
        : [],
    )
    if (office.kind !== "following" && rivals.length > 0)
      yield* Effect.logWarning(
        "Two of the person's computers both act as their lead; the one ranked first takes a new term above both and the other follows it.",
        {
          office: office.kind,
          term: term.term,
          entryId: term.entryId,
          ranked: rank.ranked,
          rivals,
        },
      )
    if (office.kind === "take") {
      const value = yield* computerLeadTermKind.encode({
        term: office.term,
        lead: me,
        after: term.entryId,
        orderRevision: rank.revision,
        reason: office.reason,
        away: office.away,
      })
      yield* journal.commit({
        owner: person.owner,
        kind: computerLeadTermKind.kind,
        subject: COMPUTERS_SUBJECT,
        idempotencyKey: `lead-term:${office.term}:${me}:${term.entryId ?? "first"}`,
        input: value,
        author: { kind: "runtime", personId: person.personId },
        decide: Effect.succeed([
          {
            kind: computerLeadTermKind,
            value,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
      yield* Effect.logInfo(
        "This computer takes the lead of the person's computers.",
        {
          term: office.term,
          reason: office.reason,
          away: office.away,
          after: term.entryId,
        },
      )
    }
    if (office.kind === "take") fleetsRead.byPerson.delete(person.personId)
    const taken =
      office.kind === "take"
        ? currentLeadTerm({
            terms: (yield* membership.computers(person)).leadTerms,
            ranked: rank.ranked,
          })
        : term
    const standing: LeadStanding = {
      personId: person.personId,
      on,
      me,
      ranked: rank.ranked,
      chosen: rank.chosen,
      revision: rank.revision,
      term: taken,
      office: office.kind === "take" ? { kind: "acting" } : office,
      unheard: others.filter(
        (computerId) =>
          !heardSet.has(computerId) &&
          (silence.get(computerId) ?? 0) >= SEAT_TAKEOVER_SILENCE_MILLIS,
      ),
    }
    const prior = yield* setLeadStanding(person.personId, standing)
    anyOn ||= on
    if (
      prior === undefined ||
      prior.on !== standing.on ||
      prior.term.entryId !== standing.term.entryId ||
      prior.term.lead !== standing.term.lead ||
      prior.office.kind !== standing.office.kind
    ) {
      yield* Effect.logInfo("The person's lead computer changed here.", {
        on: standing.on,
        lead: standing.term.lead,
        term: standing.term.term,
        office: standing.office.kind,
        ranked: standing.ranked,
      })
      yield* announceFleetChange(yield* SqliteGatewayDatabase, "lead")
    }
  }
  return {
    unsettled: false,
    dueAt: anyOn ? crossesAt : null,
  } satisfies FleetRound
})

export function startComputerLead() {
  return Effect.gen(function* () {
    const hub = yield* openFleetChanges(yield* SqliteGatewayDatabase)
    const changes = yield* PubSub.subscribe(hub)
    yield* PubSub.take(changes).pipe(
      Effect.map((change) => {
        if (LEAD_FLEET_CHANGES.has(change)) fleetsRead.stale = true
      }),
      Effect.forever,
      Effect.forkScoped,
    )
    const context = yield* Effect.context<
      | FleetMembership
      | ComputerAvailability
      | SqliteGatewayDatabase
      | Journal
      | LocalComputerIdentity
      | FleetFactRepository
    >()
    yield* answerRunAsksWith(yield* SqliteGatewayDatabase, (ask) =>
      answerRunAsk(ask).pipe(Effect.provide(context)),
    )
    yield* roundsOnChange({
      hub,
      settleMillis: {
        reachability: 500,
        paired: 250,
        lead: 250,
        presence: 2_000,
      },
      atOnce: [],
      localWakes: Effect.succeed(false),
      name: "fleet.computer-lead",
      round: leadRound.pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not work out the person's lead computer yet.",
                Cause.squash(cause),
              ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
        ),
      ),
    }).pipe(Effect.forkScoped)
  })
}

const RUN_ASK_WITHIN_MILLIS = 3_000
const RUN_ACKS_KEPT_MILLIS = 3_600_000

const runAnswersHeard = new Map<string, RunAskAnswer>()

const runsAcked = new Map<
  string,
  ReadonlyArray<{
    readonly holder: string
    readonly run: string
    readonly at: number
  }>
>()

export const runRefusedAsTaken = (input: {
  readonly personId: string
  readonly taskId: string
  readonly run: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const decision = yield* leadDecisionForPerson(input.personId)
    if (decision.kind !== "follower" || decision.lead === decision.standing.me)
      return false
    const answer = yield* askPeerToStartRun(database, {
      peerComputerId: decision.lead,
      taskId: input.taskId,
      run: input.run,
      withinMillis: RUN_ASK_WITHIN_MILLIS,
    })
    const prior = runAnswersHeard.get(input.personId)
    runAnswersHeard.set(input.personId, answer)
    if (prior !== answer && answer !== "granted")
      yield* Effect.logInfo(
        answer === "refused"
          ? "The person's lead computer says another computer holds this Task now, so this computer does not start its scheduled, received or standing run and waits for the record of the take."
          : "The person's lead computer did not answer this computer's ask to start a scheduled, received or standing run of a Task it holds, so this computer starts the run itself as the Task's holder.",
        {
          personId: input.personId,
          taskId: input.taskId,
          run: input.run,
          lead: decision.lead,
          answer,
        },
      )
    return answer === "refused"
  })

const rememberRunAcked = (ask: RunAsk) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    for (const [taskId, acks] of runsAcked) {
      const kept = acks.filter((ack) => now - ack.at <= RUN_ACKS_KEPT_MILLIS)
      if (kept.length === 0) runsAcked.delete(taskId)
      else runsAcked.set(taskId, kept)
    }
    runsAcked.set(ask.taskId, [
      ...(runsAcked.get(ask.taskId) ?? []),
      { holder: ask.asker, run: ask.run, at: now },
    ])
  })

export const runAckedToAnother = (input: {
  readonly taskId: string
  readonly run: string
  readonly me: string
}) =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    (runsAcked.get(input.taskId) ?? []).some(
      (ack) =>
        ack.run === input.run &&
        ack.holder !== input.me &&
        now - ack.at <= RUN_ACKS_KEPT_MILLIS,
    ),
  )

const answerRunAsk = (ask: RunAsk) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({ personId: taskRows.personId, spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(eq(taskRows.taskId, ask.taskId))
      .get()
    if (row !== undefined) {
      const current = yield* Effect.option(
        resolveCurrentTaskFleetSeatDecision(yield* FleetFactRepository, {
          taskId: ask.taskId,
          scope: journalSpaceScope(row.spaceId),
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          inspectLifecycle: true,
        }),
      )
      if (Option.isSome(current)) {
        const seat = current.value.seat
        if (seat.holderComputer.computerId !== ask.asker) return false
        if (
          Option.isSome(
            yield* grantedLeadSeat({
              family: "task",
              objectId: seat.object.objectId,
              spaceId: row.spaceId,
              holder: ask.asker,
            }),
          )
        )
          return false
      }
    }
    yield* rememberRunAcked(ask)
    return true
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logInfo(
            "This computer could not read the seat of a Task a paired computer asked to start a run of, so it does not stand in the way of the run.",
            { taskId: ask.taskId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(true)),
    ),
  )
