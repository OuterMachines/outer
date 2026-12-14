import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  SPACE_THREAD_RUNNING_LINES_MOST,
  SPACE_THREAD_STARTED_BLOCK_TASKS,
  type SpaceThreadStartedBoundary,
  type SpaceThreadTaskGroupKey,
} from "@outer/gate/contracts/space-thread"
import type { TaskRecord, TaskStatus } from "@outer/gate/contracts/task"
import { TASK_CALL_KEY } from "@outer/gate/contracts/task-transcript"
import { and, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { messageSentKind } from "#outer/conversation/conversation-kinds"
import {
  outerAdmissionReceipts,
  outerAuthoringAddresses,
} from "#outer/database/authoring-admission-schema"
import { executionDependencies } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { taskWaitingMerges } from "#outer/folders/task-merge-schema"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"

const voiceRowAt = sql<string>`CASE WHEN json_extract(${taskRows.settlementJson}, '$.lifecycle') = 'terminal' AND json_type(${taskRows.settlementJson}, '$.terminalOutcome') = 'object' THEN json_extract(${taskRows.settlementJson}, '$.recordedAt') ELSE ${taskRows.updatedAt} END`

const voiceRowKey = sql<string>`'settlement:' || ${taskRows.taskId}`

const startedHere = (rootId: string) =>
  sql`NOT EXISTS (SELECT 1 FROM json_each(${taskRows.definitionJson}, '$.lineage') AS started_edge WHERE json_extract(started_edge.value, '$.relation') = 'started_from' AND json_extract(started_edge.value, '$.rootRef.taskId') <> ${rootId})`

const childrenOf = (rootId: string) =>
  and(
    eq(taskRows.parentId, rootId),
    eq(taskRows.rootId, rootId),
    startedHere(rootId),
  )

export type VoiceRowPlace = { readonly at: string; readonly rowId: string }

export function windowCandidates(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootIds: ReadonlyArray<string>
  readonly scopeRootId: string | null
  readonly before: VoiceRowPlace | undefined
  readonly limit: number
}) {
  const replies = or(
    sql`EXISTS (SELECT 1 FROM ${outerAuthoringAddresses} WHERE ${outerAuthoringAddresses.taskId} = ${taskRows.taskId})`,
    and(
      sql`EXISTS (SELECT 1 FROM ${outerRecords} WHERE ${outerRecords.scopeKind} = 'space' AND ${outerRecords.scopeIdentityId} = ${taskRows.spaceId} AND ${outerRecords.recordFamily} = 'conversation' AND ${outerRecords.recordRef} = ${taskRows.taskId} AND ${inArray(outerRecords.recordSchemaVersion, [...messageSentKind.recordSchemaVersions])} AND ${recordTakesEffect})`,
      or(
        sql`json_type(${taskRows.definitionJson}, '$.returnTo') IS NOT NULL`,
        sql`EXISTS (SELECT 1 FROM ${outerAdmissionReceipts} WHERE ${outerAdmissionReceipts.dedicatedTaskId} = ${taskRows.taskId} AND ${outerAdmissionReceipts.sourceAddressId} IS NOT NULL)`,
      ),
    ),
  )
  const shown: SQL | undefined =
    input.scopeRootId === null
      ? replies
      : or(eq(taskRows.rootId, input.scopeRootId), replies)
  const before =
    input.before === undefined
      ? undefined
      : sql`(${voiceRowAt} < ${input.before.at} OR (${voiceRowAt} = ${input.before.at} AND ${voiceRowKey} < ${input.before.rowId}))`
  return input.rootIds.length === 0
    ? Effect.succeed([])
    : input.database.db
        .select({ taskId: taskRows.taskId, at: voiceRowAt })
        .from(taskRows)
        .where(and(inArray(taskRows.rootId, [...input.rootIds]), shown, before))
        .orderBy(desc(voiceRowAt), desc(voiceRowKey))
        .limit(input.limit)
        .all()
}

export function voiceRowPlaceOfTask(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
}) {
  return input.database.db
    .select({ at: voiceRowAt })
    .from(taskRows)
    .where(eq(taskRows.taskId, input.taskId))
    .get()
}

export function startedChildren(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly limit: number
}) {
  return Effect.gen(function* () {
    const newest = yield* input.database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(childrenOf(input.rootId))
      .orderBy(desc(taskRows.createdAt), desc(taskRows.taskId))
      .limit(input.limit)
      .all()
    const counted = yield* input.database.db
      .select({ count: sql<number>`count(*)` })
      .from(taskRows)
      .where(childrenOf(input.rootId))
      .get()
    return {
      newest: newest.map((row) => row.taskId),
      total: counted?.count ?? 0,
    }
  })
}

const indexedColumns = {
  taskId: taskRows.taskId,
  title: taskRows.title,
  spaceId: taskRows.spaceId,
  status: taskRows.status,
  standing: taskRows.standing,
  createdAt: taskRows.createdAt,
  updatedAt: taskRows.updatedAt,
  statusLine: sql<
    string | null
  >`json_extract(${taskRows.definitionJson}, '$.statusLine')`,
  executorKind: sql<
    string | null
  >`json_extract(${taskRows.definitionJson}, '$.executor.kind')`,
  executorPerson: sql<
    string | null
  >`json_extract(${taskRows.definitionJson}, '$.executor.person.contextIdentityId')`,
  scheduled: sql<number>`EXISTS (SELECT 1 FROM json_each(${taskRows.definitionJson}, '$.triggers') AS schedule_trigger WHERE json_extract(schedule_trigger.value, '$.source.kind') = 'schedule')`,
  mergeWaits: sql<number>`EXISTS (SELECT 1 FROM json_each(${taskRows.definitionJson}, '$.landing') AS landing_note WHERE json_extract(landing_note.value, '$.kind') = 'merge_waiting' AND coalesce(json_extract(landing_note.value, '$.inHead'), 0) <> 1)`,
  merging: sql<number>`EXISTS (SELECT 1 FROM ${taskWaitingMerges} WHERE ${taskWaitingMerges.taskId} = ${taskRows.taskId})`,
}

type IndexedRow = {
  readonly taskId: string
  readonly title: string | null
  readonly spaceId: string
  readonly status: string
  readonly standing: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly statusLine: string | null
  readonly executorKind: string | null
  readonly executorPerson: string | null
  readonly scheduled: number
  readonly mergeWaits: number
  readonly merging: number
}

function storedVoiceStatus(row: {
  readonly status: string
  readonly standing: boolean
  readonly mergeWaits: number
  readonly merging: number
}): TaskStatus {
  const merging = row.merging === 1 || row.mergeWaits === 1
  switch (row.status) {
    case "succeeded":
      return "settled"
    case "failed":
      return "failed"
    case "canceled":
      return "canceled"
    case "running":
      return "running"
    case "finishing":
      return "finishing"
    case "watching":
      return "watching"
    case "stopped":
    case "crashed":
      return "stopped"
    case "done":
      return merging ? "finishing" : "done"
    default:
      return row.standing && merging ? "finishing" : "waiting"
  }
}

const finishedStatus = (status: TaskStatus) =>
  status === "settled" || status === "failed" || status === "canceled"

export type IndexMember = {
  readonly taskId: string
  readonly latestTaskId: string
  readonly title: string | undefined
  readonly kind: "child" | "dependency" | "routine"
  readonly status: TaskStatus
  readonly group: SpaceThreadTaskGroupKey
  readonly orderAt: string
  readonly startedAt: string
  readonly statusLine: string | undefined
}

type ContinuationRow = IndexedRow & { readonly continues: string }

export function resolveContinuationChains(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly headIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const unique = [...new Set(input.headIds)]
    const chainIdsByHead = new Map<string, Array<string>>(
      unique.map((head) => [head, [head]]),
    )
    const latestByHead = new Map<string, IndexedRow>()
    if (unique.length === 0) return { chainIdsByHead, latestByHead }
    const headOf = new Map<string, string>(unique.map((head) => [head, head]))
    let frontier: ReadonlyArray<string> = unique
    while (frontier.length > 0) {
      const rows: ReadonlyArray<ContinuationRow> = yield* input.database.db
        .select({
          ...indexedColumns,
          continues: sql<string>`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId')`,
        })
        .from(taskRows)
        .where(
          and(
            eq(taskRows.taskId, taskRows.rootId),
            inArray(
              sql`json_extract(${taskRows.forkTurnsJson}, '$.fromTaskId')`,
              [...frontier],
            ),
            sql`json_extract(${taskRows.definitionJson}, '$.metadata.createdBy') IS NULL`,
          ),
        )
        .orderBy(taskRows.createdAt, taskRows.taskId)
        .all()
      const next: Array<string> = []
      for (const row of rows) {
        const head = headOf.get(row.continues)
        if (head === undefined || headOf.has(row.taskId)) continue
        headOf.set(row.taskId, head)
        chainIdsByHead.get(head)?.push(row.taskId)
        latestByHead.set(head, row)
        next.push(row.taskId)
      }
      frontier = next
    }
    return { chainIdsByHead, latestByHead }
  })
}

export const TASK_GROUP_ORDER: ReadonlyArray<SpaceThreadTaskGroupKey> = [
  "waiting-on-you",
  "working",
  "scheduled",
  "idle",
  "completed",
]

const ROUTINE_RUNS_SHOWN = 20

export function indexMembers(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly scopeRootId: string
  readonly ownSpaceId: string
  readonly rootIds: ReadonlyArray<string>
  readonly viewerId: string | null
  readonly asked: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const { db } = input.database
    const children = yield* db
      .select(indexedColumns)
      .from(taskRows)
      .where(
        and(
          eq(taskRows.parentId, input.scopeRootId),
          eq(taskRows.rootId, input.scopeRootId),
        ),
      )
      .all()
    const detachedBelow = yield* db
      .select(indexedColumns)
      .from(taskRows)
      .where(
        and(
          eq(taskRows.rootId, input.scopeRootId),
          eq(taskRows.detached, true),
          ne(taskRows.taskId, input.scopeRootId),
        ),
      )
      .all()
    const keptStartedHere = yield* db
      .select(indexedColumns)
      .from(taskRows)
      .where(
        and(
          eq(taskRows.spaceId, input.ownSpaceId),
          eq(taskRows.standing, true),
          eq(taskRows.rootId, taskRows.taskId),
          sql`EXISTS (SELECT 1 FROM json_each(${taskRows.definitionJson}, '$.lineage') AS started_edge WHERE json_extract(started_edge.value, '$.relation') = 'started_from' AND json_extract(started_edge.value, '$.rootRef.taskId') = ${input.scopeRootId})`,
        ),
      )
      .all()
    const dependencies = yield* db
      .select(indexedColumns)
      .from(executionDependencies)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, executionDependencies.sourceTaskId),
      )
      .where(eq(executionDependencies.dependentTaskId, input.scopeRootId))
      .all()
    const routines = db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.spaceId, input.ownSpaceId),
          eq(taskRows.standing, true),
          ne(taskRows.taskId, input.scopeRootId),
        ),
      )
    const routineRuns =
      input.rootIds.length === 0
        ? []
        : yield* db
            .select(indexedColumns)
            .from(taskRows)
            .where(
              and(
                eq(taskRows.spaceId, input.ownSpaceId),
                inArray(taskRows.rootId, [...input.rootIds]),
                inArray(taskRows.parentId, routines),
              ),
            )
            .orderBy(desc(taskRows.updatedAt))
            .limit(ROUTINE_RUNS_SHOWN)
            .all()
    const chatThreads = new Set(routineRuns.map((row) => row.taskId))
    const candidates = new Map<
      string,
      { readonly row: IndexedRow; readonly kind: IndexMember["kind"] }
    >()
    const collect = (row: IndexedRow, kind: IndexMember["kind"]) => {
      if (!candidates.has(row.taskId)) candidates.set(row.taskId, { row, kind })
    }
    for (const row of children) collect(row, "child")
    for (const row of detachedBelow) collect(row, "child")
    for (const row of keptStartedHere) collect(row, "child")
    for (const row of dependencies) collect(row, "dependency")
    for (const row of routineRuns) collect(row, "routine")
    const chains = yield* resolveContinuationChains({
      database: input.database,
      headIds: [...candidates.keys()],
    })
    const members = new Map<string, IndexMember>()
    for (const { row, kind } of candidates.values()) {
      const latest = chains.latestByHead.get(row.taskId) ?? row
      const chainIds = chains.chainIdsByHead.get(row.taskId) ?? [row.taskId]
      const reopened = latest.taskId !== row.taskId
      const status = storedVoiceStatus(latest)
      const finished = finishedStatus(status)
      const working =
        status === "running" || status === "finishing" || status === "watching"
      const waitingOnYou =
        !finished &&
        latest.executorKind === "person" &&
        input.viewerId !== null &&
        latest.executorPerson === input.viewerId
      const chatThread = !reopened && chatThreads.has(row.taskId)
      const asked = chainIds.some((taskId) => input.asked.has(taskId))
      const answered = chatThread && !working && !waitingOnYou && !asked
      const waiting = waitingOnYou || asked || status === "done"
      const scheduled =
        !waiting && latest.standing && !finished && latest.scheduled === 1
      const group: SpaceThreadTaskGroupKey =
        finished || answered
          ? "completed"
          : waiting
            ? "waiting-on-you"
            : scheduled
              ? "scheduled"
              : working
                ? "working"
                : "idle"
      const orderAt =
        latest.updatedAt > row.updatedAt ? latest.updatedAt : row.updatedAt
      const statusLine = latest.statusLine?.trim()
      members.set(row.taskId, {
        taskId: row.taskId,
        latestTaskId: latest.taskId,
        title: row.title ?? latest.title ?? undefined,
        kind,
        status,
        group,
        orderAt,
        startedAt: row.createdAt,
        statusLine:
          statusLine === undefined || statusLine === ""
            ? undefined
            : statusLine,
      })
    }
    return [...members.values()]
  })
}

export function compareIndexMembers(left: IndexMember, right: IndexMember) {
  return (
    right.orderAt.localeCompare(left.orderAt) ||
    left.taskId.localeCompare(right.taskId)
  )
}

export function descendantsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootIds: ReadonlyArray<string>
  readonly taskIds: ReadonlyArray<string>
  readonly most: number
}) {
  return Effect.gen(function* () {
    if (input.taskIds.length === 0 || input.rootIds.length === 0) return []
    const found: Array<{ taskId: string; parentId: string | null }> = []
    const seen = new Set<string>()
    const opened = yield* input.database.db
      .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
      .from(taskRows)
      .where(
        and(
          inArray(taskRows.taskId, [...input.taskIds]),
          inArray(taskRows.rootId, [...input.rootIds]),
        ),
      )
      .all()
    let frontier = opened.map((row) => row.taskId)
    for (const row of opened) {
      seen.add(row.taskId)
      found.push(row)
    }
    while (frontier.length > 0 && found.length < input.most) {
      const below = yield* input.database.db
        .select({ taskId: taskRows.taskId, parentId: taskRows.parentId })
        .from(taskRows)
        .where(inArray(taskRows.parentId, frontier))
        .orderBy(taskRows.createdAt, taskRows.taskId)
        .limit(input.most - found.length)
        .all()
      frontier = []
      for (const row of below) {
        if (seen.has(row.taskId)) continue
        seen.add(row.taskId)
        found.push(row)
        frontier.push(row.taskId)
      }
    }
    return found
  })
}

export function mentionedOf(input: {
  readonly members: ReadonlyArray<IndexMember>
  readonly labelOf: (member: IndexMember) => string
  readonly query: string
  readonly most: number
}) {
  const needle = input.query.trimStart().toLocaleLowerCase()
  const titles = new Map<string, number>()
  for (const member of input.members)
    if (member.title !== undefined)
      titles.set(member.title, (titles.get(member.title) ?? 0) + 1)
  const ordered = TASK_GROUP_ORDER.flatMap((key) =>
    input.members
      .filter((member) => member.group === key)
      .toSorted(compareIndexMembers),
  )
  return ordered
    .flatMap((member) => {
      const label = input.labelOf(member).toLocaleLowerCase()
      const at = label.indexOf(needle)
      return at < 0
        ? []
        : [{ member, rank: label === needle ? 0 : at === 0 ? 1 : 2 }]
    })
    .toSorted((left, right) => left.rank - right.rank)
    .slice(0, input.most)
    .map(({ member }) => ({
      taskId: member.taskId,
      duplicate:
        member.title !== undefined && (titles.get(member.title) ?? 0) > 1,
    }))
}

export function runningOf(members: ReadonlyArray<IndexMember>) {
  const running = members
    .filter((member) => member.status === "running")
    .toSorted(
      (left, right) =>
        left.startedAt.localeCompare(right.startedAt) ||
        left.taskId.localeCompare(right.taskId),
    )
  const statusLines = [
    ...new Set(
      running.flatMap((member) =>
        member.statusLine === undefined ? [] : [member.statusLine],
      ),
    ),
  ].slice(0, SPACE_THREAD_RUNNING_LINES_MOST)
  return { count: running.length, statusLines }
}

export type StartedEntry = {
  readonly taskId: string
  readonly sentAt: string
  readonly id: string
  readonly status: TaskStatus
  readonly call: boolean
}

const CallTaskMetadataSchema = Schema.Struct({
  [TASK_CALL_KEY]: Schema.Literal(true),
})
const decodeCallTaskMetadata = Schema.decodeUnknownOption(
  CallTaskMetadataSchema,
)
const decodeCallTaskMetadataJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(CallTaskMetadataSchema),
)

export const isCallTask = (task: Pick<TaskRecord, "metadata">) =>
  Option.isSome(decodeCallTaskMetadata(task.metadata))

export function startedSince(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
  readonly since: string | null
}) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({
        taskId: taskRows.taskId,
        createdAt: taskRows.createdAt,
        status: taskRows.status,
        standing: taskRows.standing,
        mergeWaits: indexedColumns.mergeWaits,
        merging: indexedColumns.merging,
        metadata: sql<
          string | null
        >`json_extract(${taskRows.definitionJson}, '$.metadata')`,
      })
      .from(taskRows)
      .where(
        and(
          childrenOf(input.rootId),
          input.since === null
            ? undefined
            : sql`${taskRows.createdAt} >= ${input.since}`,
        ),
      )
      .all()
    const chains = yield* resolveContinuationChains({
      database: input.database,
      headIds: rows.map((row) => row.taskId),
    })
    return rows.map(
      (row): StartedEntry => ({
        taskId: row.taskId,
        sentAt: row.createdAt,
        id: `${row.taskId}:started`,
        status: storedVoiceStatus(chains.latestByHead.get(row.taskId) ?? row),
        call: Option.isSome(decodeCallTaskMetadataJson(row.metadata)),
      }),
    )
  })
}

const STARTED_WINDOW_MS = 60_000

const compareOrder = (
  left: { readonly sentAt: string; readonly id: string },
  right: { readonly sentAt: string; readonly id: string },
) => left.sentAt.localeCompare(right.sentAt) || left.id.localeCompare(right.id)

const withinWindow = (anchor: string | undefined, sentAt: string) =>
  anchor === undefined ||
  Math.abs(Date.parse(sentAt) - Date.parse(anchor)) <= STARTED_WINDOW_MS

type FoldItem =
  | { readonly kind: "started"; readonly entry: StartedEntry }
  | {
      readonly kind: "message"
      readonly boundary: SpaceThreadStartedBoundary
    }

type FoldedHost = {
  readonly fromSpace: boolean
  block: Array<StartedEntry> | undefined
}

export function foldStartedRuns(input: {
  readonly entries: ReadonlyArray<StartedEntry>
  readonly boundaries: ReadonlyArray<SpaceThreadStartedBoundary>
}): ReadonlyArray<ReadonlyArray<StartedEntry>> {
  const items: ReadonlyArray<FoldItem> = [
    ...input.entries.map((entry): FoldItem => ({ kind: "started", entry })),
    ...input.boundaries.map(
      (boundary): FoldItem => ({ kind: "message", boundary }),
    ),
  ].toSorted((left, right) =>
    compareOrder(
      left.kind === "started" ? left.entry : left.boundary,
      right.kind === "started" ? right.entry : right.boundary,
    ),
  )
  const blocks: Array<Array<StartedEntry>> = []
  let host: FoldedHost | undefined
  let hostAnchor: string | undefined
  let waiting: Array<StartedEntry> = []
  const flushWaiting = () => {
    const [first] = waiting
    if (first !== undefined) {
      blocks.push(waiting)
      host = { fromSpace: true, block: waiting }
      hostAnchor = first.sentAt
    }
    waiting = []
  }
  for (const item of items) {
    const [firstWaiting] = waiting
    if (item.kind === "message") {
      const ownAnchor = item.boundary.starts ? item.boundary.sentAt : undefined
      if (
        item.boundary.fromSpace &&
        firstWaiting !== undefined &&
        withinWindow(ownAnchor, firstWaiting.sentAt)
      ) {
        blocks.push(waiting)
        host = { fromSpace: true, block: waiting }
        hostAnchor = firstWaiting.sentAt
        waiting = []
        continue
      }
      flushWaiting()
      host = { fromSpace: item.boundary.fromSpace, block: undefined }
      hostAnchor = ownAnchor
      continue
    }
    const entry = item.entry
    if (entry.call) {
      flushWaiting()
      blocks.push([entry])
      host = { fromSpace: false, block: undefined }
      hostAnchor = undefined
      continue
    }
    const continuesRun = firstWaiting !== undefined || host?.fromSpace === true
    if (
      firstWaiting === undefined &&
      continuesRun &&
      host !== undefined &&
      withinWindow(hostAnchor, entry.sentAt)
    ) {
      if (host.block === undefined) {
        host.block = [entry]
        blocks.push(host.block)
      } else host.block.push(entry)
      hostAnchor = hostAnchor ?? entry.sentAt
      continue
    }
    if (!continuesRun || !withinWindow(firstWaiting?.sentAt, entry.sentAt))
      flushWaiting()
    waiting.push(entry)
  }
  flushWaiting()
  return blocks
}

export function startedBlockOf(block: ReadonlyArray<StartedEntry>) {
  const shown = block.slice(0, SPACE_THREAD_STARTED_BLOCK_TASKS)
  const rest = new Map<TaskStatus, number>()
  for (const entry of block.slice(SPACE_THREAD_STARTED_BLOCK_TASKS))
    rest.set(entry.status, (rest.get(entry.status) ?? 0) + 1)
  return {
    shown,
    count: block.length,
    statuses: [...rest].map(([status, count]) => ({ status, count })),
  }
}
