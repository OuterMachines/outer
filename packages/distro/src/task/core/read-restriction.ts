import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { inArray } from "drizzle-orm"
import { outerTaskErasures } from "#outer/database/task-erasure-schema"
import type { TaskSpaceReaders } from "@outer/gate/contracts/task"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Data, Effect, Option, Schema } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { readHeldSpaceReaders } from "#outer/journal/read"
import { defineJournalKind } from "#outer/journal/registry"
import {
  readCurrentSpaceRules,
  type SpaceRulesView,
} from "#outer/spaces/space-rules-read"
import {
  addTaskReadSpaces,
  combineReadRestrictions,
  readTaskPlaces,
  readTaskReadRestriction,
  type AttestedReaders,
  resetTaskReadRestrictions,
} from "#outer/task/core/read-restriction-record"
import { commitTaskEntry } from "#outer/task/persistence/task-stream"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { TaskQueryService } from "#outer/task/queries/service"

const TASK_READ = "task.read"

const SpaceIdsSchema = Schema.Array(Schema.NonEmptyString).check(
  Schema.isMinLength(1),
  Schema.makeFilter((spaceIds) =>
    spaceIds.every(
      (spaceId, index) =>
        index === 0 || compareCanonicalText(spaceIds[index - 1]!, spaceId) < 0,
    )
      ? undefined
      : "A Task's read names each Space once, in sorted order.",
  ),
)

const TaskReadSchema = Schema.Struct({ spaceIds: SpaceIdsSchema })

export const taskReadKind = defineJournalKind({
  kind: TASK_READ,
  version: 1,
  group: "conversation",
  scope: "space",
  streams: ["task"],
  disclosure: "private",
  consumer:
    "The disclosure check on everything that leaves this Task (its result, a return, a delegation, the entries on its stream and the processors its Attempts may send content to), and the person who asks which other Spaces a Task read and why its result was withheld.",
  continuity: {
    reader: "seat-successor",
    why: "The computer that takes the Task's seat next keeps withholding its result, returns, delegations and processor calls from anyone who may not read the other Spaces it read.",
  },
  schema: TaskReadSchema,
  validate: ({ entry }) =>
    entry.stream !== null &&
    entry.content.length === 0 &&
    entry.changes.length === 0
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Task's read names the Spaces it read on the Task's own stream.",
          ),
        ),
  summary: ({ value }) =>
    value.spaceIds.length === 1
      ? "Read content from another Space."
      : `Read content from ${value.spaceIds.length} other Spaces.`,
  fold: ({ entry, value, database }) =>
    addTaskReadSpaces({
      database,
      taskId: entry.subject,
      spaceIds: value.spaceIds,
    }),
  resetFold: resetTaskReadRestrictions,
})

type TaskDisclosurePort =
  | "result"
  | "return"
  | "delegation"
  | "promotion"
  | "model"

export class TaskDisclosureRefused extends Data.TaggedError(
  "TaskDisclosureRefused",
)<{
  readonly taskId: string
  readonly port: TaskDisclosurePort
  readonly spaceIds: ReadonlyArray<string>
  readonly message: string
}> {}

export class TaskReadRestrictionError extends Data.TaggedError(
  "TaskReadRestrictionError",
)<{
  readonly taskId: string
  readonly message: string
  readonly cause?: unknown
}> {}

function restrictionFailure(taskId: string, message: string) {
  return (cause: unknown) =>
    new TaskReadRestrictionError({ taskId, message, cause })
}

export function taskReadRestriction(taskId: string) {
  return SqliteGatewayDatabase.use((database) =>
    readTaskReadRestriction(database, taskId),
  ).pipe(
    Effect.mapError(
      restrictionFailure(taskId, "The Task's read restriction is unreadable."),
    ),
  )
}

export function spaceProcessorSelection(spaceId: string) {
  return Effect.gen(function* () {
    const view = yield* readCurrentSpaceRules(
      yield* SqliteGatewayDatabase,
      spaceId,
    ).pipe(
      Effect.map((found): SpaceRulesView | null => found),
      Effect.catchIf(
        (cause) =>
          cause.code === "rules_missing" || cause.code === "space_missing",
        () => Effect.succeed(null),
      ),
    )
    const selection = view?.rules.policies.executionDefaults?.processorSelection
    return selection?.mode === "selected"
      ? new Set(selection.processorIds)
      : undefined
  })
}

function processorAllowanceOver(spaceIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    let allowed: Set<string> | undefined
    for (const spaceId of spaceIds) {
      const selection = yield* spaceProcessorSelection(spaceId)
      if (selection === undefined) continue
      allowed =
        allowed === undefined
          ? new Set(selection)
          : new Set(
              [...allowed].filter((processorId) => selection.has(processorId)),
            )
    }
    return allowed
  })
}

export function taskProcessorAllowance(taskId: string) {
  return Effect.gen(function* () {
    const restriction = yield* taskReadRestriction(taskId)
    return { restriction, allowed: yield* processorAllowanceOver(restriction) }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskReadRestrictionError
        ? cause
        : new TaskReadRestrictionError({
            taskId,
            message: "The processors the Task's reads allow are unreadable.",
            cause,
          }),
    ),
  )
}

function recordReadOn(input: {
  readonly taskId: string
  readonly spaceIds: ReadonlyArray<string>
  readonly processorId?: string | null
}) {
  return Effect.gen(function* () {
    if (input.spaceIds.length === 0) return yield* Effect.void
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task))
      return yield* new TaskReadRestrictionError({
        taskId: input.taskId,
        message: "The reading Task is unavailable.",
      })
    const current = yield* taskReadRestriction(input.taskId)
    const held = new Set([task.value.spaceRef.spaceId, ...current])
    const added = combineReadRestrictions(input.spaceIds).filter(
      (spaceId) => !held.has(spaceId),
    )
    if (added.length === 0) return yield* Effect.void
    if (input.processorId !== undefined) {
      const refusedBy: Array<string> = []
      for (const spaceId of added) {
        const selection = yield* spaceProcessorSelection(spaceId)
        if (selection === undefined) continue
        if (input.processorId === null || !selection.has(input.processorId))
          refusedBy.push(spaceId)
      }
      if (refusedBy.length > 0)
        return yield* new TaskDisclosureRefused({
          taskId: input.taskId,
          port: "model",
          spaceIds: refusedBy,
          message: `This Attempt's processor may not receive content from ${refusedBy.join(", ")}, so the read was refused.`,
        })
    }
    const conversations = yield* ConversationReader
    yield* commitTaskEntry({
      journal: yield* Journal,
      place: yield* conversations.placeOfTask(input.taskId),
      taskId: input.taskId,
      author: { kind: "runtime", personId: task.value.identity.personId },
      kind: taskReadKind,
      value: { spaceIds: added },
      content: [],
      idempotencyKey: [TASK_READ, ...current, ...added],
    })
    return yield* Effect.void
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskDisclosureRefused ||
      cause instanceof TaskReadRestrictionError
        ? cause
        : new TaskReadRestrictionError({
            taskId: input.taskId,
            message: "The Task's read could not be recorded.",
            cause,
          }),
    ),
  )
}

export function recordTaskRead(input: {
  readonly taskId: string
  readonly spaceIds: ReadonlyArray<string>
  readonly processorId?: string | null
}) {
  return Effect.gen(function* () {
    if (input.spaceIds.length === 0) return
    const task = yield* (yield* TaskQueryService)
      .getTask(input.taskId)
      .pipe(
        Effect.mapError(
          restrictionFailure(input.taskId, "The reading Task is unreadable."),
        ),
      )
    const workspaceHolder = Option.isSome(task)
      ? task.value.place?.parentWorkspace
      : undefined
    if (workspaceHolder !== undefined)
      yield* recordReadOn({ ...input, taskId: workspaceHolder }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TaskDisclosureRefused
            ? cause
            : new TaskReadRestrictionError({
                taskId: input.taskId,
                message: `Task ${input.taskId} runs in the workspace of Task ${workspaceHolder}, which lands its edits, and the read could not be recorded there, so it was refused.`,
                cause,
              }),
        ),
      )
    yield* recordReadOn(input)
  })
}

export function inheritedReadRestriction(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly fromTaskIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const current = yield* taskReadRestriction(input.taskId)
    const inherited: Array<ReadonlyArray<string>> = []
    const from = [...new Set(input.fromTaskIds)].filter(
      (taskId) => taskId !== input.taskId,
    )
    const database = yield* SqliteGatewayDatabase
    const erased = (taskIds: ReadonlyArray<string>) =>
      taskIds.length === 0
        ? Effect.succeed(new Set<string>())
        : database.db
            .select({ taskId: outerTaskErasures.taskId })
            .from(outerTaskErasures)
            .where(inArray(outerTaskErasures.taskId, [...taskIds]))
            .all()
            .pipe(Effect.map((rows) => new Set(rows.map((row) => row.taskId))))
    const erasedBefore = yield* erased(from)
    for (const taskId of from) {
      if (erasedBefore.has(taskId)) continue
      const read = yield* Effect.gen(function* () {
        const task = yield* queries.getTask(taskId)
        return Option.isNone(task)
          ? undefined
          : combineReadRestrictions(
              [task.value.spaceRef.spaceId],
              yield* taskReadRestriction(taskId),
            )
      }).pipe(
        Effect.catch((cause) =>
          erased([taskId]).pipe(
            Effect.flatMap((gone) =>
              gone.has(taskId) ? Effect.succeed(undefined) : Effect.fail(cause),
            ),
          ),
        ),
      )
      if (read !== undefined) inherited.push(read)
    }
    const held = new Set([input.spaceId, ...current])
    const added = combineReadRestrictions(...inherited).filter(
      (spaceId) => !held.has(spaceId),
    )
    return {
      added,
      allowed: yield* processorAllowanceOver([...current, ...added]),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskReadRestrictionError
        ? cause
        : new TaskReadRestrictionError({
            taskId: input.taskId,
            message:
              "The read restriction of the results the Task consumes is unreadable.",
            cause,
          }),
    ),
  )
}

function newestAttestation(input: {
  readonly spaceId: string
  readonly attested: ReadonlyArray<AttestedReaders>
}) {
  let newest: { at: string; readers: ReadonlySet<string> } | null = null
  for (const entry of input.attested) {
    if (entry.spaceId !== input.spaceId) continue
    if (newest === null || entry.attestedAt > newest.at)
      newest = { at: entry.attestedAt, readers: new Set(entry.readers) }
    else if (entry.attestedAt === newest.at)
      newest = {
        at: newest.at,
        readers: new Set(
          entry.readers.filter((person) => newest?.readers.has(person)),
        ),
      }
  }
  return newest?.readers ?? null
}

function knownReaders<E, R>(input: {
  readonly spaceId: string
  readonly attested: Effect.Effect<ReadonlyArray<AttestedReaders>, E, R>
}) {
  return Effect.gen(function* () {
    const held = yield* readHeldSpaceReaders(
      yield* SqliteGatewayDatabase,
      input.spaceId,
    )
    if (held !== null) return held
    return newestAttestation({
      spaceId: input.spaceId,
      attested: yield* input.attested,
    })
  })
}

export function audienceOf(readers: ReadonlyArray<TaskSpaceReaders>) {
  const [first, ...rest] = readers
  if (first === undefined) return null
  return rest.reduce<ReadonlySet<string>>(
    (people, entry) =>
      new Set(entry.readers.filter((person) => people.has(person))),
    new Set(first.readers),
  )
}

export function widenedAudience<E, R>(input: {
  readonly restriction: ReadonlyArray<string>
  readonly recipients: ReadonlySet<string> | null
  readonly recipientsSpaceId: string
  readonly attested: Effect.Effect<ReadonlyArray<AttestedReaders>, E, R>
}) {
  return Effect.gen(function* () {
    const named = input.restriction.filter(
      (spaceId) => spaceId !== input.recipientsSpaceId,
    )
    if (named.length === 0) return []
    const recipients = input.recipients
    if (recipients === null || recipients.size === 0) return named
    const widened: Array<string> = []
    for (const spaceId of named) {
      const readers = yield* knownReaders({
        spaceId,
        attested: input.attested,
      })
      if (
        readers === null ||
        [...recipients].some((person) => !readers.has(person))
      )
        widened.push(spaceId)
    }
    return widened
  })
}

export function carriedAudience(taskId: string) {
  return SqliteGatewayDatabase.use((database) =>
    Effect.gen(function* () {
      const audience: Array<AttestedReaders> = []
      const visited = new Set<string>()
      let level = [taskId]
      while (level.length > 0) {
        for (const next of level) visited.add(next)
        const places = yield* readTaskPlaces(database, level)
        const following = new Set<string>()
        for (const next of level) {
          const place = places.get(next)
          if (place === undefined) continue
          audience.push(...place.attested)
          for (const below of place.dependsOn)
            if (!visited.has(below)) following.add(below)
        }
        level = [...following]
      }
      return audience
    }),
  )
}

export function taskAudienceReaders(taskId: string) {
  return Effect.gen(function* () {
    const spaceId = (yield* SqliteGatewayDatabase.use((database) =>
      cachedTaskRow(database, taskId),
    ))?.row.spaceId
    if (spaceId === undefined)
      return yield* new TaskReadRestrictionError({
        taskId,
        message: "The Task whose audience is read is unavailable.",
      })
    const attested = yield* Effect.cached(carriedAudience(taskId))
    const readers: Array<TaskSpaceReaders> = []
    for (const readSpaceId of combineReadRestrictions(
      [spaceId],
      yield* taskReadRestriction(taskId),
    )) {
      const known = yield* knownReaders({ spaceId: readSpaceId, attested })
      if (known === null) return null
      readers.push({
        spaceId: readSpaceId,
        readers: [...known].toSorted(compareCanonicalText),
      })
    }
    return readers
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskReadRestrictionError
        ? cause
        : new TaskReadRestrictionError({
            taskId,
            message: "The readers of the Task's Spaces are unreadable.",
            cause,
          }),
    ),
  )
}

export function attestedReaders(input: {
  readonly taskId: string
  readonly spaceIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const attested = yield* Effect.cached(carriedAudience(input.taskId))
    const readers: Array<TaskSpaceReaders> = []
    for (const spaceId of combineReadRestrictions(input.spaceIds)) {
      const known = yield* knownReaders({ spaceId, attested })
      if (known !== null)
        readers.push({
          spaceId,
          readers: [...known].toSorted(compareCanonicalText),
        })
    }
    return readers
  })
}

export function requireTaskDisclosure(input: {
  readonly taskId: string
  readonly targetSpaceId: string
  readonly port: Exclude<TaskDisclosurePort, "model">
  readonly restriction?: ReadonlyArray<string>
  readonly audience?: ReadonlyArray<TaskSpaceReaders>
}) {
  return Effect.gen(function* () {
    const restriction =
      input.restriction ?? (yield* taskReadRestriction(input.taskId))
    const widened = yield* Effect.gen(function* () {
      const recipients =
        input.audience === undefined
          ? yield* readHeldSpaceReaders(
              yield* SqliteGatewayDatabase,
              input.targetSpaceId,
            )
          : audienceOf(input.audience)
      return yield* widenedAudience({
        restriction,
        recipients,
        recipientsSpaceId: input.targetSpaceId,
        attested: yield* Effect.cached(carriedAudience(input.taskId)),
      })
    }).pipe(
      Effect.mapError(
        restrictionFailure(
          input.taskId,
          "The readers of the Spaces this Task read are unreadable.",
        ),
      ),
    )
    if (widened.length > 0)
      return yield* new TaskDisclosureRefused({
        taskId: input.taskId,
        port: input.port,
        spaceIds: widened,
        message: `This Task read content from ${widened.join(", ")}, and Space ${input.targetSpaceId} has readers who cannot read it or readers this computer does not know, so its ${input.port} cannot go there.`,
      })
    return yield* Effect.void
  })
}
