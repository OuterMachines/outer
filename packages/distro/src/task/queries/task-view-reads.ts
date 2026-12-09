import type { TaskRecord } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  type HeldTaskTurns,
  readTaskTurnRows,
  restoredConversationOf,
  type TaskTurnRow,
} from "#outer/conversation/conversation-reader"
import { conversationTurnKind } from "#outer/conversation/conversation-kinds"
import { outerTaskReturns } from "#outer/database/task-return-schema"
import {
  dependenciesOf,
  dependentsOf,
} from "#outer/execution-core/dependencies"
import { executionInputs } from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { mergingTaskIds } from "#outer/folders/waiting-merges"
import { readJournalContent } from "#outer/journal/content"
import {
  decodeJournalEntry,
  type JournalEntry,
  JournalRefusal,
  journalRefusal,
  journalScopeIdentityId,
} from "#outer/journal/entry"
import {
  directJournalReads,
  type JournalReads,
} from "#outer/journal/journal-reads"
import type { StoredEntryRow } from "#outer/journal/read"
import { storedEntryHeader } from "#outer/journal/record-reads"
import { outerRecords, recordTakesEffect } from "#outer/lead/records-schema"
import { loadRecords } from "#outer/task/core/dependency-gates"
import {
  directProgressReads,
  type TaskProgressReads,
  turnEndedForMerge,
} from "#outer/task/core/progress"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import {
  forkedOutputOf,
  taskAttemptedRecordSchemaVersions,
  type TaskOutputReads,
} from "#outer/task/outputs/task-outputs"
import { openOwnedChildrenOf } from "#outer/task/persistence/open-owned-children"
import {
  taskGoalDigests,
  taskGoalRecordSchemaVersions,
} from "#outer/task/persistence/task-goals"
import { rememberTaskPlaces } from "#outer/task/persistence/task-space"

type HeldJournalRow = StoredEntryRow & {
  readonly commandId: string | null
  readonly subject: string
  readonly spaceId: string
}

const heldJournalColumns = {
  recordId: outerRecords.recordId,
  recordJson: outerRecords.recordJson,
  revision: outerRecords.revision,
  recordFamily: outerRecords.recordFamily,
  recordSchemaVersion: outerRecords.recordSchemaVersion,
  commandId: outerRecords.commandId,
  subject: outerRecords.recordRef,
  spaceId: outerRecords.scopeIdentityId,
}

function unique<A>(values: ReadonlyArray<A>): ReadonlyArray<A> {
  return [...new Set(values)]
}

function groupedBy<A>(
  values: ReadonlyArray<A>,
  keyOf: (value: A) => string | null,
): ReadonlyMap<string, ReadonlyArray<A>> {
  const groups = new Map<string, Array<A>>()
  for (const value of values) {
    const key = keyOf(value)
    if (key === null) continue
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [value])
    else group.push(value)
  }
  return groups
}

function outputSourcesOf(task: TaskRecord): ReadonlyArray<string> {
  const restored = restoredConversationOf(task.metadata)
  const forked = forkedOutputOf(task.metadata)
  return [
    ...(restored !== undefined && restored.outputs.length > 0
      ? [restored.parentTaskId]
      : []),
    ...(forked === undefined ? [] : [forked.sourceTaskId]),
  ]
}

function readOutputTasks(
  database: SqliteGatewayDatabaseService,
  tasks: ReadonlyArray<TaskRecord>,
) {
  return Effect.gen(function* () {
    const held = new Map<string, TaskRecord | undefined>(
      tasks.map((task) => [task.taskId, task]),
    )
    let wanted = unique(tasks.flatMap(outputSourcesOf)).filter(
      (taskId) => !held.has(taskId),
    )
    while (wanted.length > 0) {
      const loaded = yield* loadRecords(database, wanted)
      const found = new Map(loaded.map(({ task }) => [task.taskId, task]))
      for (const taskId of wanted) held.set(taskId, found.get(taskId))
      wanted = unique(
        loaded.flatMap(({ task }) => outputSourcesOf(task)),
      ).filter((taskId) => !held.has(taskId))
    }
    return held
  })
}

function externalBodyDigests(task: TaskRecord): ReadonlyArray<string> {
  return [task.settlement, task.currentRevision?.settlement].flatMap(
    (settlement) => {
      const bodyRef = settlement?.externalResult?.bodyRef
      return bodyRef === undefined || bodyRef === null ? [] : [bodyRef]
    },
  )
}

export function readProgressRows(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<TaskRecord>
}) {
  return Effect.gen(function* () {
    const { database, tasks } = input
    const { db } = database
    const taskIds = tasks.map((task) => task.taskId)
    const dependencies = yield* dependenciesOf(taskIds)
    const sources = unique(dependencies.map((row) => row.sourceTaskId))
    const readers = unique(dependencies.map((row) => row.dependentTaskId))
    const records = new Map(
      tasks.map((task) => [
        task.taskId,
        { spaceId: task.identity.spaceId, task },
      ]),
    )
    for (const record of yield* loadRecords(
      database,
      sources.filter((taskId) => !records.has(taskId)),
    ))
      records.set(record.task.taskId, record)
    const consumed =
      readers.length === 0
        ? []
        : yield* db
            .select({
              taskId: executionInputs.taskId,
              ref: executionInputs.ref,
            })
            .from(executionInputs)
            .where(
              and(
                inArray(executionInputs.taskId, [...readers]),
                eq(executionInputs.kind, "result"),
              ),
            )
            .all()
    const returnSources = unique(
      dependencies.flatMap((row) => {
        const source = records.get(row.sourceTaskId)
        const reader = records.get(row.dependentTaskId)
        return source !== undefined &&
          reader !== undefined &&
          source.spaceId === reader.spaceId
          ? []
          : [row.sourceTaskId]
      }),
    )
    const returns =
      returnSources.length === 0
        ? []
        : yield* db
            .select()
            .from(outerTaskReturns)
            .where(inArray(outerTaskReturns.sourceTaskId, [...returnSources]))
            .orderBy(asc(outerTaskReturns.admittedAt))
            .all()
    const mergeKnown = unique([
      ...sources,
      ...tasks.filter(turnEndedForMerge).map((task) => task.taskId),
    ])
    const merging = yield* mergingTaskIds(mergeKnown)
    const open = tasks.filter((task) => task.settlement === null)
    const openChildren =
      open.length === 0
        ? []
        : yield* openOwnedChildrenOf({
            database,
            parentTaskIds: open.map((task) => task.taskId),
          })
    const undecided = tasks.filter(
      (task) => task.settlement?.lifecycle !== "terminal",
    )
    const dependents = yield* dependentsOf(undecided.map((task) => task.taskId))
    const nested = open.filter((task) => parentTaskIdOf(task) !== undefined)
    const unread =
      nested.length === 0
        ? []
        : yield* db
            .selectDistinct({ taskId: executionInputs.taskId })
            .from(executionInputs)
            .where(
              and(
                inArray(
                  executionInputs.taskId,
                  nested.map((task) => task.taskId),
                ),
                inArray(executionInputs.kind, ["turn", "event"]),
                eq(executionInputs.state, "queued"),
              ),
            )
            .all()
    const unreadTaskIds = new Set(unread.map((row) => row.taskId))
    const heldRoots = unique(
      nested
        .filter((task) => unreadTaskIds.has(task.taskId))
        .map((task) => task.rootRef.taskId),
    )
    const parents =
      heldRoots.length === 0
        ? []
        : yield* db
            .select({
              taskId: taskRows.taskId,
              parentId: taskRows.parentId,
              status: taskRows.status,
            })
            .from(taskRows)
            .where(inArray(taskRows.rootId, [...heldRoots]))
            .all()
    return {
      taskIds: new Set(taskIds),
      dependencies,
      sources: new Set(sources),
      readers: new Set(readers),
      records,
      consumed,
      returnSources: new Set(returnSources),
      returns,
      merging,
      mergeKnown: new Set(mergeKnown),
      open: new Set(open.map((task) => task.taskId)),
      openChildren,
      undecided: new Set(undecided.map((task) => task.taskId)),
      dependents,
      nested: new Set(nested.map((task) => task.taskId)),
      unreadTaskIds,
      parents,
      bodies: [...records.values()].flatMap(({ task }) =>
        externalBodyDigests(task),
      ),
    }
  }).pipe(Effect.provideService(SqliteGatewayDatabase, input.database))
}

export function readTaskViewRows(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly tasks: ReadonlyArray<TaskRecord>
  readonly keptTurnCommands?: (input: {
    readonly taskId: string
    readonly spaceId: string
    readonly rows: ReadonlyArray<TaskTurnRow>
  }) => ReadonlySet<string>
  readonly content?: boolean
}) {
  return Effect.gen(function* () {
    const { database, tasks } = input
    const { db } = database
    const content = input.content ?? true
    yield* rememberTaskPlaces(
      database,
      tasks.map((task) => ({
        taskId: task.taskId,
        spaceId: task.identity.spaceId,
        rootId: task.rootRef.taskId,
      })),
    )
    const outputTasks = content
      ? yield* readOutputTasks(database, tasks)
      : new Map<string, TaskRecord | undefined>(
          tasks.map((task) => [task.taskId, task]),
        )
    const streamTasks = [...outputTasks.values()].flatMap((task) =>
      task === undefined ? [] : [task],
    )
    const turns = new Map<string, ReadonlyArray<TaskTurnRow>>()
    for (const task of content ? tasks : [])
      for (const [taskId, rows] of yield* readTaskTurnRows({
        database,
        tasks: [{ spaceId: task.identity.spaceId, taskId: task.taskId }],
      }))
        turns.set(taskId, rows)
    const turnRows = [...turns.values()].flat()
    const keptCommandsOf = (task: TaskRecord) =>
      input.keptTurnCommands === undefined ||
      restoredConversationOf(task.metadata) !== undefined ||
      task.external?.kind === "request"
        ? new Set<string>()
        : input.keptTurnCommands({
            taskId: task.taskId,
            spaceId: task.identity.spaceId,
            rows: turns.get(task.taskId) ?? [],
          })
    const commandIds = unique(
      tasks.flatMap((task) => {
        const kept = keptCommandsOf(task)
        return (turns.get(task.taskId) ?? []).flatMap((row) =>
          row.commandId === null || kept.has(row.commandId)
            ? []
            : [row.commandId],
        )
      }),
    )
    const commanded: ReadonlyArray<HeldJournalRow> =
      commandIds.length === 0
        ? []
        : yield* db
            .select(heldJournalColumns)
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.scopeKind, "space"),
                inArray(outerRecords.scopeIdentityId, [
                  ...unique(tasks.map((task) => task.identity.spaceId)),
                ]),
                inArray(
                  outerRecords.recordRef,
                  tasks.map((task) => task.taskId),
                ),
                inArray(outerRecords.commandId, [...commandIds]),
                recordTakesEffect,
              ),
            )
            .orderBy(asc(outerRecords.position))
            .all()
    const streamVersions = [
      ...(content ? taskAttemptedRecordSchemaVersions() : []),
      ...taskGoalRecordSchemaVersions(),
    ]
    const stream: ReadonlyArray<HeldJournalRow> =
      streamTasks.length === 0
        ? []
        : yield* db
            .select(heldJournalColumns)
            .from(outerRecords)
            .where(
              and(
                eq(outerRecords.scopeKind, "space"),
                inArray(outerRecords.scopeIdentityId, [
                  ...unique(streamTasks.map((task) => task.identity.spaceId)),
                ]),
                eq(outerRecords.recordFamily, "conversation"),
                inArray(outerRecords.recordSchemaVersion, streamVersions),
                inArray(
                  outerRecords.recordRef,
                  streamTasks.map((task) => task.taskId),
                ),
                recordTakesEffect,
              ),
            )
            .orderBy(asc(outerRecords.position))
            .all()
    const entryIds = unique([
      ...(content ? streamTasks : []).flatMap((task) =>
        task.attempts.flatMap((attempt) =>
          attempt.output?.bodyEntryRef === undefined
            ? []
            : [attempt.output.bodyEntryRef],
        ),
      ),
      ...turnRows.flatMap((row) => (row.turnId === null ? [row.entryId] : [])),
    ])
    const named: ReadonlyArray<HeldJournalRow> =
      entryIds.length === 0
        ? []
        : yield* db
            .select(heldJournalColumns)
            .from(outerRecords)
            .where(inArray(outerRecords.recordId, [...entryIds]))
            .all()
    return {
      tasks,
      content,
      outputTasks,
      streamTasks,
      streamVersions: new Set(streamVersions),
      turns,
      commanded,
      commandIds: new Set(commandIds),
      stream,
      entryIds: new Set(entryIds),
      named,
      progress: yield* readProgressRows({ database, tasks }),
    }
  })
}

type TaskViewRows = Effect.Success<ReturnType<typeof readTaskViewRows>>

export type TaskViewReads = {
  readonly output: TaskOutputReads
  readonly journal: JournalReads
  readonly progress: TaskProgressReads
  readonly turnsOf: (task: TaskRecord) => HeldTaskTurns
}

export function taskProgressReadsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rows: Effect.Success<ReturnType<typeof readProgressRows>>
}) {
  return Effect.gen(function* () {
    const { database, rows } = input
    const asked = new Set(rows.bodies)
    const content = yield* readJournalContent({
      database,
      digests: rows.bodies,
    })
    return heldProgressReads(database, rows, (wanted) =>
      wanted.every((digest) => asked.has(digest))
        ? Effect.succeed(content)
        : readJournalContent({ database, digests: wanted }),
    )
  })
}

function heldProgressReads(
  database: SqliteGatewayDatabaseService,
  rows: TaskViewRows["progress"],
  content: JournalReads["content"],
): TaskProgressReads {
  const direct = directProgressReads(database)
  const dependencies = groupedBy(
    rows.dependencies,
    (row) => row.dependentTaskId,
  )
  const consumed = groupedBy(rows.consumed, (row) => row.taskId)
  const openChildren = groupedBy(rows.openChildren, (row) => row.parentId)
  const dependents = groupedBy(rows.dependents, (row) => row.sourceTaskId)
  const parents = new Map(rows.parents.map((row) => [row.taskId, row]))
  return {
    dependencies: (taskId) =>
      rows.taskIds.has(taskId)
        ? Effect.succeed(dependencies.get(taskId) ?? [])
        : direct.dependencies(taskId),
    consumed: (taskId) =>
      rows.taskIds.has(taskId)
        ? Effect.succeed(
            new Set((consumed.get(taskId) ?? []).map((row) => row.ref)),
          )
        : direct.consumed(taskId),
    records: (taskIds) =>
      taskIds.every(
        (taskId) => rows.taskIds.has(taskId) || rows.sources.has(taskId),
      )
        ? Effect.succeed(
            unique(taskIds).flatMap((taskId) => {
              const record = rows.records.get(taskId)
              return record === undefined ? [] : [record]
            }),
          )
        : direct.records(taskIds),
    returns: (query) => {
      if (!query.sources.every((taskId) => rows.returnSources.has(taskId)))
        return direct.returns(query)
      const sources = new Set(query.sources)
      return Effect.succeed(
        rows.returns.filter((row) => sources.has(row.sourceTaskId)),
      )
    },
    content,
    unread: (taskId) =>
      rows.nested.has(taskId)
        ? Effect.succeed(rows.unreadTaskIds.has(taskId))
        : direct.unread(taskId),
    parent: (taskId) => {
      const parent = parents.get(taskId)
      return parent === undefined
        ? direct.parent(taskId)
        : Effect.succeed({ parentId: parent.parentId, status: parent.status })
    },
    openChildren: (taskId) =>
      rows.open.has(taskId)
        ? Effect.succeed(openChildren.get(taskId) ?? [])
        : direct.openChildren(taskId),
    merging: (taskIds) =>
      taskIds.every((taskId) => rows.mergeKnown.has(taskId))
        ? Effect.succeed(
            new Set(taskIds.filter((taskId) => rows.merging.has(taskId))),
          )
        : direct.merging(taskIds),
    dependents: (taskId) =>
      rows.undecided.has(taskId)
        ? Effect.succeed(dependents.get(taskId) ?? [])
        : direct.dependents(taskId),
  }
}

export function taskViewReadsOf(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rows: TaskViewRows
}) {
  return Effect.gen(function* () {
    const { database, rows } = input
    const direct = directJournalReads(database)
    const headerOf = (row: HeldJournalRow) =>
      storedEntryHeader(row).pipe(Effect.option)
    const held = (row: HeldJournalRow) =>
      Effect.map(headerOf(row), (header) => ({
        row,
        header: Option.getOrUndefined(header),
      }))
    const valueRefOf = (header: JournalEntry) =>
      header.valueRef === undefined ? [] : [header.valueRef]
    const goalVersions = new Set(taskGoalRecordSchemaVersions())
    const digests = [
      ...(rows.content ? rows.streamTasks : []).flatMap((task) =>
        task.attempts.flatMap((attempt) =>
          attempt.output?.bodyRef === undefined ? [] : [attempt.output.bodyRef],
        ),
      ),
      ...(yield* Effect.forEach(rows.stream, held)).flatMap(({ row, header }) =>
        header === undefined
          ? []
          : [
              ...valueRefOf(header),
              ...(goalVersions.has(row.recordSchemaVersion)
                ? taskGoalDigests(header)
                : []),
            ],
      ),
      ...(yield* Effect.forEach(rows.named, held)).flatMap(({ header }) =>
        header === undefined
          ? []
          : [...valueRefOf(header), ...header.content.slice(0, 1)],
      ),
      ...(yield* Effect.forEach(rows.commanded, held)).flatMap(({ header }) =>
        header === undefined ? [] : [...valueRefOf(header), ...header.content],
      ),
      ...rows.progress.bodies,
    ]
    const askedDigests = new Set(digests)
    const content = yield* readJournalContent({ database, digests })
    const contentOf: JournalReads["content"] = (wanted) =>
      wanted.every((digest) => askedDigests.has(digest))
        ? Effect.succeed(
            new Map(
              wanted.flatMap((digest) => {
                const value = content.get(digest)
                return value === undefined ? [] : [[digest, value] as const]
              }),
            ),
          )
        : direct.content(wanted)
    const resolved = (row: HeldJournalRow) =>
      storedEntryHeader(row).pipe(
        Effect.mapError((cause) =>
          cause instanceof JournalRefusal
            ? cause
            : journalRefusal(
                "invalid_entry",
                "A stored Journal entry is not an exact record.",
                cause,
              ),
        ),
        Effect.flatMap((header) =>
          header.valueRef === undefined
            ? Effect.succeed(header)
            : contentOf([header.valueRef]).pipe(
                Effect.flatMap((value) =>
                  decodeJournalEntry(
                    { record: header.record, revision: header.revision },
                    value,
                  ),
                ),
              ),
        ),
      )
    const streamBySubject = groupedBy(rows.stream, (row) => row.subject)
    const commandedBySubject = groupedBy(rows.commanded, (row) => row.subject)
    const namedById = new Map(rows.named.map((row) => [row.recordId, row]))
    const streamSubjects = new Set(rows.streamTasks.map((task) => task.taskId))
    const turnSubjects = new Set(
      rows.content ? rows.tasks.map((task) => task.taskId) : [],
    )
    const turnVersions = new Set<string>(
      conversationTurnKind.recordSchemaVersions,
    )
    const journal: JournalReads = {
      entries: (query) => {
        const commanded = query.commandId !== undefined
        const versions = commanded ? turnVersions : rows.streamVersions
        if (
          query.scope.kind !== "space" ||
          !(commanded ? turnSubjects : streamSubjects).has(query.subject) ||
          (query.commandId !== undefined &&
            !rows.commandIds.has(query.commandId)) ||
          !query.recordSchemaVersions.every((version) => versions.has(version))
        )
          return direct.entries(query)
        const spaceId = journalScopeIdentityId(query.scope)
        return Effect.forEach(
          (
            (commanded ? commandedBySubject : streamBySubject).get(
              query.subject,
            ) ?? []
          ).filter(
            (row) =>
              row.spaceId === spaceId &&
              query.groups.some((group) => group === row.recordFamily) &&
              query.recordSchemaVersions.includes(row.recordSchemaVersion) &&
              (query.commandId === undefined ||
                row.commandId === query.commandId),
          ),
          resolved,
        )
      },
      entry: (entryId) => {
        if (!rows.entryIds.has(entryId)) return direct.entry(entryId)
        const row = namedById.get(entryId)
        return row === undefined ? Effect.succeed(null) : resolved(row)
      },
      content: contentOf,
    }
    return {
      journal,
      output: {
        journal,
        source: (taskId) =>
          rows.outputTasks.has(taskId)
            ? Option.some(rows.outputTasks.get(taskId))
            : Option.none(),
      },
      progress: heldProgressReads(database, rows.progress, contentOf),
      turnsOf: (task) => ({
        rows: rows.turns.get(task.taskId) ?? [],
        journal,
        commands: {
          requested: {
            spaceId: task.identity.spaceId,
            record: { external: task.external, executor: task.executor },
          },
          rows: (commandedBySubject.get(task.taskId) ?? []).filter(
            (row) =>
              row.spaceId === task.identity.spaceId &&
              row.recordFamily === "conversation",
          ),
          content,
        },
      }),
    } satisfies TaskViewReads
  })
}
