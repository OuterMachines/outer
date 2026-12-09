import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNotNull, max, sql } from "drizzle-orm"
import { Effect, Option } from "effect"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { outerRecords, recordEntryValuePath } from "#outer/lead/records-schema"
import {
  type AddressedStopSaw,
  relayedTurnCommandId,
} from "#outer/task/core/addressed-command-kinds"
import {
  commandEntries,
  decodeAddressed,
} from "#outer/task/core/addressed-commands"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"

const turnValue = (path: `$.${string}`) =>
  sql<
    string | null
  >`json_extract(${outerRecords.recordJson}, ${recordEntryValuePath(path)})`

const taskTurnRecords = (input: {
  readonly spaceId: string
  readonly taskId: string
}) =>
  and(
    eq(outerRecords.scopeKind, "space"),
    eq(outerRecords.scopeIdentityId, input.spaceId),
    eq(outerRecords.recordFamily, "conversation"),
    inArray(outerRecords.recordSchemaVersion, [
      ...conversationTurnKind.recordSchemaVersions,
    ]),
    eq(outerRecords.recordRef, input.taskId),
  )

export const stopSawPlace = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly computerId: string
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const newest = yield* database.db
      .select({ revision: outerRecords.revision, chain: outerLeadFeed.chain })
      .from(outerRecords)
      .leftJoin(
        outerLeadFeed,
        and(
          eq(outerLeadFeed.owner, outerRecords.owner),
          eq(outerLeadFeed.revision, outerRecords.revision),
        ),
      )
      .where(and(taskTurnRecords(input), isNotNull(outerRecords.revision)))
      .orderBy(desc(outerRecords.revision))
      .limit(1)
      .get()
    const own = yield* database.db
      .select({ sequence: max(outerRecords.logSequence) })
      .from(outerRecords)
      .where(
        and(
          taskTurnRecords(input),
          eq(outerRecords.authorComputerId, input.computerId),
        ),
      )
      .get()
    return {
      turnPlace:
        newest?.revision === null ||
        newest?.revision === undefined ||
        newest.chain === null
          ? null
          : { revision: newest.revision, chain: newest.chain },
      logHead: own?.sequence ?? 0,
    }
  })

const sawPlaceHeld = (input: UnseenInput) =>
  Effect.gen(function* () {
    const place = input.saw.turnPlace
    if (place === null) return true
    const database = yield* SqliteGatewayDatabase
    const held = yield* database.db
      .select({ chain: outerLeadFeed.chain })
      .from(outerRecords)
      .innerJoin(
        outerLeadFeed,
        and(
          eq(outerLeadFeed.owner, outerRecords.owner),
          eq(outerLeadFeed.revision, place.revision),
        ),
      )
      .where(taskTurnRecords(input))
      .limit(1)
      .get()
    return held?.chain === place.chain
  })

const waitingTurnIds = (input: {
  readonly spaceId: string
  readonly taskId: string
  readonly waiting: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const waiting = new Set(input.waiting)
    const turnIds = new Set<string>()
    if (waiting.size === 0) return turnIds
    const { addressed } = yield* commandEntries(input)
    for (const entry of addressed) {
      const value = decodeAddressed(entry.value)
      if (Option.isNone(value) || !waiting.has(value.value.commandId)) continue
      const commandKey = relayedTurnCommandId(value.value)
      if (commandKey !== undefined)
        turnIds.add(
          yield* taskSteeringTurnId({ taskId: input.taskId, commandKey }),
        )
    }
    return turnIds
  })

type UnseenInput = {
  readonly spaceId: string
  readonly taskId: string
  readonly attemptId: string
  readonly saw: AddressedStopSaw
  readonly senderComputerId: string
}

type UnseenSince = {
  readonly laterTurns: ReadonlyArray<string>
  readonly unseen: number
}

const attemptsAfterSaw = (input: UnseenInput) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const attempts = yield* database.db
      .select({
        attemptId: executionAttempts.attemptId,
        number: executionAttempts.number,
      })
      .from(executionAttempts)
      .where(eq(executionAttempts.taskId, input.taskId))
      .all()
    const numberOf = (attemptId: string) =>
      attempts.find((attempt) => attempt.attemptId === attemptId)?.number
    const judged = numberOf(input.attemptId)
    const saw = input.saw.attemptId === null ? 0 : numberOf(input.saw.attemptId)
    if (judged === undefined || saw === undefined)
      return Option.none<ReadonlyArray<string>>()
    return Option.some(
      attempts
        .filter(({ number }) => number > saw && number <= judged)
        .map(({ attemptId }) => attemptId),
    )
  })

const unseenInputs = (input: UnseenInput) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const after = yield* attemptsAfterSaw(input)
    if (Option.isNone(after)) return Option.none<UnseenSince>()
    const consumed =
      after.value.length === 0
        ? []
        : yield* database.db
            .select({ kind: executionInputs.kind, ref: executionInputs.ref })
            .from(executionInputs)
            .where(inArray(executionInputs.attemptId, after.value))
            .all()
    const waiting = yield* waitingTurnIds({
      spaceId: input.spaceId,
      taskId: input.taskId,
      waiting: input.saw.turns,
    })
    const turns = consumed
      .filter(({ kind, ref }) => kind === "turn" && !waiting.has(ref))
      .map(({ ref }) => ref)
    const records =
      turns.length === 0
        ? []
        : yield* database.db
            .select({
              turnId: turnValue("$.turnId"),
              from: turnValue("$.frame.origin.from.kind"),
              revision: outerRecords.revision,
              state: outerRecords.state,
              author: outerRecords.authorComputerId,
              sequence: outerRecords.logSequence,
            })
            .from(outerRecords)
            .where(
              and(
                taskTurnRecords(input),
                inArray(turnValue("$.turnId"), turns),
              ),
            )
            .all()
    const knew = input.saw.turnPlace?.revision ?? null
    const turnIdsOf = (kept: typeof records) =>
      new Set(kept.flatMap(({ turnId }) => (turnId === null ? [] : [turnId])))
    const seen = turnIdsOf(
      records.filter(
        (record) =>
          (knew !== null &&
            record.revision !== null &&
            record.revision <= knew) ||
          (record.author === input.senderComputerId &&
            record.sequence <= input.saw.logHead),
      ),
    )
    const fromPeople = turnIdsOf(
      records.filter(
        (record) =>
          record.state !== "set_aside" &&
          (record.from === "person" || record.from === "channel"),
      ),
    )
    return Option.some<UnseenSince>({
      laterTurns: turns.filter(
        (turnId) => fromPeople.has(turnId) && !seen.has(turnId),
      ),
      unseen: consumed.filter(
        ({ kind, ref }) =>
          kind !== "turn" || (!waiting.has(ref) && !seen.has(ref)),
      ).length,
    })
  })

export type LaterWork = "none" | "later" | "history_differs"

const laterOf = (
  since: Option.Option<UnseenSince>,
  settles: boolean,
): LaterWork =>
  Option.match(since, {
    onNone: () => "later",
    onSome: ({ unseen, laterTurns }) =>
      (settles ? unseen > 0 : laterTurns.length > 0) ? "later" : "none",
  })

export const laterWorkSinceSaw = (
  input: UnseenInput & { readonly settles: boolean },
) =>
  sawPlaceHeld(input).pipe(
    Effect.flatMap((held) =>
      held
        ? unseenInputs(input).pipe(
            Effect.map((since) => laterOf(since, input.settles)),
          )
        : Effect.succeed<LaterWork>("history_differs"),
    ),
  )
