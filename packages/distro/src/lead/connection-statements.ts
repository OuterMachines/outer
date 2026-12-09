import {
  LEAD_CONNECTION_KEY_PREFIX,
  LEAD_WRITE_SCHEMA,
  leadConnectionKey,
  LeadConnectionStatementSchema,
  type LeadConnectionStatement,
  type LeadOwner,
  leadOwnerId,
} from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, gte, like, lt } from "drizzle-orm"
import { Clock, Duration, Effect, Option, PubSub, Schema, Stream } from "effect"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const STATEMENT_TRIES = 3
const WENT_AWAY_CONFIRMED_AFTER = Duration.seconds(5)
const HEAL_EVERY = Duration.seconds(1)
const HEAL_AFTER_MILLIS = 3_000

export const writeStatement = (input: {
  readonly owner: LeadOwner
  readonly statement: LeadConnectionStatement
  readonly judged?: string | null
}) =>
  Effect.gen(function* () {
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const author = yield* clients.computer
    const client = clients.of(input.owner)
    const key = leadConnectionKey(input.statement.computer)
    const tries = input.judged === undefined ? STATEMENT_TRIES : 1
    for (let tried = 0; tried < tries; tried += 1) {
      const read =
        input.judged === undefined
          ? yield* client.read({ keys: [key] })
          : undefined
      if (read !== undefined && read.outcome !== "read") return read.outcome
      const write = yield* signer.write({
        schema: LEAD_WRITE_SCHEMA,
        author,
        owner: input.owner,
        key,
        expected:
          read === undefined
            ? (input.judged ?? null)
            : (read.objects[0]?.version ?? null),
        value: input.statement,
        content: [],
        writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
      const answer = yield* client.write({ write })
      if (answer.outcome === "written") return "written" as const
      if (answer.reason !== "version_moved" || input.judged !== undefined)
        return answer.reason
    }
    return "version_moved" as const
  })

type Remembered = {
  readonly lastChange: Map<string, LeadConnectionStatement>
  readonly disagreeSince: Map<string, number>
  readonly healTried: Map<string, number>
  readonly kept: Set<string>
}

const decodeStatement = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadConnectionStatementSchema),
)

export const startConnectionStatements = Effect.gen(function* () {
  const connections = yield* LeadConnections
  const database = yield* SqliteGatewayDatabase
  const members = yield* LeadMembers
  const context = yield* Effect.context<LeadClients | LeadSigner>()
  const changes = yield* connections.presence
  const computerHere = (yield* LeadClients).computer
  const availability = yield* Effect.serviceOption(ComputerAvailability)
  const unreachedHere = (computer: string) =>
    Option.isSome(availability)
      ? Effect.gen(function* () {
          if (
            !(yield* availability.value.unreachedAmong([computer])).has(
              computer,
            )
          )
            return Option.none<number>()
          return Option.some(
            (yield* availability.value.unreachedSince(computer)) ?? 0,
          )
        })
      : Effect.succeed(Option.none<number>())
  const leading = yield* connections.startedLeading
  const membersChanged = yield* PubSub.subscribe(
    yield* recordsChangedHubOf(database),
  )
  const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
  const state = (
    owner: LeadOwner,
    statement: LeadConnectionStatement,
    change: string,
    judged?: string | null,
  ) =>
    writeStatement({
      owner,
      statement,
      ...(judged === undefined ? {} : { judged }),
    }).pipe(
      Effect.flatMap((outcome) =>
        outcome === "written"
          ? Effect.logInfo("The lead recorded a computer's connection to it.", {
              code: "connection_stated",
              computer: statement.computer,
              state: statement.state,
              at: statement.at,
              ...(statement.removal === undefined
                ? {}
                : { removal: statement.removal }),
            })
          : judged !== undefined && outcome === "version_moved"
            ? Effect.logDebug(
                "A newer statement of a computer's connection landed before the lead rewrote the one it judged, so it left the newer one.",
                { computer: statement.computer },
              )
            : Effect.logWarning(
                "The lead could not record a computer's connection; the guard on a Task's holder counts it from the lead's start.",
                { computer: statement.computer, change, outcome },
              ),
      ),
      Effect.provide(context),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The lead could not record a computer's connection; the guard on a Task's holder counts it from the lead's start.",
          { computer: statement.computer, change, cause },
        ),
      ),
    )
  const statementRows = Effect.suspend(() =>
    database.db
      .select({
        owner: outerLeadObjects.owner,
        valueJson: outerLeadObjects.valueJson,
      })
      .from(outerLeadObjects)
      .where(like(outerLeadObjects.key, `${LEAD_CONNECTION_KEY_PREFIX}%`))
      .all(),
  )
  const statementsOf = (ownerId: string) =>
    Effect.suspend(() =>
      database.db
        .select({
          valueJson: outerLeadObjects.valueJson,
          version: outerLeadObjects.version,
        })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, ownerId),
            gte(outerLeadObjects.key, LEAD_CONNECTION_KEY_PREFIX),
            lt(outerLeadObjects.key, `${LEAD_CONNECTION_KEY_PREFIX}\u{10FFFF}`),
          ),
        )
        .all(),
    )
  const remembered = new Map<string, Remembered>()
  const rememberedOf = (ownerId: string) => {
    const known = remembered.get(ownerId)
    if (known !== undefined) return known
    const made: Remembered = {
      lastChange: new Map(),
      disagreeSince: new Map(),
      healTried: new Map(),
      kept: new Set(),
    }
    remembered.set(ownerId, made)
    return made
  }
  const heal = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const self = yield* computerHere
    const led = yield* connections.leadingOwners
    const ledIds = new Set(led.map((owner) => leadOwnerId(owner)))
    for (const ownerId of remembered.keys())
      if (!ledIds.has(ownerId)) remembered.delete(ownerId)
    for (const owner of led) {
      const ownerId = leadOwnerId(owner)
      const statements = new Map<
        string,
        {
          readonly statement: LeadConnectionStatement
          readonly version: string
        }
      >()
      for (const row of yield* statementsOf(ownerId)) {
        const statement = decodeStatement(row.valueJson)
        if (Option.isSome(statement))
          statements.set(statement.value.computer, {
            statement: statement.value,
            version: row.version,
          })
      }
      const { lastChange, disagreeSince, healTried, kept } =
        rememberedOf(ownerId)
      const leadingSince = (yield* connections.standingOf(owner)).since
      const held = new Map(
        (yield* connections.present(owner)).map((one) => [
          one.computer,
          one.since,
        ]),
      )
      for (const computer of new Set([...held.keys(), ...statements.keys()])) {
        if (computer === self) continue
        const want = held.has(computer) ? "connected" : "ended"
        const judged = statements.get(computer)
        const has = judged?.statement.state
        if (has === want || (has === undefined && want === "ended")) {
          disagreeSince.delete(computer)
          continue
        }
        const changed = lastChange.get(computer)
        const heldThisTerm =
          changed !== undefined && Date.parse(changed.at) >= leadingSince
        const unreached =
          want === "ended" && !heldThisTerm
            ? yield* unreachedHere(computer)
            : Option.none<number>()
        if (want === "ended" && !heldThisTerm && Option.isNone(unreached)) {
          disagreeSince.delete(computer)
          if (!kept.has(computer)) {
            kept.add(computer)
            yield* Effect.logInfo(
              "The lead leaves a computer stated connected that it has not held a connection to since it began leading and has not failed to reach itself.",
              { code: "connection_kept_unheld", computer },
            )
          }
          continue
        }
        kept.delete(computer)
        const since = disagreeSince.get(computer) ?? now
        disagreeSince.set(computer, since)
        if (
          now - since < HEAL_AFTER_MILLIS ||
          now - (healTried.get(computer) ?? 0) < HEAL_AFTER_MILLIS
        )
          continue
        healTried.set(computer, now)
        const at =
          held.get(computer) ??
          new Date(
            Math.max(
              leadingSince,
              changed?.state === "ended"
                ? Date.parse(changed.at)
                : Option.getOrElse(unreached, () => since),
            ),
          ).toISOString()
        yield* Effect.logInfo(
          "The lead's statement of a computer's connection disagreed with what it holds, so it writes the statement again.",
          {
            code: "connection_statement_healed",
            computer,
            holds: want,
            stated: has ?? "nothing",
            disagreedForMillis: now - since,
          },
        )
        yield* state(
          owner,
          { computer, state: want, at },
          "healed",
          judged?.version ?? null,
        )
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The lead could not compare its connection statements with what it holds; it tries again in a second.",
        { cause },
      ),
    ),
  )
  const endedAtStart = Effect.gen(function* () {
    const self = yield* computerHere
    const rows = yield* statementRows
    for (const row of rows) {
      const statement = decodeStatement(row.valueJson)
      const owner = leadOwnerOfId(row.owner)
      if (
        Option.isNone(statement) ||
        statement.value.state !== "connected" ||
        statement.value.computer === self ||
        Option.isNone(owner) ||
        !(yield* connections.leads(owner.value))
      )
        continue
      const present = yield* connections.present(owner.value)
      if (present.some((one) => one.computer === statement.value.computer))
        continue
      yield* state(
        owner.value,
        { computer: statement.value.computer, state: "ended", at: startedAt },
        "lead_started",
      )
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "The connections this lead stated before it started could not all be read; a computer that does not come back keeps its old statement.",
        { cause },
      ),
    ),
  )
  const removalsNoted = (only?: string) =>
    Effect.gen(function* () {
      const owners =
        only === undefined
          ? yield* database.db
              .selectDistinct({ owner: outerLeadObjects.owner })
              .from(outerLeadObjects)
              .all()
          : [{ owner: only }]
      for (const row of owners) {
        const owner = leadOwnerOfId(row.owner)
        if (Option.isNone(owner) || !(yield* connections.leads(owner.value)))
          continue
        const present = yield* connections.present(owner.value)
        for (const computer of yield* members.removedComputers(owner.value)) {
          if (present.some((one) => one.computer === computer)) continue
          const held = yield* database.db
            .select({ valueJson: outerLeadObjects.valueJson })
            .from(outerLeadObjects)
            .where(
              and(
                eq(outerLeadObjects.owner, row.owner),
                eq(outerLeadObjects.key, leadConnectionKey(computer)),
              ),
            )
            .get()
          const said = Option.flatMap(
            Option.fromUndefinedOr(held?.valueJson),
            decodeStatement,
          )
          if (Option.isSome(said) && said.value.removal !== undefined) continue
          yield* state(
            owner.value,
            {
              computer,
              state: "ended",
              at: new Date(yield* Clock.currentTimeMillis).toISOString(),
              removal: "noted",
            },
            "removal_noted",
          )
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "The lead could not note the computers the person's members removed; it notes them at the next change of the person's computers.",
          { cause },
        ),
      ),
    )
  yield* endedAtStart.pipe(
    Effect.andThen(removalsNoted()),
    Effect.andThen(
      PubSub.take(changes).pipe(
        Effect.flatMap((change) =>
          Effect.gen(function* () {
            const statement: LeadConnectionStatement = {
              computer: change.computer,
              state: change.change === "began" ? "connected" : "ended",
              at: change.at,
              ...(change.removedTold === true
                ? { removal: "told" as const }
                : {}),
            }
            const ownerId = leadOwnerId(change.owner)
            if (!(yield* connections.leads(change.owner))) {
              remembered.delete(ownerId)
              return
            }
            rememberedOf(ownerId).lastChange.set(change.computer, statement)
            yield* state(change.owner, statement, change.change)
            if (change.change === "ended" && change.removedTold !== true)
              yield* removalsNoted(leadOwnerId(change.owner))
          }),
        ),
        Effect.forever,
      ),
    ),
    afterGatewayStarted,
    Effect.forkScoped,
  )
  const endWentAway = (computer: string, wentAt: string) =>
    Effect.gen(function* () {
      for (const owner of yield* connections.leadingOwners) {
        const present = yield* connections.present(owner)
        if (present.some((one) => one.computer === computer)) continue
        const row = yield* database.db
          .select({ valueJson: outerLeadObjects.valueJson })
          .from(outerLeadObjects)
          .where(
            and(
              eq(outerLeadObjects.owner, leadOwnerId(owner)),
              eq(outerLeadObjects.key, leadConnectionKey(computer)),
            ),
          )
          .get()
        const statement = Option.flatMap(
          Option.fromUndefinedOr(row?.valueJson),
          decodeStatement,
        )
        if (Option.isNone(statement) || statement.value.state !== "connected")
          continue
        yield* state(
          owner,
          { computer, state: "ended", at: wentAt },
          "went_away",
        )
      }
    })
  if (Option.isSome(availability))
    yield* availability.value.wentAway.pipe(
      Stream.runForEach((computer) =>
        Effect.gen(function* () {
          const wentAt = new Date(yield* Clock.currentTimeMillis).toISOString()
          yield* Effect.sleep(WENT_AWAY_CONFIRMED_AFTER)
          if ((yield* availability.value.reachable([computer])).has(computer))
            return
          yield* endWentAway(computer, wentAt)
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Whether a computer that went away is still stated connected here could not be read; it is stated ended when the next lead starts.",
              { computer, cause },
            ),
          ),
          Effect.forkDetach,
        ),
      ),
      afterGatewayStarted,
      Effect.forkScoped,
    )
  yield* Effect.sleep(HEAL_EVERY).pipe(
    Effect.andThen(heal),
    Effect.forever,
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* PubSub.take(membersChanged).pipe(
    Effect.flatMap((batch) =>
      batch.some((change) => change.scope === "computers")
        ? removalsNoted()
        : Effect.void,
    ),
    Effect.forever,
    afterGatewayStarted,
    Effect.forkScoped,
  )
  yield* PubSub.take(leading).pipe(
    Effect.flatMap((owner) => removalsNoted(owner)),
    Effect.forever,
    afterGatewayStarted,
    Effect.forkScoped,
  )
})
