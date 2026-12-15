import type { TaskView } from "@outer/gate/contracts/task"
import type {
  TaskForkTurns,
  TaskForkedTurn,
  TaskForkedTurns,
} from "@outer/gate/contracts/task-execution"
import { Effect } from "effect"
import type {
  ConversationItem,
  ConversationJournalError,
  ConversationReaderApi,
} from "#outer/conversation/conversation-reader"
import { attachedFileLines } from "#outer/conversation/turn-attachments"
import { turnText } from "#outer/conversation/turn-text"
import type { JournalHistoryReader } from "#outer/journal/read"
import { callEndOf } from "#outer/task/core/call-end"
import { turnRaiseRef } from "#outer/task/core/raise-turn-status"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

type CopiedTurn = {
  readonly taskId: string
  readonly at: number
  readonly turn: TaskForkedTurn
}

function copiedTurns(
  items: ReadonlyArray<ConversationItem>,
): ReadonlyArray<CopiedTurn> {
  return items.flatMap((item): ReadonlyArray<CopiedTurn> => {
    if (item.kind === "turn") {
      if (item.turn !== null && callEndOf(item.turn) !== undefined) return []
      if (item.turn !== null && turnRaiseRef(item.turn) !== undefined) return []
      const text = redactCredentialTextForModel(
        [
          item.turn === null ? item.summary : turnText(item.turn.submission),
          ...attachedFileLines(item.attached),
        ]
          .join("\n")
          .trim(),
      )
      const speaker = item.turn?.origin.kind === "system" ? "task" : "person"
      return text.length > 0
        ? [
            {
              taskId: item.value.taskId,
              at: Date.parse(item.entry.authoredAt),
              turn: { speaker, text },
            },
          ]
        : []
    }
    if (item.kind === "message") {
      const text = redactCredentialTextForModel(
        (item.content?.text ?? item.summary).trim(),
      )
      return text.length > 0
        ? [
            {
              taskId: item.value.taskId,
              at: Date.parse(item.entry.authoredAt),
              turn: { speaker: "task", text },
            },
          ]
        : []
    }
    return []
  })
}

export function creatorConversation(input: {
  readonly conversations: Pick<ConversationReaderApi, "threadConversation">
  readonly creator: Pick<TaskView, "taskId" | "rootRef">
}): Effect.Effect<ReadonlyArray<TaskForkedTurn>, Error> {
  return input.conversations
    .threadConversation({
      taskId: input.creator.taskId,
      reader: { kind: "task", taskId: input.creator.taskId },
    })
    .pipe(
      Effect.map((thread) =>
        copiedTurns(thread.items).map((copied) => copied.turn),
      ),
      Effect.mapError(
        (cause) =>
          new Error(
            `The creating Task's conversation could not be read to copy its turns: ${cause.message}`,
          ),
      ),
    )
}

export function recentConversation(input: {
  readonly conversations: Pick<ConversationReaderApi, "threadConversation">
  readonly rootId: string
  readonly reader: JournalHistoryReader
  readonly turns: TaskForkTurns
}): Effect.Effect<TaskForkedTurns | undefined, ConversationJournalError> {
  return input.conversations
    .threadConversation({
      taskId: input.rootId,
      reader: input.reader,
    })
    .pipe(
      Effect.map((thread) => {
        const copied = copiedTurns(thread.items)
        const latest = copied.at(-1)
        return latest === undefined
          ? undefined
          : forkedTurns({
              fromTaskId: latest.taskId,
              turns: input.turns,
              conversation: copied.map((entry) => entry.turn),
            })
      }),
      Effect.catchIf(
        (cause) => cause.code === "place_missing",
        () => Effect.succeed(undefined),
      ),
    )
}

export function settledConversation(input: {
  readonly conversations: Pick<ConversationReaderApi, "threadConversation">
  readonly settled: Pick<
    TaskView,
    "taskId" | "content" | "forkTurns" | "settlement"
  >
  readonly reader: JournalHistoryReader
  readonly omitTurnIds?: ReadonlyArray<string>
}): Effect.Effect<TaskForkedTurns | undefined, ConversationJournalError> {
  const { settled } = input
  return input.conversations
    .threadConversation({ taskId: settled.taskId, reader: input.reader })
    .pipe(
      Effect.map((thread) => thread.items),
      Effect.catchIf(
        (cause) => cause.code === "place_missing",
        () => Effect.succeed<ReadonlyArray<ConversationItem>>([]),
      ),
      Effect.map((items) => {
        const said = copiedTurns(
          items.filter(
            (item) =>
              item.kind !== "turn" ||
              !input.omitTurnIds?.includes(item.value.turnId),
          ),
        )
        const sent = new Set(
          said.flatMap((copied) =>
            copied.turn.speaker === "task" ? [copied.turn.text] : [],
          ),
        )
        const answered = settled.content.outputs.flatMap(
          (output): ReadonlyArray<CopiedTurn> => {
            const text = redactCredentialTextForModel(
              (output.body ?? output.summary).trim(),
            )
            return output.kind === "answer" &&
              output.status !== "failed" &&
              text.length > 0 &&
              !sent.has(text)
              ? [
                  {
                    taskId: settled.taskId,
                    at: Date.parse(output.recordedAt),
                    turn: { speaker: "task", text },
                  },
                ]
              : []
          },
        )
        const copied = [
          ...(settled.forkTurns?.copied ?? []),
          ...[...said, ...answered]
            .map((entry, index) => ({ entry, index }))
            .sort(
              (left, right) =>
                left.entry.at - right.entry.at || left.index - right.index,
            )
            .map(({ entry }) => entry.turn),
        ]
        const summary = settled.settlement?.terminalOutcome?.summary.trim()
        if (answered.length === 0 && sent.size === 0 && summary)
          copied.push({ speaker: "task", text: summary })
        return copied.length === 0
          ? undefined
          : { fromTaskId: settled.taskId, turns: "all" as const, copied }
      }),
    )
}

export function forkedTurns(input: {
  readonly fromTaskId: string
  readonly turns: TaskForkTurns
  readonly conversation: ReadonlyArray<TaskForkedTurn>
}): TaskForkedTurns {
  return {
    fromTaskId: input.fromTaskId,
    turns: input.turns,
    copied:
      input.turns === "all"
        ? [...input.conversation]
        : input.conversation.slice(-input.turns),
  }
}

export function forkedTurnsPrompt(task: Pick<TaskView, "forkTurns">) {
  const copied = task.forkTurns?.copied ?? []
  return copied.length === 0
    ? []
    : [
        [
          "The conversation this Task was created from:",
          ...copied.map(
            (turn) =>
              `${turn.speaker === "person" ? "Person" : "Agent"}: ${turn.text}`,
          ),
        ].join("\n"),
      ]
}
