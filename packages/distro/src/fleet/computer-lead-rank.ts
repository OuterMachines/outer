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
