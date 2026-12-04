import type {
  ComputerLeadGrant,
  ComputerLeadReport,
  ComputerLeadSeat,
} from "@outer/gate/contracts/computer-lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option } from "effect"
import type { LeadOffice, LeadTerm } from "#outer/fleet/computer-lead-rank"
import { announceFleetChange } from "#outer/fleet/fleet-changes"

const LEAD_REPORT_FRESH_MILLIS = 90_000
export const LEAD_GRANT_LIVE_MILLIS = 120_000

export type LeadStanding = {
  readonly personId: string
  readonly on: boolean
  readonly me: string
  readonly ranked: ReadonlyArray<string>
  readonly chosen: boolean
  readonly revision: number
  readonly term: LeadTerm
  readonly office: LeadOffice
  readonly unheard: ReadonlyArray<string>
}

type HeldReport = { readonly report: ComputerLeadReport; readonly at: number }
type HeldGrant = { readonly grant: ComputerLeadGrant; readonly at: number }

const state = {
  reports: new Map<string, Map<string, HeldReport>>(),
  standings: new Map<string, LeadStanding>(),
  held: new Map<string, HeldGrant>(),
  granted: new Map<string, HeldGrant>(),
}

const leadSeatKey = (seat: {
  readonly family: string
  readonly objectId: string
}) => `${seat.family}\u0000${seat.objectId}`

export const leadStandingOf = (personId: string) =>
  Effect.sync(() => Option.fromNullishOr(state.standings.get(personId)))

export const setLeadStanding = (personId: string, standing: LeadStanding) =>
  Effect.sync(() => {
    const prior = state.standings.get(personId)
    state.standings.set(personId, standing)
    return prior
  })

export const leadReportOf = (personId: string) =>
  Effect.sync(() =>
    Option.map(
      Option.filter(
        Option.fromNullishOr(state.standings.get(personId)),
        (standing) => standing.on && standing.term.lead !== "",
      ),
      (standing): ComputerLeadReport => ({
        lead: {
          term: standing.term.term,
          lead: standing.term.lead,
          entryId: standing.term.entryId,
        },
        unheard: standing.unheard,
        cutOff: false,
      }),
    ),
  )

export const leadReportFor = (pair: {
  readonly personId: string
  readonly peer: { readonly computerId: string }
}) =>
  leadReportOf(pair.personId).pipe(
    Effect.map((report) =>
      Option.match(report, {
        onNone: () => ({}),
        onSome: (lead) => ({ lead }),
      }),
    ),
  )

export const heardLeadReport = (
  personId: string,
  computerId: string,
  report: ComputerLeadReport,
) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    const reports = state.reports.get(personId) ?? new Map<string, HeldReport>()
    const prior = reports.get(computerId)
    reports.set(computerId, { report, at })
    state.reports.set(personId, reports)
    if (
      prior !== undefined &&
      at - prior.at <= LEAD_REPORT_FRESH_MILLIS &&
      JSON.stringify(prior.report) === JSON.stringify(report)
    )
      return
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isSome(database))
      yield* announceFleetChange(database.value, "presence")
  })

export const freshLeadReports = (personId: string) =>
  Clock.currentTimeMillis.pipe(
    Effect.map(
      (now) =>
        new Map(
          [...(state.reports.get(personId) ?? new Map<string, HeldReport>())]
            .filter(([, held]) => now - held.at <= LEAD_REPORT_FRESH_MILLIS)
            .map(([computerId, held]) => [computerId, held.report] as const),
        ),
    ),
  )

const live = (held: HeldGrant | undefined, now: number) =>
  held !== undefined && now - held.at <= LEAD_GRANT_LIVE_MILLIS

export const holdLeadGrants = (grants: ReadonlyArray<ComputerLeadGrant>) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      for (const grant of grants)
        state.held.set(leadSeatKey(grant.seat), { grant, at })
    }),
  )

export const heldLeadGrant = (seat: {
  readonly family: string
  readonly objectId: string
  readonly holder: string
}) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const key = leadSeatKey(seat)
      const held = state.held.get(key)
      if (!live(held, now)) {
        state.held.delete(key)
        return Option.none<ComputerLeadGrant>()
      }
      return held !== undefined && held.grant.seat.holder === seat.holder
        ? Option.some(held.grant)
        : Option.none<ComputerLeadGrant>()
    }),
  )

export const heldLeadGrants = Clock.currentTimeMillis.pipe(
  Effect.map((now) => {
    for (const [key, held] of state.held)
      if (!live(held, now)) state.held.delete(key)
    return [...state.held.values()].map((held) => held.grant)
  }),
)

export const grantedLeadSeat = (seat: ComputerLeadSeat) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const key = leadSeatKey(seat)
      const held = state.granted.get(key)
      if (
        held === undefined ||
        !live(held, now) ||
        held.grant.seat.holder !== seat.holder
      ) {
        state.granted.delete(key)
        return Option.none<ComputerLeadGrant>()
      }
      return Option.some(held.grant)
    }),
  )

export const recordLeadGrant = (grant: ComputerLeadGrant) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      state.granted.set(leadSeatKey(grant.seat), { grant, at })
    }),
  )
