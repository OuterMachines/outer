import { HISTORY_AFTER_COMPACTION } from "@outer/gate/contracts/task-tools"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { journalSubjectCounts } from "#outer/journal/journal-read-cache"
import { carryLeftBehind } from "#outer/fleet/carry-left-behind"
import { awayGivenUpKey, awayStopKey } from "#outer/task/core/away-stop"
import {
  RUNNER_HARNESS_CHECKPOINT_DATA_CHARACTERS,
  RunnerHarnessCheckpointOfAnySizeSchema,
  type RunnerHarnessRebuild,
} from "@outer/invocation-runtime-protocol"
import { toolCallRerunKey } from "@outer/services/tool"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Effect, Option, Predicate, Schema, type Types } from "effect"
import { RECORD_PENDING_POSITION } from "#outer/lead/records-schema"
import { ConversationJournal } from "#outer/conversation/conversation-journal"
import {
  CONVERSATION_TOOL_INTENT,
  conversationModelCallKind,
  conversationToolCallKind,
  conversationToolIntentKind,
  conversationTurnKind,
  messageSentKind,
} from "#outer/conversation/conversation-kinds"
import {
  ConversationHarnessHeadSchema,
  ConversationToolIntentSchema,
  HARNESS_HEAD_RETAINED_CONTEXT_CHARACTERS,
  HARNESS_HEAD_SUMMARY_CHARACTERS,
  type ConversationHarnessHead,
} from "#outer/conversation/conversation-values"
import {
  type ConversationItem,
  type ConversationJournalError,
  ConversationReader,
  modelCallAssistantMessage,
  taskConversationOfHistory,
} from "#outer/conversation/conversation-reader"
import { record } from "#outer/execution-core/record"
import {
  attemptsOfTask,
  resultTakersOfTask,
  storeFailure,
  turnInputsOfTask,
} from "#outer/execution-core/rows"
import type { TaskTurn } from "@outer/gate/contracts/task"
import { dependencyHandInReleaseRef } from "@outer/invocation-kernel/scheduler/internal/attempt-input"
import { recordValue } from "#outer/task/invocation/scheduler-internal/coerce"
import {
  executionAttempts,
  executionHarnessHeads,
} from "#outer/execution-core/schema"
import { CONVERSATION_PROJECTED_VALUES } from "#outer/lead/records-schema"
import {
  type JournalHistoryItem,
  type JournalPositionRange,
  type JournalReadFailure,
  JournalReader,
  type JournalReadRefused,
} from "#outer/journal/read"
import { journalSpaceScope } from "#outer/journal/entry"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { taskAttemptedKind } from "#outer/task/persistence/task-stream"
import {
  raiseTurnStatuses,
  type RaiseTurnStatus,
} from "#outer/task/core/raise-turn-status"
import { consumedTurnLine } from "#outer/task/invocation/scheduler-internal/turn-input"

const HarnessCompactionEventSchema = Schema.Struct({
  type: Schema.Literal("executor.compacted"),
  harness: Schema.String,
  firstKeptEntryId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  retainedContext: Schema.String,
  checkpoint: Schema.optional(RunnerHarnessCheckpointOfAnySizeSchema),
})
export const decodeHarnessCompaction = Schema.decodeUnknownOption(
  HarnessCompactionEventSchema,
)

function fittedHeadText(text: string, limit: number) {
  if (text.length <= limit) return text
  const note = (left: number) =>
    `\n\n[${left} more characters are left out to keep Outer's record of this compaction within ${limit} characters.]`
  const kept = limit - note(text.length).length
  return `${text.slice(0, kept)}${note(text.length - kept)}`
}

function fittedHarnessHead(input: ConversationHarnessHead) {
  const leftOut = [
    ...(input.summary.length > HARNESS_HEAD_SUMMARY_CHARACTERS
      ? [`summary of ${input.summary.length} characters`]
      : []),
    ...(input.retainedContext.length > HARNESS_HEAD_RETAINED_CONTEXT_CHARACTERS
      ? [`retained context of ${input.retainedContext.length} characters`]
      : []),
    ...(input.checkpoint !== undefined &&
    input.checkpoint.data.length > RUNNER_HARNESS_CHECKPOINT_DATA_CHARACTERS
      ? [`checkpoint of ${input.checkpoint.data.length} characters`]
      : []),
  ]
  const { checkpoint, ...rest } = input
  const summary = input.summary.includes(HISTORY_AFTER_COMPACTION)
    ? input.summary
    : `${HISTORY_AFTER_COMPACTION}\n\n${input.summary}`
  const head: ConversationHarnessHead = {
    ...rest,
    summary: fittedHeadText(summary, HARNESS_HEAD_SUMMARY_CHARACTERS),
    retainedContext: fittedHeadText(
      input.retainedContext,
      HARNESS_HEAD_RETAINED_CONTEXT_CHARACTERS,
    ),
    ...(checkpoint === undefined ||
    checkpoint.data.length > RUNNER_HARNESS_CHECKPOINT_DATA_CHARACTERS
      ? {}
      : { checkpoint }),
  }
  return { head, leftOut }
}

function fittedHeadAppend(input: ConversationHarnessHead) {
  return Effect.gen(function* () {
    const conversation = yield* ConversationJournal
    const { db } = yield* SqliteGatewayDatabase
    const fitted = fittedHarnessHead(input)
    if (fitted.leftOut.length > 0)
      yield* Effect.logWarning(
        "A harness's compaction head is larger than Outer records, so it is recorded shortened; a later rebuild of this Task's session reads the shortened head.",
        {
          taskId: input.taskId,
          attemptId: input.attemptId,
          harness: input.harness,
          shortened: fitted.leftOut,
        },
      )
    return Effect.gen(function* () {
      const entry = yield* conversation.commitHarnessHead(fitted.head)
      yield* db
        .insert(executionHarnessHeads)
        .values({ taskId: input.taskId, entryId: entry.entryId })
        .onConflictDoUpdate({
          target: executionHarnessHeads.taskId,
          set: { entryId: entry.entryId },
        })
        .run()
      return entry.entryId
    })
  })
}

export function recordHarnessHead(input: ConversationHarnessHead) {
  return fittedHeadAppend(input).pipe(
    Effect.flatMap((append) =>
      record({ taskId: input.taskId, attemptId: input.attemptId, append }),
    ),
    Effect.mapError(
      storeFailure("The harness's compaction head could not be recorded."),
    ),
  )
}

export function recordIdleHarnessHead(input: ConversationHarnessHead) {
  return fittedHeadAppend(input).pipe(
    Effect.flatten,
    Effect.mapError(
      storeFailure(
        "The harness's compaction head from between its turns could not be recorded.",
      ),
    ),
  )
}

export const decodeAttemptReply = Schema.decodeUnknownOption(
  Schema.Struct({
    attemptId: Schema.String,
    settlement: Schema.Struct({
      terminalOutcome: Schema.Struct({
        kind: Schema.Literal("succeeded"),
        summary: Schema.String,
      }),
    }),
  }),
)

const HANDED_OVER =
  "This Task's conversation so far, from Outer's record of it since its newest compaction. Each paragraph is one entry, oldest first."
const MISSED =
  "What happened in this Task after this session's last turn, from Outer's record of it. Each paragraph is one entry, oldest first."

const MESSAGE_SENT_RESULT = "The message was sent. It is not sent again."

const ENTRY_CHARACTER_LIMIT = 20_000
const HANDED_OVER_CHARACTER_LIMIT = 600_000
const PARAGRAPHS_READ_TOGETHER = 256

function clipped(paragraph: string) {
  return paragraph.length <= ENTRY_CHARACTER_LIMIT
    ? paragraph
    : `${paragraph.slice(0, ENTRY_CHARACTER_LIMIT)} [${paragraph.length - ENTRY_CHARACTER_LIMIT} more characters of this entry are left out]`
}

type Paragraph = {
  readonly position: number
  readonly text: string | undefined
}

type TurnItem = Extract<ConversationItem, { readonly kind: "turn" }>

export type ContextEvent =
  | {
      readonly kind: "reply"
      readonly position: number
      readonly order: number
      readonly attemptId: string
      readonly text: string
    }
  | {
      readonly kind: "intent"
      readonly position: number
      readonly order: number
      readonly attemptId: string
      readonly toolCallId: string
      readonly name: string
      readonly phase: "intent" | "database" | "result"
    }
  | {
      readonly kind: "model_call"
      readonly position: number
      readonly order: number
      readonly attemptId: string
      readonly text: string | undefined
      readonly calls: ReadonlyArray<{
        readonly toolCallId: string
        readonly name: string
      }>
    }
  | {
      readonly kind: "tool_call"
      readonly position: number
      readonly order: number
      readonly attemptId: string
      readonly toolCallId: string
      readonly text: string | undefined
    }
  | {
      readonly kind: "sent"
      readonly position: number
      readonly order: number
      readonly attemptId: string
      readonly toolCallId: string
    }
  | {
      readonly kind: "turn"
      readonly position: number
      readonly order: number
      readonly item: TurnItem
    }

type ParagraphTexts = (
  positions: ReadonlyArray<number>,
) => Effect.Effect<
  ReadonlyMap<number, string> | undefined,
  | JournalReadRefused
  | JournalReadFailure
  | ConversationJournalError
  | Schema.SchemaError
>

function said(
  heading: string,
  paragraphs: ReadonlyArray<Paragraph>,
  texts: ParagraphTexts,
) {
  return Effect.gen(function* () {
    const kept = paragraphs.filter(
      (paragraph) => paragraph.text === undefined || paragraph.text.length > 0,
    )
    const fitted: Array<string | undefined> = kept.map((paragraph) =>
      paragraph.text === undefined ? undefined : clipped(paragraph.text),
    )
    let first = kept.length
    let total = heading.length
    while (first > 0) {
      if (fitted[first - 1] === undefined) {
        const wanted: Array<number> = []
        for (
          let at = first - 1;
          at >= 0 && wanted.length < PARAGRAPHS_READ_TOGETHER;
          at -= 1
        ) {
          const paragraph = kept[at]
          if (paragraph !== undefined && fitted[at] === undefined)
            wanted.push(paragraph.position)
        }
        const read = yield* texts(wanted)
        if (read === undefined) return undefined
        for (let at = first - 1; at >= 0; at -= 1) {
          const paragraph = kept[at]
          if (paragraph === undefined || fitted[at] !== undefined) continue
          const text = read.get(paragraph.position)
          if (text !== undefined) fitted[at] = clipped(text)
        }
      }
      const paragraph = fitted[first - 1]
      if (paragraph === undefined) return undefined
      const next = total + paragraph.length + 2
      if (next > HANDED_OVER_CHARACTER_LIMIT) break
      total = next
      first -= 1
    }
    const shown = [
      ...(first === 0
        ? []
        : [
            `${first} older ${first === 1 ? "entry is" : "entries are"} left out to keep this within the harness's input limit.`,
          ]),
      ...fitted
        .slice(first)
        .flatMap((text) => (text === undefined ? [] : [text])),
    ]
    return kept.length === 0 ? "" : `${heading}\n\n${shown.join("\n\n")}`
  })
}

function foldContext(input: {
  readonly events: ReadonlyArray<ContextEvent>
  readonly own: boolean
  readonly mine: ReadonlySet<string>
  readonly given: ReadonlySet<string>
  readonly queued: ReadonlySet<string>
  readonly took: ReadonlySet<string>
  readonly raiseStatuses: ReadonlyMap<string, RaiseTurnStatus>
  readonly heldBySession: (turnId: string, opening: boolean) => boolean
  readonly handInOf: (turn: TaskTurn) =>
    | { readonly handIn: false }
    | {
        readonly handIn: true
        readonly taken: boolean
        readonly takenHere: boolean
      }
}) {
  const pending = new Map<
    string,
    {
      readonly attemptId: string
      readonly toolCallId: string
      readonly name: string
      readonly outer: boolean
      readonly started: boolean
    }
  >()
  const completed = new Set<string>()
  const recorded = new Set(
    input.events.flatMap((event) =>
      event.kind === "tool_call"
        ? [`${event.attemptId}:${toolCallRerunKey(event.toolCallId)}`]
        : [],
    ),
  )
  const paragraphs: Array<Paragraph> = []
  const turnsAt: Array<{ readonly at: number; readonly turnId: string }> = []
  const heldGiven: Array<string> = []
  const openingTurnId = input.events.find((event) => event.kind === "turn")
    ?.item.value.turnId
  let missedFrom = input.own ? 0 : -1
  const rewrittenAt: Array<number> = []
  let rewrittenGiven = false
  for (const event of input.events) {
    if (event.kind === "reply") {
      paragraphs.push({ position: event.position, text: event.text })
      if (input.mine.has(event.attemptId)) missedFrom = paragraphs.length
      continue
    }
    if (event.kind === "intent") {
      const key = `${event.attemptId}:${toolCallRerunKey(event.toolCallId)}`
      pending.set(key, {
        attemptId: event.attemptId,
        toolCallId: event.toolCallId,
        name: event.name,
        outer: event.phase === "database" || pending.get(key)?.outer === true,
        started: true,
      })
      if (input.mine.has(event.attemptId)) missedFrom = paragraphs.length
      continue
    }
    if (event.kind === "model_call") {
      if (event.text !== undefined) {
        paragraphs.push({ position: event.position, text: event.text })
        for (const call of event.calls)
          pending.set(
            `${event.attemptId}:${toolCallRerunKey(call.toolCallId)}`,
            {
              attemptId: event.attemptId,
              toolCallId: call.toolCallId,
              name: call.name,
              outer: false,
              started: false,
            },
          )
      }
      if (input.mine.has(event.attemptId)) missedFrom = paragraphs.length
      continue
    }
    if (event.kind === "tool_call") {
      completed.add(`${event.attemptId}:${toolCallRerunKey(event.toolCallId)}`)
      paragraphs.push({ position: event.position, text: event.text })
      if (input.mine.has(event.attemptId)) missedFrom = paragraphs.length
      continue
    }
    if (event.kind === "sent") {
      const key = `${event.attemptId}:${toolCallRerunKey(event.toolCallId)}`
      const name = pending.get(key)?.name
      completed.add(key)
      if (recorded.has(key)) continue
      paragraphs.push({
        position: event.position,
        text: canonicalJson({
          toolCallId: event.toolCallId,
          ...(name === undefined ? {} : { name }),
          status: "sent",
          result: MESSAGE_SENT_RESULT,
        }),
      })
      if (input.mine.has(event.attemptId)) missedFrom = paragraphs.length
      continue
    }
    const turn = event.item.turn
    const turnId = event.item.value.turnId
    if (turn === null || input.queued.has(turnId)) continue
    if (input.given.has(turnId)) {
      if (input.heldBySession(turnId, turnId === openingTurnId)) {
        heldGiven.push(turnId)
        missedFrom = paragraphs.length
        const raiseStatus = input.raiseStatuses.get(turnId)
        if (raiseStatus !== undefined && !raiseStatus.actionable)
          rewrittenGiven = true
      }
      continue
    }
    const handIn = input.handInOf(turn)
    if (handIn.handIn && !handIn.taken) continue
    const raiseStatus = input.raiseStatuses.get(turnId)
    const overrideText =
      raiseStatus !== undefined && !raiseStatus.actionable
        ? raiseStatus.endedNotice
        : undefined
    if (overrideText !== undefined) rewrittenAt.push(paragraphs.length)
    turnsAt.push({ at: paragraphs.length, turnId })
    paragraphs.push({
      position: event.position,
      text: consumedTurnLine(
        { turn, attached: event.item.attached },
        overrideText,
      ),
    })
    if (
      input.took.has(turnId) ||
      input.heldBySession(turnId, turnId === openingTurnId) ||
      (handIn.handIn && handIn.takenHere)
    )
      missedFrom = paragraphs.length
  }
  const interrupted = [...pending].flatMap(([key, call]) =>
    completed.has(key)
      ? []
      : [
          {
            mine: input.mine.has(call.attemptId),
            line: canonicalJson({
              toolCallId: call.toolCallId,
              name: call.name,
              status: "interrupted",
              result: !call.started
                ? "This call was requested but did not start. It is not rerun."
                : call.outer
                  ? "This Outer database call did not commit and did not run. It is not rerun."
                  : "This call was interrupted without a result and may have run. Check its effect before making a new call. It is not rerun.",
            }),
          },
        ],
  )
  const heldTurns = [
    ...heldGiven,
    ...turnsAt.flatMap((turn) => (turn.at < missedFrom ? [turn.turnId] : [])),
  ]
  const rewrittenBeforeMissed =
    rewrittenGiven || rewrittenAt.some((index) => index < missedFrom)
  return {
    paragraphs,
    interrupted,
    missedFrom,
    heldTurns,
    rewrittenBeforeMissed,
  }
}

function eventsOfItems(input: {
  readonly taskId: string
  readonly rows: ReadonlyArray<{
    readonly position: number
    readonly order: number
    readonly item: JournalHistoryItem
  }>
}) {
  return Effect.gen(function* () {
    const items = yield* taskConversationOfHistory({
      taskId: input.taskId,
      history: input.rows.map((row) => row.item),
    })
    const itemOf = new Map(items.map((item) => [item.entry.entryId, item]))
    const events: Array<ContextEvent> = []
    for (const { position, order, item: row } of input.rows) {
      if (row.status !== "read") continue
      if (row.entry.kind === taskAttemptedKind.kind) {
        const replied = decodeAttemptReply(
          row.content.get(row.entry.content[0] ?? ""),
        )
        if (Option.isNone(replied)) continue
        events.push({
          kind: "reply",
          position,
          order,
          attemptId: replied.value.attemptId,
          text: canonicalJson({
            role: "assistant",
            content: [
              {
                kind: "text",
                text: replied.value.settlement.terminalOutcome.summary,
              },
            ],
          }),
        })
        continue
      }
      if (row.entry.kind === CONVERSATION_TOOL_INTENT) {
        const intent = yield* Schema.decodeUnknownEffect(
          ConversationToolIntentSchema,
        )(row.entry.value)
        events.push({
          kind: "intent",
          position,
          order,
          attemptId: intent.attemptId,
          toolCallId: intent.toolCallId,
          name: intent.toolName,
          phase: intent.phase,
        })
        continue
      }
      const item = itemOf.get(row.entry.entryId)
      if (item === undefined) continue
      if (item.kind === "model_call") {
        const answered =
          item.response !== null && item.response.stopReason !== "error"
            ? item.response
            : undefined
        events.push({
          kind: "model_call",
          position,
          order,
          attemptId: item.value.attemptId,
          text:
            answered === undefined
              ? undefined
              : canonicalJson(modelCallAssistantMessage(answered)),
          calls:
            answered === undefined
              ? []
              : answered.toolCalls.map((call) => ({
                  toolCallId: call.toolCallId,
                  name: call.name,
                })),
        })
      } else if (item.kind === "tool_call")
        events.push({
          kind: "tool_call",
          position,
          order,
          attemptId: item.value.attemptId,
          toolCallId: item.value.toolCallId,
          text: toolCallParagraph(item),
        })
      else if (item.kind === "message" && item.value.taskId === input.taskId)
        events.push({
          kind: "sent",
          position,
          order,
          attemptId: item.value.attemptId,
          toolCallId: item.value.toolCallId,
        })
      else if (item.kind === "turn")
        events.push({ kind: "turn", position, order, item })
    }
    return events
  })
}

function toolCallParagraph(
  item: Extract<ConversationItem, { readonly kind: "tool_call" }>,
) {
  return canonicalJson({
    toolCallId: item.value.toolCallId,
    name: item.value.name,
    inputs: item.inputs,
    outputs: item.outputs,
  })
}

const decodeProjectedIntents = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Tuple([
      Schema.NonEmptyString,
      Schema.NonEmptyString,
      Schema.NonEmptyString,
      Schema.Literals(["intent", "database", "result"]),
      Schema.NonEmptyString,
    ]),
  ),
)

const decodeProjectedToolCalls = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Tuple([
      Schema.NonEmptyString,
      Schema.NonEmptyString,
      Schema.Unknown,
      Schema.Unknown,
      Schema.NonEmptyString,
    ]),
  ),
)

const byFeedOrder = (left: ContextEvent, right: ContextEvent) =>
  left.order - right.order || left.position - right.position

function projectedContext(input: {
  readonly taskId: string
  readonly scope: ReturnType<typeof journalSpaceScope>
  readonly afterEntryId: string | undefined
  readonly range: JournalPositionRange | undefined
  readonly known: ReadonlyMap<number, string>
}) {
  return Effect.gen(function* () {
    const journal = yield* JournalReader
    const reader = { kind: "task" as const, taskId: input.taskId }
    const projected = yield* journal.linearProjection({
      reader,
      scope: input.scope,
      group: "conversation",
      subject: input.taskId,
      afterEntryId: input.afterEntryId,
      positions: input.range,
      recordSchemaVersions: [
        ...conversationToolIntentKind.recordSchemaVersions,
        ...conversationToolCallKind.recordSchemaVersions,
        ...messageSentKind.recordSchemaVersions,
      ],
      values: CONVERSATION_PROJECTED_VALUES,
    })
    if (projected === undefined) return undefined
    const intentRows = projected.filter(
      (row) =>
        row.recordSchemaVersion ===
        conversationToolIntentKind.recordSchemaVersion,
    )
    const toolCallRows = projected.filter(
      (row) =>
        row.recordSchemaVersion ===
        conversationToolCallKind.recordSchemaVersion,
    )
    const sentRows = projected.filter(
      (row) => row.recordSchemaVersion === messageSentKind.recordSchemaVersion,
    )
    if (
      intentRows.length + toolCallRows.length + sentRows.length !==
      projected.length
    )
      return undefined
    const intents = decodeProjectedIntents(intentRows.map((row) => row.values))
    const toolCalls = decodeProjectedToolCalls(
      toolCallRows.map((row) => row.values),
    )
    const sent = decodeProjectedToolCalls(sentRows.map((row) => row.values))
    if (
      Option.isNone(intents) ||
      Option.isNone(toolCalls) ||
      Option.isNone(sent)
    )
      return undefined
    const events: Array<ContextEvent> = []
    intentRows.forEach((row, at) => {
      const intent = intents.value[at]
      if (intent === undefined) return
      const [attemptId, toolCallId, name, phase] = intent
      events.push({
        kind: "intent",
        position: row.position,
        order: row.order,
        attemptId,
        toolCallId,
        name,
        phase,
      })
    })
    toolCallRows.forEach((row, at) => {
      const call = toolCalls.value[at]
      if (call === undefined || call[4] !== input.taskId) return
      events.push({
        kind: "tool_call",
        position: row.position,
        order: row.order,
        attemptId: call[0],
        toolCallId: call[1],
        text: undefined,
      })
    })
    sentRows.forEach((row, at) => {
      const message = sent.value[at]
      if (message === undefined || message[4] !== input.taskId) return
      events.push({
        kind: "sent",
        position: row.position,
        order: row.order,
        attemptId: message[0],
        toolCallId: message[1],
      })
    })
    const rare = yield* journal.entriesAt({
      reader,
      scope: input.scope,
      group: "conversation",
      subject: input.taskId,
      afterEntryId: input.afterEntryId,
      range: input.range,
      recordSchemaVersions: [
        ...taskAttemptedKind.recordSchemaVersions,
        ...conversationTurnKind.recordSchemaVersions,
        ...conversationModelCallKind.recordSchemaVersions,
      ],
    })
    events.push(...(yield* eventsOfItems({ taskId: input.taskId, rows: rare })))
    events.sort(byFeedOrder)
    const known = new Map(input.known)
    const texts: ParagraphTexts = (positions) =>
      Effect.gen(function* () {
        const unread = positions.filter((position) => !known.has(position))
        if (unread.length > 0) {
          const read = yield* journal.entriesAt({
            reader,
            scope: input.scope,
            group: "conversation",
            subject: input.taskId,
            recordSchemaVersions: conversationToolCallKind.recordSchemaVersions,
            positions: unread,
          })
          for (const event of yield* eventsOfItems({
            taskId: input.taskId,
            rows: read,
          }))
            if (event.kind === "tool_call" && event.text !== undefined)
              known.set(event.position, event.text)
        }
        const found = new Map<number, string>()
        for (const position of positions) {
          const text = known.get(position)
          if (text === undefined) return undefined
          found.set(position, text)
        }
        return found
      })
    return { events, texts, known }
  })
}

export type HarnessSessionHeld = {
  readonly attempts: ReadonlySet<string>
  readonly excluded: ReadonlySet<string>
}

export function attemptInHarnessSession(input: {
  readonly attempt: {
    readonly attemptId: string
    readonly executorId: string | null
    readonly computerId: string
  }
  readonly executorId: string
  readonly computerId: string
  readonly session: HarnessSessionHeld | undefined
}) {
  return (
    input.session?.attempts.has(input.attempt.attemptId) === true ||
    (input.attempt.executorId === input.executorId &&
      input.attempt.computerId === input.computerId &&
      input.session?.excluded.has(input.attempt.attemptId) !== true)
  )
}

function heldKeyOf(session: HarnessSessionHeld | undefined) {
  return session === undefined
    ? ""
    : canonicalJson({
        attempts: [...session.attempts].toSorted(),
        excluded: [...session.excluded].toSorted(),
      })
}

export type HarnessContextCarry = {
  readonly taskId: string
  readonly executorId: string
  readonly computerId: string
  readonly held: string
  readonly afterEntryId: string | undefined
  readonly through: number
  readonly rewrites: number
  readonly attempts: ReadonlySet<string>
  readonly events: ReadonlyArray<ContextEvent>
  readonly known: ReadonlyMap<number, string>
}

const decodeStoppedView = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      settlement: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            pausedBy: Schema.optional(
              Schema.Struct({ commandKey: Schema.String }),
            ),
          }),
        ),
      ),
    }),
  ),
)

type RebuildInput = {
  readonly taskId: string
  readonly attemptId: string
  readonly executorId: string
  readonly computerId: string
  readonly given: ReadonlyArray<string>
  readonly session?: HarnessSessionHeld | undefined
}

export function rebuildHarnessContext(
  input: RebuildInput & {
    readonly carried?: HarnessContextCarry | undefined
  },
) {
  return rebuildCarrying({ ...input, carries: false }).pipe(
    Effect.map(({ rebuilt, heldTurns }) => ({ rebuilt, heldTurns })),
  )
}

export function rebuildHarnessContextAhead(input: Omit<RebuildInput, "given">) {
  return rebuildCarrying({ ...input, given: [], carries: true })
}

function rebuildCarrying(
  input: RebuildInput & {
    readonly carried?: HarnessContextCarry | undefined
    readonly carries: boolean
  },
) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const conversations = yield* ConversationReader
    const journal = yield* JournalReader
    const taskId = input.taskId
    const headRow = yield* db
      .select()
      .from(executionHarnessHeads)
      .where(eq(executionHarnessHeads.taskId, taskId))
      .get()
    let head: ConversationHarnessHead | undefined
    if (headRow !== undefined) {
      const entry = yield* journal.entry({
        reader: { kind: "task", taskId },
        entryId: headRow.entryId,
      })
      if (entry === null)
        return yield* Effect.fail(
          new Error("The newest harness head is unavailable."),
        )
      head = yield* Schema.decodeUnknownEffect(ConversationHarnessHeadSchema)(
        entry.entry.value,
      )
    }
    const own = head?.harness === input.executorId
    const checkpoint = own ? head?.checkpoint : undefined
    const readable =
      head !== undefined &&
      (own || head.checkpoint === undefined || head.summary.length > 0)
    const afterEntryId = readable ? headRow?.entryId : undefined
    const summary =
      head === undefined || !readable || checkpoint !== undefined
        ? []
        : [head.summary, head.retainedContext]
    const place = yield* conversations.placeOfTask(taskId)
    const scope = journalSpaceScope(place.spaceId)
    const rewrites = journalSubjectCounts(
      yield* SqliteGatewayDatabase,
      "space",
      place.spaceId,
      taskId,
    ).rolledBack
    const attempts = yield* attemptsOfTask(taskId)
    const ranInThisSession = attempts.filter((attempt) =>
      attemptInHarnessSession({
        attempt,
        executorId: input.executorId,
        computerId: input.computerId,
        session: input.session,
      }),
    )
    const mine = new Set(ranInThisSession.map((attempt) => attempt.attemptId))
    const given = new Set(input.given)
    const turnInputs = yield* turnInputsOfTask(taskId)
    const queued = new Set(
      turnInputs.flatMap((row) => (row.state === "queued" ? [row.ref] : [])),
    )
    const took = new Set(
      turnInputs.flatMap((row) =>
        row.attemptId === input.attemptId ? [row.ref] : [],
      ),
    )
    const waitedHere = new Set(
      ranInThisSession.flatMap((attempt) =>
        attempt.attemptId !== input.attemptId && attempt.outcome === "waiting"
          ? [attempt.attemptId]
          : [],
      ),
    )
    const sessionAttempts = new Set(
      ranInThisSession.flatMap((attempt) =>
        attempt.attemptId === input.attemptId ? [] : [attempt.attemptId],
      ),
    )
    const stoppedAwayHere = new Set(
      (sessionAttempts.size === 0
        ? []
        : yield* db
            .select({
              attemptId: executionAttempts.attemptId,
              viewJson: executionAttempts.viewJson,
            })
            .from(executionAttempts)
            .where(
              and(
                eq(executionAttempts.taskId, taskId),
                inArray(executionAttempts.attemptId, [...sessionAttempts]),
                sql`json_extract(${executionAttempts.viewJson}, '$.settlement.pausedBy.commandKey') like 'away%'`,
              ),
            )
            .all()
      ).flatMap((row) =>
        sessionAttempts.has(row.attemptId) &&
        Option.match(decodeStoppedView(row.viewJson ?? ""), {
          onNone: () => false,
          onSome: (view) =>
            view.settlement?.pausedBy?.commandKey ===
              awayStopKey(row.attemptId) ||
            view.settlement?.pausedBy?.commandKey ===
              awayGivenUpKey(row.attemptId),
        })
          ? [row.attemptId]
          : [],
      ),
    )
    const deliveredBy = new Map(
      turnInputs.flatMap((row) =>
        row.attemptId === null ? [] : [[row.ref, row.attemptId] as const],
      ),
    )
    const pickedUpAt = new Map(
      ranInThisSession.flatMap((attempt) =>
        attempt.attemptId !== input.attemptId && attempt.resumedAt !== null
          ? [[attempt.attemptId, attempt.resumedAt] as const]
          : [],
      ),
    )
    const consumedAtOf = new Map(
      turnInputs.flatMap((row) =>
        row.attemptId === null ? [] : [[row.ref, row.consumedAt] as const],
      ),
    )
    const reliedOn = new Map<string, Set<string>>()
    const firstAttemptId = attempts[0]?.attemptId
    const goalTakenBy =
      firstAttemptId !== undefined && mine.has(firstAttemptId)
        ? firstAttemptId
        : undefined
    const heldBySession = (turnId: string, opening: boolean) => {
      const delivered = deliveredBy.get(turnId)
      const by = delivered ?? (opening ? goalTakenBy : undefined)
      if (by === undefined) return false
      const resumedAt = pickedUpAt.get(by)
      const consumedAt =
        delivered === undefined
          ? resumedAt
          : (consumedAtOf.get(turnId) ?? undefined)
      const pickedUp =
        resumedAt !== undefined &&
        consumedAt !== undefined &&
        consumedAt <= resumedAt
      if (!waitedHere.has(by) && !pickedUp && !stoppedAwayHere.has(by))
        return false
      const refs = reliedOn.get(by) ?? new Set<string>()
      if (delivered !== undefined && !waitedHere.has(by)) refs.add(turnId)
      reliedOn.set(by, refs)
      return true
    }
    let heldTurns: ReadonlyArray<string> = []
    const resultTakers = yield* resultTakersOfTask(taskId)
    const handInOf = (turn: TaskTurn) => {
      const steering = recordValue(recordValue(turn.metadata).steering)
      const ref = dependencyHandInReleaseRef(
        Predicate.isString(steering.commandKey)
          ? steering.commandKey
          : undefined,
      )
      if (ref === undefined) return { handIn: false as const }
      const takenBy = resultTakers.get(ref)
      return {
        handIn: true as const,
        taken:
          takenBy !== undefined &&
          Predicate.isString(steering.targetAttemptId) &&
          takenBy === steering.targetAttemptId,
        takenHere: takenBy === input.attemptId,
      }
    }
    const saved = ranInThisSession.some(
      (attempt) => attempt.attemptId !== input.attemptId,
    )
    const noted = yield* carryLeftBehind(taskId)
    const leftBehind =
      noted !== undefined &&
      attempts.every(
        (attempt) =>
          attempt.computerId !== input.computerId ||
          attempt.endedAt === null ||
          attempt.endedAt < noted.at,
      )
        ? noted.note
        : undefined
    const database = yield* SqliteGatewayDatabase
    const handedOver = (
      events: ReadonlyArray<ContextEvent>,
      texts: ParagraphTexts,
    ) =>
      Effect.gen(function* () {
        const raiseStatuses = yield* raiseTurnStatuses({
          database,
          taskId,
          turns: events.flatMap((event) =>
            event.kind === "turn" && event.item.turn !== null
              ? [event.item.turn]
              : [],
          ),
        })
        const folded = foldContext({
          events,
          own,
          mine,
          given,
          queued,
          took,
          raiseStatuses,
          heldBySession,
          handInOf,
        })
        const everything = yield* said(
          HANDED_OVER,
          [
            ...(leftBehind === undefined
              ? []
              : [{ position: 0, text: leftBehind }]),
            ...summary.map((text) => ({ position: 0, text })),
            ...folded.paragraphs,
            ...folded.interrupted.map((call) => ({
              position: 0,
              text: call.line,
            })),
          ],
          texts,
        )
        if (everything === undefined) return undefined
        const handOver: Types.Mutable<RunnerHarnessRebuild> = {
          text: everything,
        }
        if (saved && !folded.rewrittenBeforeMissed) {
          heldTurns = folded.heldTurns
          const missed =
            folded.missedFrom === -1
              ? everything
              : yield* said(
                  MISSED,
                  [
                    ...(leftBehind === undefined
                      ? []
                      : [{ position: 0, text: leftBehind }]),
                    ...folded.paragraphs.slice(folded.missedFrom),
                    ...folded.interrupted.flatMap((call) =>
                      call.mine ? [] : [{ position: 0, text: call.line }],
                    ),
                  ],
                  texts,
                )
          if (missed === undefined) return undefined
          handOver.missed = missed
          if (reliedOn.size > 0)
            handOver.heldBy = [...reliedOn]
              .toSorted(([left], [right]) => left.localeCompare(right))
              .map(([attemptId, refs]) => ({
                attemptId,
                refs: [...refs].toSorted(),
              }))
        }
        if (checkpoint !== undefined) handOver.checkpoint = checkpoint
        return handOver
      })
    const carried =
      input.carried !== undefined &&
      input.carried.taskId === taskId &&
      input.carried.executorId === input.executorId &&
      input.carried.computerId === input.computerId &&
      input.carried.held === heldKeyOf(input.session) &&
      input.carried.afterEntryId === afterEntryId &&
      input.carried.rewrites === rewrites &&
      attempts.every(
        (attempt) =>
          attempt.attemptId === input.attemptId ||
          input.carried?.attempts.has(attempt.attemptId) === true,
      )
        ? input.carried
        : undefined
    const through =
      input.carries && attempts.every((attempt) => attempt.outcome !== null)
        ? yield* journal.newestPosition({
            reader: { kind: "task", taskId },
            scope,
            group: "conversation",
            subject: taskId,
          })
        : undefined
    const read = yield* projectedContext({
      taskId,
      scope,
      afterEntryId,
      range:
        carried !== undefined
          ? { after: carried.through }
          : through === undefined
            ? undefined
            : { through },
      known: carried?.known ?? new Map(),
    })
    const projected =
      read === undefined || carried === undefined
        ? read
        : {
            ...read,
            events: [...carried.events, ...read.events].sort(byFeedOrder),
          }
    const fromProjection =
      projected === undefined
        ? undefined
        : yield* handedOver(projected.events, projected.texts)
    if (projected !== undefined && fromProjection !== undefined)
      return {
        rebuilt: fromProjection,
        heldTurns,
        carry:
          through === undefined ||
          projected.events.some(
            (event) => event.order >= RECORD_PENDING_POSITION,
          )
            ? undefined
            : ({
                taskId,
                executorId: input.executorId,
                computerId: input.computerId,
                held: heldKeyOf(input.session),
                afterEntryId,
                through,
                rewrites,
                attempts: new Set(attempts.map((attempt) => attempt.attemptId)),
                events: projected.events,
                known: projected.known,
              } satisfies HarnessContextCarry),
      }
    const suffix = yield* journal.history({
      reader: { kind: "task", taskId },
      scope,
      group: "conversation",
      subject: taskId,
      afterEntryId,
    })
    const whole = yield* handedOver(
      yield* eventsOfItems({
        taskId,
        rows: suffix.map((item, position) => ({
          position,
          order: position,
          item,
        })),
      }),
      () => Effect.succeed(undefined),
    )
    if (whole === undefined)
      return yield* Effect.fail(
        new Error("The Task's conversation could not be handed over."),
      )
    return { rebuilt: whole, heldTurns, carry: undefined }
  }).pipe(
    Effect.mapError(
      storeFailure(
        "The Task's conversation could not be read from its Journal.",
      ),
    ),
  )
}
