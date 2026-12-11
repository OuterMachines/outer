import {
  LeadFeedEntrySchema,
  LeadTaskHolderSchema,
  leadTaskHolderKey,
} from "@outer/gate/contracts/lead"
import {
  leadTaskCarryKey,
  TaskCarryPiecesSchema,
  TaskCarrySchema,
} from "@outer/gate/contracts/task-carry"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm"
import {
  Cause,
  Clock,
  type Context,
  Effect,
  Option,
  Schedule,
  Schema,
} from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadContent } from "#outer/lead/lead-content"
import { leadOwnerOfId } from "#outer/lead/lead-owner-of-id"
import {
  outerLeadCarryContent,
  outerLeadFeed,
  outerLeadObjects,
} from "#outer/lead/lead-schema"

const UPKEEP_EVERY = "5 minutes"
const FIRST_UPKEEP_AFTER = "1 minute"
export const UNNAMED_CARRY_KEPT_MS = 60 * 60_000
const CLOSED_KEPT_MS = 3 * 24 * 60 * 60_000
const CLOSED_CHILD_KEPT_MS = 24 * 60 * 60_000
const HOLDER_HISTORY = 16
const TASKS_AT_ONCE = 512

const decodeCarry = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskCarrySchema),
)
const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeHolder = Schema.decodeUnknownOption(LeadTaskHolderSchema)
const decodeLifecycle = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ lifecycle: Schema.String })),
)
const decodePieces = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskCarryPiecesSchema),
)

export const makeCarryUpkeep = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly content: Context.Service.Shape<typeof LeadContent>
  readonly connections: Context.Service.Shape<typeof LeadConnections>
}) => {
  const { database, content, connections } = input
  const listOf = (ownerId: string, address: string) =>
    Effect.gen(function* () {
      const parts: Array<Uint8Array> = []
      let offset = 0
      for (;;) {
        const answer = yield* content.get(ownerId, { address, offset })
        if (answer.outcome !== "content") return Option.none<Array<string>>()
        parts.push(answer.bytes)
        offset += answer.bytes.byteLength
        if (offset >= answer.size || answer.bytes.byteLength === 0) break
      }
      return Option.map(
        decodePieces(new TextDecoder().decode(Buffer.concat(parts))),
        (list) => [...list.pieces],
      )
    })
  const namedBy = (ownerId: string, tasks: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const named = new Set<string>()
      for (let at = 0; at < tasks.length; at += TASKS_AT_ONCE) {
        const rows = yield* database.db
          .select({ valueJson: outerLeadObjects.valueJson })
          .from(outerLeadObjects)
          .where(
            and(
              eq(outerLeadObjects.owner, ownerId),
              inArray(
                outerLeadObjects.key,
                tasks.slice(at, at + TASKS_AT_ONCE).map(leadTaskCarryKey),
              ),
            ),
          )
          .all()
        for (const row of rows) {
          const carry = decodeCarry(row.valueJson)
          if (Option.isNone(carry)) continue
          if (carry.value.manifest !== null)
            named.add(carry.value.manifest.address)
          if (carry.value.pieces === null) continue
          named.add(carry.value.pieces.address)
          for (const address of Option.getOrElse(
            yield* listOf(ownerId, carry.value.pieces.address),
            () => [],
          ))
            named.add(address)
        }
      }
      return named
    })
  const newestClaimOf = (ownerId: string, taskId: string) =>
    Effect.gen(function* () {
      const rows = yield* database.db
        .select({ entryJson: outerLeadFeed.entryJson })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, ownerId),
            eq(outerLeadFeed.objectKey, leadTaskHolderKey(taskId)),
          ),
        )
        .orderBy(desc(outerLeadFeed.revision))
        .limit(HOLDER_HISTORY)
        .all()
      for (const row of rows) {
        const entry = decodeEntry(row.entryJson)
        if (Option.isNone(entry) || entry.value.item.kind !== "write") continue
        const write = entry.value.item.write
        if (Option.isSome(decodeHolder(write.body.value)))
          return Option.some(write.id)
      }
      return Option.none<string>()
    })
  const leftByItsCloser = (ownerId: string, taskId: string) =>
    Effect.gen(function* () {
      const row = yield* database.db
        .select({ valueJson: outerLeadObjects.valueJson })
        .from(outerLeadObjects)
        .where(
          and(
            eq(outerLeadObjects.owner, ownerId),
            eq(outerLeadObjects.key, leadTaskCarryKey(taskId)),
          ),
        )
        .get()
      const carry =
        row === undefined ? Option.none() : decodeCarry(row.valueJson)
      if (Option.isNone(carry)) return true
      const newest = yield* newestClaimOf(ownerId, taskId)
      return Option.isNone(newest) || carry.value.claim === newest.value
    })
  const isClosed = (settlementJson: string | null) =>
    Option.match(decodeLifecycle(settlementJson ?? ""), {
      onNone: () => false,
      onSome: (found) => found.lifecycle === "terminal",
    })
  const openOf = (taskIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const open = new Set<string>()
      for (let at = 0; at < taskIds.length; at += TASKS_AT_ONCE)
        for (const row of yield* database.db
          .select({
            taskId: taskRows.taskId,
            settlementJson: taskRows.settlementJson,
          })
          .from(taskRows)
          .where(
            inArray(taskRows.taskId, taskIds.slice(at, at + TASKS_AT_ONCE)),
          )
          .all())
          if (!isClosed(row.settlementJson)) open.add(row.taskId)
      return open
    })
  const keptOf = (ownerId: string, tasks: ReadonlyArray<string>, now: number) =>
    Effect.gen(function* () {
      const kept = new Set(tasks)
      const closed: Array<{
        readonly taskId: string
        readonly parentId: string | null
        readonly pastLongest: boolean
      }> = []
      for (let at = 0; at < tasks.length; at += TASKS_AT_ONCE)
        for (const row of yield* database.db
          .select({
            taskId: taskRows.taskId,
            parentId: taskRows.parentId,
            settlementJson: taskRows.settlementJson,
            updatedAt: taskRows.updatedAt,
          })
          .from(taskRows)
          .where(
            and(
              inArray(taskRows.taskId, tasks.slice(at, at + TASKS_AT_ONCE)),
              isNotNull(taskRows.settlementJson),
            ),
          )
          .all())
          if (
            isClosed(row.settlementJson) &&
            !(
              Date.parse(row.updatedAt) +
                (row.parentId === null
                  ? CLOSED_KEPT_MS
                  : CLOSED_CHILD_KEPT_MS) >
              now
            )
          )
            closed.push({
              taskId: row.taskId,
              parentId: row.parentId,
              pastLongest: Date.parse(row.updatedAt) + CLOSED_KEPT_MS <= now,
            })
      const openParents = yield* openOf([
        ...new Set(
          closed.flatMap((task) =>
            task.parentId === null ? [] : [task.parentId],
          ),
        ),
      ])
      for (const { taskId, parentId, pastLongest } of closed)
        if (
          (parentId === null || pastLongest || !openParents.has(parentId)) &&
          (yield* leftByItsCloser(ownerId, taskId))
        )
          kept.delete(taskId)
      return kept
    })
  const upkeepOf = (ownerId: string, task: Option.Option<string>) =>
    Effect.gen(function* () {
      const owner = leadOwnerOfId(ownerId)
      if (Option.isNone(owner) || !(yield* connections.leads(owner.value)))
        return 0
      const now = yield* Clock.currentTimeMillis
      const labels = yield* content.carryLabels(ownerId, task)
      if (labels.length === 0) return 0
      const allLabels = Option.isSome(task)
        ? yield* content.carryLabels(ownerId, Option.none())
        : labels
      const allTasks = [...new Set(allLabels.map((label) => label.task))]
      const kept = yield* keptOf(ownerId, allTasks, now)
      const named = yield* namedBy(
        ownerId,
        allTasks.filter((taskId) => kept.has(taskId)),
      )
      const letGo = [
        ...new Set(
          labels.flatMap((label) =>
            !named.has(label.address) &&
            (!kept.has(label.task) ||
              Date.parse(label.putAt) + UNNAMED_CARRY_KEPT_MS <= now)
              ? [label.address]
              : [],
          ),
        ),
      ]
      if (letGo.length > 0) {
        yield* content.letGoOf(ownerId, letGo, new Date(now).toISOString())
        yield* Effect.logInfo(
          "The lead let go of carried content that no kept Task's newest carry names: a Task closed by the computer that left its newest carry keeps none three days after it closed, or a day after for a child whose parent is closed too, and a child under a parent still open keeps none three days after it closed.",
          {
            code: "carry_content_let_go",
            owner: ownerId,
            pieces: letGo.length,
            settledTasks: allTasks.length - kept.size,
          },
        )
      }
      return letGo.length
    })
  const pass = Effect.gen(function* () {
    const owners = yield* database.db
      .selectDistinct({ owner: outerLeadCarryContent.owner })
      .from(outerLeadCarryContent)
      .all()
    for (const { owner } of owners) yield* upkeepOf(owner, Option.none())
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "The lead could not let go of carried content no open Task names; it tries again on its next pass.",
            { cause },
          ),
    ),
  )
  return { upkeepOf, pass }
}

export const startCarryUpkeep = Effect.gen(function* () {
  const content = yield* Effect.serviceOption(LeadContent)
  if (Option.isNone(content)) return
  const upkeep = makeCarryUpkeep({
    database: yield* SqliteGatewayDatabase,
    content: content.value,
    connections: yield* LeadConnections,
  })
  yield* upkeep.pass.pipe(
    Effect.delay(FIRST_UPKEEP_AFTER),
    Effect.repeat(Schedule.spaced(UPKEEP_EVERY)),
    Effect.forkScoped,
  )
})
