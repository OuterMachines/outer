import {
  type FleetFactSyncFrontierRequest,
  FleetFactSyncFrontierRequestSchema,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  sqliteGatewaySchema,
} from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Clock, Effect, Option, Queue, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export type FleetPeerAskedSelection = Pick<
  FleetFactSyncFrontierRequest,
  "ruleId" | "family" | "additionalVersions"
>

type FleetPeerAskedFor = {
  readonly peerComputerId: string
  readonly owner: OwnerPrincipalRef
  readonly recordFamily: string
  readonly authorComputerId: string
}

const ASKED_SELECTIONS_ID = "fleet.peer-asked-selections"
const ASKED_SELECTIONS_VERSION = 1
const ASKED_SELECTIONS_KEPT = 1024

const AskedSelectionSchema = Schema.Struct({
  ruleId: FleetFactSyncFrontierRequestSchema.fields.ruleId,
  family: FleetFactSyncFrontierRequestSchema.fields.family,
  additionalVersions:
    FleetFactSyncFrontierRequestSchema.fields.additionalVersions,
})

const decodeKept = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        selection: AskedSelectionSchema,
      }),
    ),
  ),
)

const askedKey = (asked: FleetPeerAskedFor) =>
  canonicalJson([
    asked.peerComputerId,
    asked.owner,
    asked.recordFamily,
    asked.authorComputerId,
  ])

const keptSelection = (
  selection: FleetPeerAskedSelection,
): FleetPeerAskedSelection => ({
  ruleId: selection.ruleId,
  family: selection.family,
  ...(selection.additionalVersions === undefined
    ? {}
    : { additionalVersions: selection.additionalVersions }),
})

export const makePeerAskedSelections = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  const table = sqliteGatewaySchema.gatewayStateSnapshots
  const held = yield* db
    .select({ data: table.data })
    .from(table)
    .where(eq(table.id, ASKED_SELECTIONS_ID))
    .get()
    .pipe(Effect.orElseSucceed(() => undefined))
  const selections = new Map<string, FleetPeerAskedSelection>(
    Option.match(
      Option.flatMap(Option.fromNullishOr(held), (row) => decodeKept(row.data)),
      {
        onNone: () => [],
        onSome: (kept) =>
          kept.map(
            (entry) => [entry.key, keptSelection(entry.selection)] as const,
          ),
      },
    ),
  )
  const changed = yield* Queue.sliding<void>(1)
  const keep = Effect.gen(function* () {
    const values = {
      version: ASKED_SELECTIONS_VERSION,
      savedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      data: JSON.stringify(
        [...selections].map(([key, selection]) => ({ key, selection })),
      ),
    }
    yield* db
      .insert(table)
      .values({ id: ASKED_SELECTIONS_ID, ...values })
      .onConflictDoUpdate({ target: table.id, set: values })
      .run()
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The record versions another computer last asked for were not kept for the next start; it is asked again then.",
        cause,
      ),
    ),
  )
  yield* Queue.take(changed).pipe(
    Effect.andThen(keep),
    Effect.forever,
    Effect.forkScoped,
  )
  const note = (asked: FleetPeerAskedFor, selection: FleetPeerAskedSelection) =>
    Effect.suspend(() => {
      const key = askedKey(asked)
      const next = keptSelection(selection)
      const prior = selections.get(key)
      selections.delete(key)
      selections.set(key, next)
      for (const oldest of selections.keys()) {
        if (selections.size <= ASKED_SELECTIONS_KEPT) break
        selections.delete(oldest)
      }
      return prior !== undefined && canonicalJson(prior) === canonicalJson(next)
        ? Effect.void
        : Queue.offer(changed, undefined).pipe(Effect.asVoid)
    })
  const get = (asked: FleetPeerAskedFor) =>
    Effect.sync(() => selections.get(askedKey(asked)))
  return { note, get }
})
