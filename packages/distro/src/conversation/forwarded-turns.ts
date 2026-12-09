import {
  type ConversationReaderApi,
  conversationItemTaskId,
} from "#outer/conversation/conversation-reader"
import { isReactionTurn } from "#outer/conversation/reaction-turn"
import {
  type MessageFile,
  messageFilesNamedApart,
} from "#outer/conversation/turn-attachments"
import { turnText } from "#outer/conversation/turn-text"
import { Data, Effect } from "effect"

export class ForwardedTurnMissing extends Data.TaggedError(
  "ForwardedTurnMissing",
)<{
  readonly message: string
}> {}

export type ForwardedTurn = {
  readonly from: {
    readonly taskId: string
    readonly turnId: string
    readonly sentAt: string
  }
  readonly personId?: string
  readonly text: string
  readonly files: ReadonlyArray<MessageFile>
}

type PersonTurn = NonNullable<
  Effect.Success<ReturnType<ConversationReaderApi["turn"]>>
>

export function forwardedTurnMessage(input: {
  readonly actorTaskId: string
  readonly personId: string
  readonly authorityRefs: ReadonlyArray<string>
  readonly taskId: string
  readonly turn: ForwardedTurn
  readonly requestedAt: string
}) {
  return {
    actorTaskId: input.actorTaskId,
    steeredBy: { kind: "person" as const, personId: input.personId },
    forwardedFrom: input.turn.from,
    authorityRefs: input.authorityRefs,
    evidenceRefs: [],
    guidance: input.turn.text,
    taskId: input.taskId,
    commandKey: `create-forward:${input.taskId}:forwarded:${input.turn.from.turnId}`,
    requestedAt: input.requestedAt,
    files: input.turn.files,
  }
}

function personTurnIn(input: {
  readonly conversations: Pick<ConversationReaderApi, "turn">
  readonly taskIds: ReadonlyArray<string>
  readonly turnId: string
}) {
  return Effect.gen(function* () {
    for (const taskId of input.taskIds) {
      const found = yield* input.conversations
        .turn({ taskId, turnId: input.turnId })
        .pipe(Effect.orElseSucceed(() => undefined))
      if (
        found !== undefined &&
        found.entry.author.kind === "person" &&
        !isReactionTurn(found.turn)
      )
        return {
          turn: found,
          personId: found.entry.author.person.contextIdentityId,
        }
    }
    return undefined
  })
}

export function personMessageIn(input: {
  readonly conversations: Pick<ConversationReaderApi, "turn">
  readonly taskIds: ReadonlyArray<string>
  readonly turnId: string
}) {
  return personTurnIn(input).pipe(
    Effect.map((found) =>
      found === undefined
        ? undefined
        : {
            turnId: found.turn.value.turnId,
            personId: found.personId,
            sentAt: found.turn.entry.authoredAt,
          },
    ),
  )
}

function forwardedTurn(input: {
  readonly turn: PersonTurn
  readonly personId: string
}): ForwardedTurn {
  const turn = input.turn
  const said =
    turn.turn === null ? turn.summary : turnText(turn.turn.submission)
  return {
    from: {
      taskId: conversationItemTaskId(turn),
      turnId: turn.value.turnId,
      sentAt: turn.entry.authoredAt,
    },
    personId: input.personId,
    text: said.length > 0 ? said : "(no text)",
    files: messageFilesNamedApart(
      turn.attached.map((file) => ({
        name: file.name,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
      })),
    ),
  }
}

export function forwardedTurns(input: {
  readonly conversations: Pick<ConversationReaderApi, "turn">
  readonly taskIds: ReadonlyArray<string>
  readonly turnIds: ReadonlyArray<string>
}): Effect.Effect<ReadonlyArray<ForwardedTurn>, ForwardedTurnMissing> {
  return Effect.gen(function* () {
    const found: Array<{
      readonly turn: PersonTurn
      readonly personId: string
    }> = []
    for (const turnId of new Set(input.turnIds)) {
      const turn = yield* personTurnIn({ ...input, turnId })
      if (turn === undefined)
        return yield* new ForwardedTurnMissing({
          message: `forward_unknown: ${turnId} is not the Message id of a message the person sent in this conversation, so nothing was sent. forward takes the ids shown as "Message id" under the person's messages.`,
        })
      found.push(turn)
    }
    return found
      .toSorted((left, right) =>
        left.turn.entry.authoredAt.localeCompare(right.turn.entry.authoredAt),
      )
      .map(forwardedTurn)
  })
}
