import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, notExists, sql } from "drizzle-orm"
import { Clock, Effect, Option } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { lastPulledAt } from "#outer/fleet/fleet-changes"
import {
  PAIRING_SETTLES_WITHIN_MILLIS,
  pairingSettling,
} from "#outer/computers/pairing-settles"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export const ARRIVAL_WAIT_MILLIS = 20_000
const PULLED_LATELY_MILLIS = 10_000
const ROOTS_ASKED_AT_ONCE = 32

export type ArrivalWait =
  | { readonly kind: "main" }
  | { readonly kind: "space"; readonly spaceId: string }

export type Arriving = {
  readonly computer: string
  readonly roots: ReadonlyArray<string>
  readonly lapsesAt: number
}

function rootsBornWithoutTask(spaceId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({ taskId: outerFleetFacts.recordRef })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, "space"),
          eq(outerFleetFacts.scopeIdentityId, spaceId),
          eq(outerFleetFacts.recordFamily, "task"),
          sql`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.taskId') = json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.space.provisionWitness.declaration.rootId')`,
          notExists(
            database.db
              .select({ taskId: taskRows.taskId })
              .from(taskRows)
              .where(eq(taskRows.taskId, outerFleetFacts.recordRef)),
          ),
        ),
      )
      .limit(ROOTS_ASKED_AT_ONCE)
      .all()
    return [...new Set(rows.map((row) => row.taskId))].sort()
  })
}

const pulledLapsesAt = (key: string, now: number) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return Option.filter(
      Option.map(
        yield* lastPulledAt(database, key),
        (at) => at + PULLED_LATELY_MILLIS,
      ),
      (lapsesAt) => lapsesAt > now,
    )
  })

export function recordsArriving(input: {
  readonly personId: string
  readonly wait: ArrivalWait
  readonly rulesHere: boolean
  readonly rootSeatMissing: boolean
}) {
  return Effect.gen(function* () {
    const pairs =
      (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
        {
          personId: input.personId,
        },
      )).filter((pair) => pair.status === "active" && pair.revokedAt === null)
    const [anyPair] = pairs
    if (anyPair === undefined) return Option.none<Arriving>()
    const now = yield* Clock.currentTimeMillis
    const settling = pairs.filter((pair) =>
      pairingSettling(pair.createdAt, now),
    )
    const settlingLapsesAt = Math.min(
      ...settling.map(
        (pair) => Date.parse(pair.createdAt) + PAIRING_SETTLES_WITHIN_MILLIS,
      ),
    )
    const computer = (settling[0] ?? anyPair).peer.displayName
    const arriving = (roots: ReadonlyArray<string>, lapsesAt: number) =>
      Option.some({ computer, roots, lapsesAt })
    if (input.wait.kind === "main") {
      if (settling.length > 0) return arriving([], settlingLapsesAt)
      return Option.map(
        yield* pulledLapsesAt(`person:${input.personId}`, now),
        (lapsesAt): Arriving => ({ computer, roots: [], lapsesAt }),
      )
    }
    const roots = yield* rootsBornWithoutTask(input.wait.spaceId)
    if (settling.length > 0) return arriving(roots, settlingLapsesAt)
    if (!(roots.length > 0 || !input.rulesHere || input.rootSeatMissing))
      return Option.none<Arriving>()
    return Option.map(
      yield* pulledLapsesAt(`space:${input.wait.spaceId}`, now),
      (lapsesAt): Arriving => ({ computer, roots, lapsesAt }),
    )
  })
}
