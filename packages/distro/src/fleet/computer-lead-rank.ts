import type {
  ComputerLeadTermReason,
  ComputerLeadTermRef,
} from "@outer/gate/contracts/computer-lead"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import type {
  ComputerLeadOrderValue,
  ComputerLeadTermValue,
} from "#outer/fleet/computer-lead-journal"

export type LeadOrderEntry = {
  readonly entryId: string
  readonly author: string
  readonly value: ComputerLeadOrderValue
}

export type LeadTermEntry = {
  readonly entryId: string
  readonly authoredAt: string
  readonly value: ComputerLeadTermValue
}

export type LeadMember = {
  readonly computerId: string
  readonly addedAt: string
  readonly hosted: boolean
}

type LeadRank = {
  readonly ranked: ReadonlyArray<string>
  readonly chosen: boolean
  readonly revision: number
}

export type LeadTerm = ComputerLeadTermRef & {
  readonly since: string | null
  readonly reason: ComputerLeadTermReason | null
  readonly away: string | null
  readonly orderRevision: number
}

export type LeadOffice =
  | { readonly kind: "acting" }
  | { readonly kind: "following"; readonly lead: string }
  | {
      readonly kind: "take"
      readonly reason: ComputerLeadTermReason
      readonly away: string | null
      readonly term: number
    }

function chosenLeadOrder(orders: ReadonlyArray<LeadOrderEntry>) {
  return orders.reduce<LeadOrderEntry | undefined>(
    (best, next) =>
      best === undefined ||
      next.value.revision > best.value.revision ||
      (next.value.revision === best.value.revision &&
        compareCanonicalText(next.author, best.author) < 0)
        ? next
        : best,
    undefined,
  )
}

function defaultLeadOrder(members: ReadonlyArray<LeadMember>) {
  return members
    .toSorted((left, right) =>
      left.hosted !== right.hosted
        ? left.hosted
          ? -1
          : 1
        : left.addedAt !== right.addedAt
          ? compareCanonicalText(left.addedAt, right.addedAt)
          : compareCanonicalText(left.computerId, right.computerId),
    )
    .map((member) => member.computerId)
}

function standingIn(
  computerId: string,
  successors: ReadonlyMap<string, string>,
): string {
  const seen = new Set<string>()
  let current = computerId
  while (!seen.has(current)) {
    seen.add(current)
    const next = successors.get(current)
    if (next === undefined) return current
    current = next
  }
  return current
}

export function rankComputers(input: {
  readonly members: ReadonlyArray<LeadMember>
  readonly orders: ReadonlyArray<LeadOrderEntry>
  readonly successors: ReadonlyMap<string, string>
}): LeadRank {
  const present = new Set(input.members.map((member) => member.computerId))
  const chosen = chosenLeadOrder(input.orders)
  const listed = [
    ...new Set(
      (chosen?.value.order ?? []).map((computerId) =>
        present.has(computerId)
          ? computerId
          : standingIn(computerId, input.successors),
      ),
    ),
  ].filter((computerId) => present.has(computerId))
  const listedSet = new Set(listed)
  return {
    ranked: [
      ...listed,
      ...defaultLeadOrder(input.members).filter(
        (computerId) => !listedSet.has(computerId),
      ),
    ],
    chosen: chosen !== undefined,
    revision: chosen?.value.revision ?? 0,
  }
}

const rankIndex = (ranked: ReadonlyArray<string>, computerId: string) => {
  const index = ranked.indexOf(computerId)
  return index < 0 ? Number.POSITIVE_INFINITY : index
}

export function currentLeadTerm(input: {
  readonly terms: ReadonlyArray<LeadTermEntry>
  readonly ranked: ReadonlyArray<string>
}): LeadTerm {
  const cited = new Set(
    input.terms.flatMap((term) =>
      term.value.after === null ? [] : [term.value.after],
    ),
  )
  const leaves = input.terms.filter((term) => !cited.has(term.entryId))
  const best = leaves.reduce<LeadTermEntry | undefined>((winner, next) => {
    if (winner === undefined) return next
    const nextRank = rankIndex(input.ranked, next.value.lead)
    const winnerRank = rankIndex(input.ranked, winner.value.lead)
    if (nextRank !== winnerRank) return nextRank < winnerRank ? next : winner
    if (next.value.term !== winner.value.term)
      return next.value.term > winner.value.term ? next : winner
    return compareCanonicalText(next.entryId, winner.entryId) < 0
      ? next
      : winner
  }, undefined)
  if (best === undefined)
    return {
      term: 0,
      lead: input.ranked[0] ?? "",
      entryId: null,
      since: null,
      reason: null,
      away: null,
      orderRevision: 0,
    }
  return {
    term: best.value.term,
    lead: best.value.lead,
    entryId: best.entryId,
    since: best.authoredAt,
    reason: best.value.reason,
    away: best.value.away,
    orderRevision: best.value.orderRevision,
  }
}

export function leadOffice(input: {
  readonly me: string
  readonly ranked: ReadonlyArray<string>
  readonly term: LeadTerm
  readonly revision: number
  readonly heard: (computerId: string) => boolean
  readonly silentEnough: (computerId: string) => boolean
  readonly reported: (computerId: string) => ComputerLeadTermRef | undefined
  readonly ledBefore: boolean
}): LeadOffice {
  const { me, ranked, term } = input
  const members = new Set(ranked)
  const lead = term.lead
  const present = (computerId: string) =>
    computerId === me || input.heard(computerId)
  const heardReports = ranked.flatMap((computerId) => {
    if (computerId === me || !input.heard(computerId)) return []
    const reported = input.reported(computerId)
    return reported === undefined ? [] : [{ computerId, reported }]
  })
  const next =
    Math.max(term.term, ...heardReports.map(({ reported }) => reported.term)) +
    1
  const otherLeads = heardReports.filter(
    ({ reported }) => reported.lead !== me && reported.term >= term.term,
  )
  if (!members.has(me)) return { kind: "following", lead }
  const top = ranked.find(present)
  if (top !== me) {
    if (lead !== me) return { kind: "following", lead }
    const above = top === undefined ? undefined : input.reported(top)
    return above !== undefined && above.lead === top
      ? { kind: "following", lead: top }
      : { kind: "acting" }
  }
  if (lead === me)
    return otherLeads.length === 0
      ? { kind: "acting" }
      : { kind: "take", reason: "returned", away: null, term: next }
  if (!members.has(lead))
    return { kind: "take", reason: "removed", away: lead, term: next }
  if (input.heard(lead)) {
    const reported = input.reported(lead)
    return reported !== undefined &&
      (reported.entryId === term.entryId || reported.lead === lead)
      ? {
          kind: "take",
          reason:
            term.orderRevision < input.revision && !input.ledBefore
              ? "ranked"
              : "returned",
          away: null,
          term: next,
        }
      : { kind: "following", lead }
  }
  const above = ranked.slice(0, rankIndex(ranked, me))
  return above.every((computerId) => input.silentEnough(computerId))
    ? { kind: "take", reason: "away", away: lead, term: next }
    : { kind: "following", lead }
}
