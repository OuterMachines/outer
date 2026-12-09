import type { JournalAuthorInput } from "#outer/journal/journal-service"
import type {
  FleetFactJsonValue,
  FleetFactRef,
  FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type { TaskRewindBoundary } from "@outer/gate/contracts/task-tree"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { CONVERSATION_TURN } from "#outer/conversation/conversation-kinds"
import { ConversationTurnSchema } from "#outer/conversation/conversation-values"
import {
  JOURNAL_ENTRY_REF_PREFIX,
  journalRefusal,
  requireJournalCause,
  rejectedJournalEntry,
  journalSpaceScope,
  type JournalEntry,
  journalReadableRecordSchemaVersions,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { defineJournalKind } from "#outer/journal/registry"
import { replacesPreviousRevision } from "#outer/journal/mergeable-setting"
import { readAuthorEntries } from "#outer/journal/record-reads"
import {
  rewindOutranks,
  TASK_REWIND_SET,
  TASK_REWIND_SET_VERSION,
  TaskRewoundSchema,
  taskRewoundOf,
  type TaskRewound,
} from "#outer/roots/task-rewound"
import { taskTitleCauses, taskTitleHead } from "#outer/roots/task-title"

const decodeTurn = Schema.decodeUnknownEffect(ConversationTurnSchema, {
  onExcessProperty: "error",
})

const refuse = (message: string) =>
  Effect.fail(journalRefusal("domain_refused", message))

function sameScope(left: JournalEntry, right: JournalEntry) {
  return canonicalJson(left.scope) === canonicalJson(right.scope)
}

export const taskRewindSetKind = defineJournalKind({
  kind: TASK_REWIND_SET,
  version: TASK_REWIND_SET_VERSION,
  group: "task_settings",
  scope: "space",
  disclosure: "private",
  consumer:
    "The rewind a person sees in the root Task's conversation, the processor context that leaves the rewound span out of the next model call (concurrent rewinds of one Task both stay as history and the fold keeps one), the rewind command's retry returning its recorded outcome, and a citation into a rewound span.",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space shows the rewind in the root Task's conversation and leaves the rewound span out of the next model call, wherever it runs, while the computer that recorded the rewind is asleep.",
  },
  schema: TaskRewoundSchema,
  subject: (value) => Effect.succeed(value.rootId),
  validate: ({ entry, value }) => {
    const change = entry.changes[0]
    const cites = (factId: string) =>
      entry.causes.some((cause) => cause.factId === factId)
    return entry.content.length === 0 &&
      entry.changes.length === 1 &&
      change !== undefined &&
      change.ref === value.boundary.parentTaskId &&
      (change.from === null) === (value.revision === 1) &&
      (change.from === null || cites(change.from)) &&
      cites(change.to) &&
      value.boundary.sourceEvidenceRef.evidenceId ===
        `${JOURNAL_ENTRY_REF_PREFIX}${change.to}`
      ? Effect.void
      : refuse(
          "A rewind names the turn entry it cuts to and the rewind of the same Task it replaces, one revision lower, and carries no content.",
        )
  },
  summary: ({ value }) =>
    `Rewound Task ${value.boundary.parentTaskId} to before turn ${value.boundary.cutTurnId}.`,
  fold: ({ entry, value, causes }) =>
    Effect.gen(function* () {
      const change = entry.changes[0]
      if (change === undefined)
        return yield* refuse("A rewind names the turn entry it cuts to.")
      const cut = yield* requireJournalCause(entry, causes, change.to)
      const turn =
        cut.kind !== CONVERSATION_TURN ||
        cut.subject !== value.boundary.parentTaskId ||
        !sameScope(cut, entry)
          ? undefined
          : yield* decodeTurn(cut.value).pipe(
              Effect.mapError((cause) =>
                journalRefusal(
                  "invalid_entry",
                  "The rewind's cut turn is not an exact turn.",
                  cause,
                ),
              ),
            )
      if (
        turn === undefined ||
        turn.rootId !== value.rootId ||
        turn.taskId !== value.boundary.parentTaskId ||
        turn.turnId !== value.boundary.cutTurnId
      )
        return yield* rejectedJournalEntry(
          entry.entryId,
          "A rewind's authority is the turn entry it cuts to, on the rewound Task's stream in the root Task's Space.",
        )
      if (change.from === null) return yield* Effect.void
      const replaced = yield* requireJournalCause(entry, causes, change.from)
      const prior =
        replaced.subject !== entry.subject || !sameScope(replaced, entry)
          ? []
          : yield* taskRewoundOf(replaced)
      const previous = prior[0]
      if (
        previous === undefined ||
        previous.boundary.parentTaskId !== value.boundary.parentTaskId ||
        !replacesPreviousRevision(previous.revision, value.revision)
      )
        return yield* rejectedJournalEntry(
          entry.entryId,
          "A rewind replaces the rewind of the same Task one revision lower.",
        )
      return yield* Effect.void
    }),
  resetFold: () => Effect.void,
})

function currentRewind(input: {
  readonly rootId: string
  readonly spaceId: string
  readonly parentTaskId: string
}) {
  return Effect.gen(function* () {
    const entries = yield* readAuthorEntries({
      database: yield* SqliteGatewayDatabase,
      scope: journalSpaceScope(input.spaceId),
      group: "task_settings",
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        TASK_REWIND_SET,
        TASK_REWIND_SET_VERSION,
      ),
      subject: input.rootId,
    })
    let current:
      | { readonly entry: JournalEntry; readonly value: TaskRewound }
      | undefined
    for (const entry of entries)
      for (const value of yield* taskRewoundOf(entry))
        if (
          value.boundary.parentTaskId === input.parentTaskId &&
          (current === undefined || rewindOutranks({ entry, value }, current))
        )
          current = { entry, value }
    return current
  })
}

export function rewindRoot<E, R>(input: {
  readonly rootId: string
  readonly spaceId: string
  readonly owner: FleetOwnerRef
  readonly author: JournalAuthorInput
  readonly idempotencyKey: string
  readonly input: FleetFactJsonValue
  readonly decide: Effect.Effect<
    {
      readonly childTaskId: string | null
      readonly boundary: TaskRewindBoundary
      readonly cutTurnEntryId: string
      readonly causes: ReadonlyArray<FleetFactRef>
    },
    E,
    R
  >
}) {
  return Effect.gen(function* () {
    const journal = yield* Journal
    return yield* journal.commit({
      owner: input.owner,
      spaceId: input.spaceId,
      kind: taskRewindSetKind.kind,
      subject: input.rootId,
      idempotencyKey: input.idempotencyKey,
      input: input.input,
      author: input.author,
      decide: Effect.gen(function* () {
        const decided = yield* input.decide
        const replaced = yield* currentRewind({
          rootId: input.rootId,
          spaceId: input.spaceId,
          parentTaskId: decided.boundary.parentTaskId,
        })
        const head = yield* taskTitleHead({ taskId: input.rootId })
        return [
          {
            kind: taskRewindSetKind,
            value: yield* taskRewindSetKind.encode({
              rootId: input.rootId,
              revision: (replaced?.value.revision ?? 0) + 1,
              childTaskId: decided.childTaskId,
              boundary: decided.boundary,
            }),
            changes: [
              {
                ref: decided.boundary.parentTaskId,
                from: replaced?.entry.entryId ?? null,
                to: decided.cutTurnEntryId,
              },
            ],
            causes: [
              ...decided.causes,
              ...(replaced === undefined
                ? []
                : [
                    {
                      factId: replaced.entry.entryId,
                      payloadDigest: replaced.entry.entryId,
                    },
                  ]),
              ...taskTitleCauses(head),
            ],
            content: [],
          },
        ]
      }),
    })
  })
}
