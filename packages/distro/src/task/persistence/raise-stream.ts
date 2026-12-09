import {
  RAISE_CLOSED_ENTRY_KIND,
  RAISE_COUNTED_ENTRY_KIND,
  RAISE_STEPPED_ENTRY_KIND,
  RAISED_ENTRY_KIND,
  type RaiseRoute,
  RaiseRouteSchema,
  RaiseTextSchema,
  type TaskRaiseClosed,
  TaskRaiseClosedSchema,
  type TaskRaiseCounted,
  TaskRaiseCountedSchema,
  type TaskRaised,
  TaskRaisedSchema,
  type TaskRaiseStepped,
  TaskRaiseSteppedSchema,
} from "@outer/gate/contracts/raise"
import type { FleetFactJsonValue } from "@outer/gate/contracts/fleet-fact"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema, type Types } from "effect"
import { outerTaskRaises } from "#outer/database/task-raise-schema"
import { readJournalContent } from "#outer/journal/content"
import {
  journalPersistence,
  journalReadableRecordSchemaVersions,
  journalSpaceScope,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { readJournalEntriesNow } from "#outer/journal/record-reads"
import type { RecordOrderFold } from "#outer/journal/record-rows"
import { defineJournalKind, type JournalKind } from "#outer/journal/registry"
import { TASK_KIND_VERSION } from "#outer/task/persistence/task-admission-author"

type RaiseRow = typeof outerTaskRaises.$inferInsert

const WITHHELD_SUMMARY = "A problem was raised."

const raiseKindNames: ReadonlySet<string> = new Set([
  RAISED_ENTRY_KIND,
  RAISE_COUNTED_ENTRY_KIND,
  RAISE_STEPPED_ENTRY_KIND,
  RAISE_CLOSED_ENTRY_KIND,
])

const decodeRoute = Schema.decodeUnknownOption(
  Schema.fromJsonString(RaiseRouteSchema),
)

function routeOf(row: RaiseRow): RaiseRoute {
  return Option.getOrElse(decodeRoute(row.routeJson), () => [])
}

function textOf(content: FleetFactJsonValue | undefined) {
  const decoded =
    content === undefined
      ? Option.none()
      : Schema.decodeUnknownOption(RaiseTextSchema)(content)
  return Option.isSome(decoded)
    ? { summary: decoded.value.summary, detail: decoded.value.detail ?? null }
    : { summary: WITHHELD_SUMMARY, detail: null }
}

function raisedRow(input: {
  readonly entry: JournalEntry
  readonly value: TaskRaised
  readonly content: FleetFactJsonValue | undefined
  readonly spaceId: string
}): RaiseRow {
  const text = textOf(input.content)
  return {
    raiseId: input.value.raiseId,
    kind: input.value.kind,
    origin: input.value.origin,
    raiserTaskId: input.entry.subject,
    raiserAttemptId: input.value.raiserAttemptId,
    raiserPersonId: input.value.personId,
    spaceId: input.spaceId,
    failedAttemptId: input.value.failedAttemptId ?? null,
    addresseePersonId: null,
    summary: text.summary,
    detail: text.detail,
    count: 1,
    firstAt: input.value.at,
    lastAt: input.value.at,
    state: "open",
    closedReason: null,
    routeJson: "[]",
    requestTaskId: null,
    cardOpen: false,
    expiresAt: null,
  }
}

function counted(row: RaiseRow, value: TaskRaiseCounted): RaiseRow {
  return { ...row, count: Math.max(row.count, value.count), lastAt: value.at }
}

function stepped(row: RaiseRow, value: TaskRaiseStepped): RaiseRow {
  const route = [...routeOf(row)]
  const next: Types.Mutable<RaiseRow> = { ...row, lastAt: value.at }
  const step = value.step
  switch (step.kind) {
    case "told":
      if (route[step.index] === undefined)
        route[step.index] = {
          catcherTaskId: step.catcherTaskId,
          toldAt: value.at,
        }
      break
    case "decided": {
      const held = route[step.index]
      if (held !== undefined && held.outcome === undefined) {
        const decided: Types.Mutable<RaiseRoute[number]> = {
          ...held,
          outcome: step.outcome,
          decidedAt: value.at,
        }
        if (step.reason !== undefined) decided.reason = step.reason
        route[step.index] = decided
      }
      if (step.to !== undefined) next.addresseePersonId = step.to
      if (
        step.outcome === "handled" &&
        (next.state === "open" || next.state === "with_person")
      )
        next.state = "handled"
      break
    }
    case "with_person":
      if (next.state === "open") next.state = "with_person"
      break
    case "carded":
      next.addresseePersonId = step.recipient
      next.requestTaskId = step.requestTaskId ?? "none"
      next.cardOpen = step.requestTaskId !== null
      break
    case "card_closed":
      next.cardOpen = false
      break
  }
  next.routeJson = canonicalJson(route)
  return next
}

function closed(row: RaiseRow, value: TaskRaiseClosed): RaiseRow {
  return row.state === "open" || row.state === "with_person"
    ? {
        ...row,
        state: "closed",
        closedReason: value.reason,
        lastAt: value.at,
      }
    : row
}

const decodeEntry = <S extends Schema.Top>(schema: S, entry: JournalEntry) =>
  Schema.decodeUnknownEffect(schema)(entry.value).pipe(
    Effect.mapError((cause) =>
      journalRefusal(
        "invalid_entry",
        `A ${entry.kind} entry is not an exact current contract.`,
        cause,
      ),
    ),
  )

function applyRaiseEntry(input: {
  readonly rows: Map<string, RaiseRow>
  readonly entry: JournalEntry
  readonly content: FleetFactJsonValue | undefined
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const { entry, rows } = input
    if (entry.kind === RAISED_ENTRY_KIND) {
      const value = yield* decodeEntry(TaskRaisedSchema, entry)
      const existing = rows.get(value.raiseId)
      const fresh = raisedRow({
        entry,
        value,
        content: input.content,
        spaceId: input.spaceId,
      })
      rows.set(
        value.raiseId,
        existing === undefined
          ? fresh
          : { ...existing, summary: fresh.summary, detail: fresh.detail },
      )
      return
    }
    if (entry.kind === RAISE_COUNTED_ENTRY_KIND) {
      const value = yield* decodeEntry(TaskRaiseCountedSchema, entry)
      const row = rows.get(value.raiseId)
      if (row !== undefined) rows.set(value.raiseId, counted(row, value))
      return
    }
    if (entry.kind === RAISE_STEPPED_ENTRY_KIND) {
      const value = yield* decodeEntry(TaskRaiseSteppedSchema, entry)
      const row = rows.get(value.raiseId)
      if (row !== undefined) rows.set(value.raiseId, stepped(row, value))
      return
    }
    if (entry.kind === RAISE_CLOSED_ENTRY_KIND) {
      const value = yield* decodeEntry(TaskRaiseClosedSchema, entry)
      const row = rows.get(value.raiseId)
      if (row !== undefined) rows.set(value.raiseId, closed(row, value))
    }
  })
}

function spaceIdOf(entry: JournalEntry) {
  return Effect.gen(function* () {
    if (entry.scope.kind !== "space")
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "A raise entry belongs to a Task stream in one Space.",
        ),
      )
    return entry.scope.space.spaceId
  })
}

function writeRows(
  database: SqliteGatewayDatabaseService,
  rows: ReadonlyArray<RaiseRow>,
) {
  return Effect.forEach(
    rows,
    (row) =>
      database.db
        .insert(outerTaskRaises)
        .values(row)
        .onConflictDoUpdate({ target: outerTaskRaises.raiseId, set: row })
        .run(),
    { discard: true },
  ).pipe(Effect.mapError(journalPersistence("A raise could not be projected.")))
}

function rebuildRaises(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
  readonly entries: ReadonlyArray<JournalEntry>
}) {
  return Effect.gen(function* () {
    const own = input.entries.filter(
      (entry) =>
        entry.subject === input.taskId && raiseKindNames.has(entry.kind),
    )
    const content = yield* readJournalContent({
      database: input.database,
      digests: own.flatMap((entry) => entry.content),
    })
    const rows = new Map<string, RaiseRow>()
    for (const entry of own)
      yield* applyRaiseEntry({
        rows,
        entry,
        content:
          entry.content[0] === undefined
            ? undefined
            : content.get(entry.content[0]),
        spaceId: input.spaceId,
      })
    yield* input.database.db
      .delete(outerTaskRaises)
      .where(eq(outerTaskRaises.raiserTaskId, input.taskId))
      .run()
      .pipe(
        Effect.mapError(
          journalPersistence("The Task's raises could not be cleared."),
        ),
      )
    yield* writeRows(input.database, [...rows.values()])
  })
}

function extendRaises(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly entry: JournalEntry
}) {
  return Effect.gen(function* () {
    const spaceId = yield* spaceIdOf(input.entry)
    const content = yield* readJournalContent({
      database: input.database,
      digests: input.entry.content,
    })
    const existing = yield* input.database.db
      .select()
      .from(outerTaskRaises)
      .where(eq(outerTaskRaises.raiserTaskId, input.entry.subject))
      .all()
      .pipe(
        Effect.mapError(
          journalPersistence("The Task's raises could not be read."),
        ),
      )
    const rows = new Map<string, RaiseRow>(
      existing.map((row) => [row.raiseId, row]),
    )
    yield* applyRaiseEntry({
      rows,
      entry: input.entry,
      content:
        input.entry.content[0] === undefined
          ? undefined
          : content.get(input.entry.content[0]),
      spaceId,
    })
    yield* writeRows(input.database, [...rows.values()])
  })
}

const repairRaiseOrder: RecordOrderFold = (database, place) =>
  Effect.gen(function* () {
    const entries = yield* readJournalEntriesNow({
      database,
      scope: journalSpaceScope(place.scopeIdentityId),
      groups: ["conversation"],
      subject: place.recordRef,
      recordSchemaVersions: [...raiseKindNames].flatMap((kind) =>
        journalReadableRecordSchemaVersions(kind, TASK_KIND_VERSION),
      ),
    })
    yield* rebuildRaises({
      database,
      taskId: place.recordRef,
      spaceId: place.scopeIdentityId,
      entries,
    })
  }).pipe(
    Effect.mapError(
      journalPersistence(
        "The Task's raises could not be replayed in feed order.",
      ),
    ),
  )

const raiseKindBase = {
  orderChanged: repairRaiseOrder,
  version: TASK_KIND_VERSION,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  fold: (input: {
    readonly entry: JournalEntry
    readonly stream: ReadonlyArray<JournalEntry>
    readonly database: SqliteGatewayDatabaseService
  }) =>
    input.stream.length === 0
      ? extendRaises(input)
      : spaceIdOf(input.entry).pipe(
          Effect.flatMap((spaceId) =>
            rebuildRaises({
              database: input.database,
              taskId: input.entry.subject,
              spaceId,
              entries: input.stream,
            }),
          ),
        ),
  extend: (input: {
    readonly entry: JournalEntry
    readonly database: SqliteGatewayDatabaseService
  }) => extendRaises(input),
  resetFold: (database: SqliteGatewayDatabaseService) =>
    database.db
      .delete(outerTaskRaises)
      .run()
      .pipe(
        Effect.mapError(journalPersistence("The raises could not be reset.")),
        Effect.asVoid,
      ),
} as const

const oneTextContent = (entry: JournalEntry) =>
  entry.content.length === 1 && entry.changes.length === 0
    ? Effect.void
    : Effect.fail(
        journalRefusal(
          "domain_refused",
          "A raise carries what it says as one private content object.",
        ),
      )

const noContent = (entry: JournalEntry) =>
  entry.content.length === 0 && entry.changes.length === 0
    ? Effect.void
    : Effect.fail(
        journalRefusal(
          "domain_refused",
          "A raise's later steps carry their change in their value alone.",
        ),
      )

export const taskRaisedKind = defineJournalKind({
  ...raiseKindBase,
  kind: RAISED_ENTRY_KIND,
  schema: TaskRaisedSchema,
  consumer:
    "Whoever catches the problem, the Task above the raiser first, then the Space's catchers, then the person whose card it becomes; and the person who asks what went wrong.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the raising Task's seat next carries on routing the open problem to its catcher or the person, and every computer holding the Space shows what went wrong while the one that raised it is asleep.",
  },
  validate: ({ entry }) => oneTextContent(entry),
  summary: ({ value }) =>
    value.origin === "system"
      ? "A failed run was raised."
      : "Raised a problem.",
})

export const taskRaiseCountedKind = defineJournalKind({
  ...raiseKindBase,
  kind: RAISE_COUNTED_ENTRY_KIND,
  schema: TaskRaiseCountedSchema,
  consumer:
    "Whoever holds the open problem, who sees how often it happened without being woken again.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the raising Task's seat next counts a repeat against the open problem instead of waking its holder again.",
  },
  validate: ({ entry }) => noContent(entry),
  summary: ({ value }) => `The open problem was raised again (${value.count}).`,
})

export const taskRaiseSteppedKind = defineJournalKind({
  ...raiseKindBase,
  kind: RAISE_STEPPED_ENTRY_KIND,
  schema: TaskRaiseSteppedSchema,
  consumer:
    "The routing of the problem to its next catcher or a person, and the person who asks who saw it and what each did.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the raising Task's seat next routes the problem on from the catcher it last reached instead of starting over.",
  },
  validate: ({ entry }) => noContent(entry),
  summary: ({ value }) =>
    value.step.kind === "told"
      ? "Gave the problem to a catcher."
      : value.step.kind === "decided"
        ? `A catcher ${value.step.outcome.replaceAll("_", " ")} the problem.`
        : value.step.kind === "with_person"
          ? "The problem reached a person."
          : value.step.kind === "carded"
            ? value.step.requestTaskId === null
              ? "The problem reached the person without a card."
              : "The problem became a card."
            : "The problem's card closed.",
})

export const taskRaiseClosedKind = defineJournalKind({
  ...raiseKindBase,
  kind: RAISE_CLOSED_ENTRY_KIND,
  schema: TaskRaiseClosedSchema,
  consumer:
    "Whoever held the problem, which no longer needs anyone, and the person who asks how it ended.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the raising Task's seat next stops routing a problem that no longer needs anyone.",
  },
  validate: ({ entry }) => noContent(entry),
  summary: ({ value }) => `The problem closed: ${value.reason}.`,
})

export const raiseStreamKinds: ReadonlyArray<JournalKind> = [
  taskRaisedKind,
  taskRaiseCountedKind,
  taskRaiseSteppedKind,
  taskRaiseClosedKind,
]
