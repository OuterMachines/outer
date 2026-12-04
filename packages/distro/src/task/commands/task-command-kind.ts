import type { FleetFactRef } from "@outer/gate/contracts/fleet-fact"
import {
  TaskCommandSchema,
  type TaskCommand,
} from "@outer/gate/contracts/task-commands"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { cachedTaskSpaceId } from "#outer/task/persistence/task-space"
import { readJournalContent } from "#outer/journal/content"
import {
  journalRefusal,
  journalSpaceScope,
  type JournalEntry,
} from "#outer/journal/entry"
import type {
  JournalApi,
  JournalAuthorInput,
} from "#outer/journal/journal-service"
import { defineJournalKind } from "#outer/journal/registry"
import {
  interpretSeatedStream,
  readJournalEntries,
  readSeatedStream,
} from "#outer/journal/seated-stream"
import {
  commitTaskEntry,
  type TaskStreamPlace,
} from "#outer/task/persistence/task-stream"

const TASK_COMMAND = "task.command"

const Text = Schema.String.check(Schema.isMinLength(1))

const TaskCommandKindSchema = Schema.Literals([
  "select_result",
  "retention",
  "revise_goal",
  "revise_task",
  "admit_graph",
])
type TaskCommandKind = Schema.Schema.Type<typeof TaskCommandKindSchema>

const TaskCommandEntrySchema = Schema.Struct({
  commandId: Text,
  command: TaskCommandKindSchema,
  revisionId: Text,
  parentRevisionId: Schema.NullOr(Text),
})

const summaries = {
  select_result: "Selected the Task's result.",
  retention: "Changed how long the Task is kept.",
  revise_goal: "Revised the Task's goal and plan.",
  revise_task: "Revised one of the Task's planned Tasks.",
  admit_graph: "Changed the Task's plan.",
} satisfies Record<TaskCommandKind, string>

export const taskCommandKind = defineJournalKind({
  kind: TASK_COMMAND,
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The root Task's selected result, its retention hold and its share revocations, each read as the last command in its chain; a command sent again, which is answered from its own entry instead of being applied twice; the goal and plan changes that cite it as their cause; and the person who asks who selected a result, changed retention, revoked a share or revised the plan, and when.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the root Task's seat next reads its selected result, retention and revoked shares from these commands, and answers a command sent again from its entry instead of applying it twice.",
  },
  schema: TaskCommandEntrySchema,
  validate: ({ entry, value }) =>
    entry.seat !== null &&
    entry.content.length === 1 &&
    entry.changes.length === 0 &&
    value.revisionId !== value.parentRevisionId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Task command entry sits on its root Task's own stream and carries the command as one content object.",
          ),
        ),
  summary: ({ value }) => summaries[value.command],
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

const TASK_RESTED_RETENTION = "task.retention.rested"

const TaskRestedRetentionEntrySchema = Schema.Struct({
  rootId: Text,
  commandId: Text,
  revisionId: Text,
  parentRevisionId: Schema.NullOr(Text),
})

export const taskRestedRetentionKind = defineJournalKind({
  kind: TASK_RESTED_RETENTION,
  version: 1,
  group: "conversation",
  scope: "space",
  disclosure: "private",
  consumer:
    "A settled root Task's retention hold or expiry, set after its seat rested and so written by the computer that set it rather than on the root Task's own stream, read with the root Task's own commands as the last command in its retention chain; and the person who asks who changed retention and when.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space keeps a settled root Task for as long as the retention set after its seat rested says, while the computer that set it is asleep.",
  },
  schema: TaskRestedRetentionEntrySchema,
  subject: (value) => Effect.succeed(value.rootId),
  validate: ({ entry, value }) =>
    entry.content.length === 1 &&
    entry.changes.length === 0 &&
    value.revisionId !== value.parentRevisionId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A rested root Task's retention entry names its root Task and carries the command as one content object.",
          ),
        ),
  summary: () => summaries.retention,
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

const taskCommandRevisionId = (commandId: string) => `task-command:${commandId}`

export type TaskCommandRecord = {
  readonly entry: JournalEntry
  readonly revisionId: string
  readonly parentRevisionId: string | null
  readonly command: Exclude<TaskCommand, { readonly kind: "admit" }>
}

const decodeEntryValue = Schema.decodeUnknownEffect(TaskCommandEntrySchema)
const decodeRestedValue = Schema.decodeUnknownEffect(
  TaskRestedRetentionEntrySchema,
)

const entryValueOf = (entry: JournalEntry) =>
  entry.kind === TASK_RESTED_RETENTION
    ? decodeRestedValue(entry.value).pipe(
        Effect.map((value) => ({ ...value, command: "retention" as const })),
      )
    : decodeEntryValue(entry.value)
const decodeCommand = Schema.decodeUnknownEffect(TaskCommandSchema, {
  onExcessProperty: "error",
})

export function readTaskCommandRecords(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly rootId: string
}) {
  return Effect.gen(function* () {
    const spaceId = yield* cachedTaskSpaceId(input.database, input.rootId)
    if (spaceId === undefined) return []
    const scope = journalSpaceScope(spaceId)
    const written = yield* readJournalEntries({
      database: input.database,
      scope,
      groups: ["conversation"],
      subject: input.rootId,
      recordSchemaVersions: taskCommandKind.recordSchemaVersions,
    })
    const rested = yield* readJournalEntries({
      database: input.database,
      scope,
      groups: ["conversation"],
      subject: input.rootId,
      recordSchemaVersions: taskRestedRetentionKind.recordSchemaVersions,
    })
    if (written.length === 0 && rested.length === 0) return []
    const kept =
      written.length === 0
        ? new Set<string>()
        : new Set(
            interpretSeatedStream(
              yield* readSeatedStream({
                database: input.database,
                scope,
                groups: ["conversation"],
                subject: input.rootId,
                readable: (group) => group === "conversation",
              }),
            ).chain.map((entry) => entry.entryId),
          )
    const entries = [
      ...written.filter((entry) => kept.has(entry.entryId)),
      ...rested.toSorted((left, right) =>
        left.authoredAt === right.authoredAt
          ? compareCanonicalText(left.entryId, right.entryId)
          : compareCanonicalText(left.authoredAt, right.authoredAt),
      ),
    ]
    const content = yield* readJournalContent({
      database: input.database,
      digests: entries.flatMap((entry) => entry.content),
    })
    const records: Array<TaskCommandRecord> = []
    for (const entry of entries) {
      const digest = entry.content[0]
      const body = digest === undefined ? undefined : content.get(digest)
      if (body === undefined) continue
      const value = yield* entryValueOf(entry)
      const command = yield* decodeCommand(body)
      if (
        command.kind === "admit" ||
        command.rootId !== input.rootId ||
        command.provenance.commandId !== value.commandId ||
        command.kind !== value.command
      )
        continue
      records.push({
        entry,
        revisionId: value.revisionId,
        parentRevisionId: value.parentRevisionId,
        command,
      })
    }
    return records
  })
}

export function commitTaskCommand(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly rootId: string
  readonly command: Exclude<TaskCommand, { readonly kind: "admit" }>
  readonly kind: TaskCommandKind
  readonly parentRevisionId: string | null
  readonly author: JournalAuthorInput
  readonly causes: ReadonlyArray<FleetFactRef>
}) {
  return Effect.gen(function* () {
    const body = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(
      JSON.stringify(
        yield* Schema.encodeEffect(TaskCommandSchema)(input.command),
      ),
    ).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "A Task command is not an exact current contract.",
          cause,
        ),
      ),
    )
    return yield* commitTaskEntry({
      journal: input.journal,
      place: input.place,
      taskId: input.rootId,
      kind: taskCommandKind,
      value: {
        commandId: input.command.provenance.commandId,
        command: input.kind,
        revisionId: taskCommandRevisionId(input.command.provenance.commandId),
        parentRevisionId: input.parentRevisionId,
      },
      content: [body],
      idempotencyKey: [TASK_COMMAND, input.command.provenance.commandId],
      author: input.author,
      causes: input.causes,
    })
  })
}

export function commitRestedRootRetention(input: {
  readonly journal: JournalApi
  readonly place: TaskStreamPlace
  readonly command: Extract<TaskCommand, { readonly kind: "retention" }>
  readonly parentRevisionId: string | null
  readonly author: JournalAuthorInput
}) {
  return Effect.gen(function* () {
    const body = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Json),
    )(
      JSON.stringify(
        yield* Schema.encodeEffect(TaskCommandSchema)(input.command),
      ),
    ).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "A Task command is not an exact current contract.",
          cause,
        ),
      ),
    )
    const commandId = input.command.provenance.commandId
    const value = yield* taskRestedRetentionKind.encode({
      rootId: input.command.rootId,
      commandId,
      revisionId: taskCommandRevisionId(commandId),
      parentRevisionId: input.parentRevisionId,
    })
    return yield* input.journal.commit({
      owner: input.place.owner,
      spaceId: input.place.spaceId,
      kind: taskRestedRetentionKind.kind,
      subject: input.command.rootId,
      idempotencyKey: `${TASK_RESTED_RETENTION}:${commandId}`,
      input: {
        kind: TASK_RESTED_RETENTION,
        rootId: input.command.rootId,
        value,
      },
      author: input.author,
      decide: Effect.gen(function* () {
        return [
          {
            kind: taskRestedRetentionKind,
            value,
            changes: [],
            causes: [],
            content: [yield* input.journal.content(body)],
          },
        ]
      }),
    })
  })
}
