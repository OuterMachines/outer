import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  type ContextIdentityRef,
  personRef,
} from "@outer/gate/contracts/context-identity"
import {
  FleetFactEnvelopeSchema,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import {
  MEMBER_TURN_COMMAND,
  MemberTurnPayloadSchema,
  TASK_COMMAND_RELAY,
  TaskCommandRelayPayloadSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  type AuthoredSubmission,
  AuthoredSubmissionSchema,
} from "@outer/gate/contracts/task"
import type { TaskTranscriptItem } from "@outer/gate/contracts/task-transcript"
import { asc, eq, inArray } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { journalEntryEvidenceRef } from "#outer/conversation/conversation-reader"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { resolveJournalEntry } from "#outer/journal/content"
import { Journal } from "#outer/journal/journal"
import { readJournalSubjectRecords } from "#outer/journal/read"
import {
  personTurnRefusedKind,
  RefusedTurnSchema,
} from "#outer/journal/person-turn-refused-kind"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import { holderRefusalSentence } from "#outer/journal/refusal-wording"

type OutboundTurn = {
  readonly person: ContextIdentityRef
  readonly taskId: string
  readonly turnId: string
  readonly sourceEntryId: string
  readonly requestedAt: string
  readonly submission: AuthoredSubmission
}

const encodeSubmission = Schema.encodeEffect(AuthoredSubmissionSchema)

function textSubmission(text: string) {
  return encodeSubmission({ kind: "prompt", parts: [{ kind: "text", text }] })
}

function outboundOf(command: {
  readonly kind: string
  readonly commandId: string
  readonly sourceEntryId: string
  readonly createdAt: string
  readonly payload: unknown
}) {
  return Effect.gen(function* () {
    if (command.kind === TASK_COMMAND_RELAY) {
      const payload = yield* Schema.decodeUnknownEffect(
        TaskCommandRelayPayloadSchema,
      )(command.payload)
      const relayed = payload.command
      if (relayed.kind !== "task.turn" || payload.sentBy !== "person")
        return Option.none<OutboundTurn>()
      return Option.some({
        person: payload.person,
        taskId: payload.taskId,
        turnId: yield* taskSteeringTurnId({
          taskId: payload.taskId,
          commandKey: relayed.commandId,
        }),
        sourceEntryId: command.sourceEntryId,
        requestedAt: command.createdAt,
        submission: yield* textSubmission(relayed.text),
      })
    }
    if (command.kind !== MEMBER_TURN_COMMAND) return Option.none<OutboundTurn>()
    const payload = yield* Schema.decodeUnknownEffect(MemberTurnPayloadSchema)(
      command.payload,
    )
    const turn = payload.turn
    if (turn.to.kind !== "task" || turn.sentBy !== "person")
      return Option.none<OutboundTurn>()
    return Option.some({
      person: payload.person,
      taskId: turn.to.taskId,
      turnId: yield* taskSteeringTurnId({
        taskId: turn.to.taskId,
        commandKey: `turn:${turn.key}`,
      }),
      sourceEntryId: command.sourceEntryId,
      requestedAt: turn.requestedAt,
      submission: yield* encodeSubmission(
        yield* Schema.decodeUnknownEffect(AuthoredSubmissionSchema)(
          turn.submission,
        ),
      ),
    })
  })
}

export function recordRefusedTurn(input: {
  readonly command: {
    readonly kind: string
    readonly commandId: string
    readonly sourceEntryId: string
    readonly payload: unknown
  }
  readonly result: unknown
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const queued = yield* database.db
      .select({ createdAt: outerCommandOutbox.createdAt })
      .from(outerCommandOutbox)
      .where(eq(outerCommandOutbox.commandId, input.command.commandId))
      .get()
    const createdAt =
      queued?.createdAt ??
      new Date(yield* Clock.currentTimeMillis).toISOString()
    const refused = Schema.decodeUnknownOption(
      Schema.Struct({
        kind: Schema.Literal("refused"),
        message: Schema.NonEmptyString,
      }),
    )(input.result)
    if (Option.isNone(refused)) return
    const outbound = yield* outboundOf({ ...input.command, createdAt })
    if (Option.isNone(outbound)) return
    const turn = outbound.value
    const value = yield* personTurnRefusedKind.encode({
      commandId: input.command.commandId,
      target: turn.taskId,
      turnId: turn.turnId,
      message: refused.value.message,
      requestedAt: turn.requestedAt,
      submission: yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
        turn.submission,
      ),
    })
    yield* (yield* Journal).commit({
      owner: turn.person,
      kind: personTurnRefusedKind.kind,
      subject: turn.taskId,
      idempotencyKey: `${input.command.commandId}:refused`,
      input: value,
      author: { kind: "runtime", for: turn.person },
      decide: Effect.succeed([
        {
          kind: personTurnRefusedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

type TurnItem = Extract<TaskTranscriptItem, { readonly kind: "turn" }>

function turnItem(
  turn: OutboundTurn,
  delivery: NonNullable<TurnItem["delivery"]>,
): TurnItem {
  return {
    kind: "turn",
    entryRef: journalEntryEvidenceRef({
      taskId: turn.taskId,
      entryId: turn.sourceEntryId,
    }),
    taskId: turn.taskId,
    authoredAt: turn.requestedAt,
    summary:
      delivery.state === "sending"
        ? "Sending."
        : `Not sent: ${delivery.reason}`,
    turnId: turn.turnId,
    turn: {
      turnId: turn.turnId,
      taskId: turn.taskId,
      sequence: 0,
      origin: {
        kind: "user",
        personId: turn.person.contextIdentityId,
        occurredAt: turn.requestedAt,
        from: { kind: "person", personId: turn.person.contextIdentityId },
      },
      submission: turn.submission,
      appendedAt: turn.requestedAt,
      evidenceRefs: [],
    },
    person: turn.person,
    seen: false,
    delivery,
  }
}

function sendingTurns(database: SqliteGatewayDatabaseService) {
  return database.db
    .select()
    .from(outerCommandOutbox)
    .where(
      inArray(outerCommandOutbox.kind, [
        TASK_COMMAND_RELAY,
        MEMBER_TURN_COMMAND,
      ]),
    )
    .orderBy(asc(outerCommandOutbox.createdAt))
    .all()
}

function refusedTurns(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: ContextIdentityRef
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const rows = yield* readJournalSubjectRecords({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: [personTurnRefusedKind.group],
      subject: input.taskId,
    })
    const refused: Array<TurnItem> = []
    for (const row of rows) {
      const entry = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(FleetFactEnvelopeSchema),
      )(row.envelopeJson).pipe(
        Effect.flatMap((envelope) =>
          resolveJournalEntry(envelope, input.database),
        ),
      )
      if (entry.kind !== personTurnRefusedKind.kind) continue
      const value = yield* Schema.decodeUnknownEffect(RefusedTurnSchema)(
        entry.value,
      )
      if (value.target !== input.taskId) continue
      refused.push(
        turnItem(
          {
            person: input.person,
            taskId: value.target,
            turnId: value.turnId,
            sourceEntryId: entry.entryId,
            requestedAt: value.requestedAt,
            submission: yield* encodeSubmission(
              yield* Schema.decodeUnknownEffect(AuthoredSubmissionSchema)(
                value.submission,
              ),
            ),
          },
          { state: "not_sent", reason: holderRefusalSentence(value.message) },
        ),
      )
    }
    return refused
  })
}

export function outboundTurnItems(input: {
  readonly personId: string
  readonly tasks: ReadonlyArray<string>
  readonly shownTurns: ReadonlySet<string>
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const person = personRef(input.personId)
    const tasks = new Set(input.tasks)
    const items: Array<TurnItem> = []
    for (const row of yield* sendingTurns(database)) {
      const outbound = yield* outboundOf({
        ...row,
        payload: yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.JsonObject),
        )(row.payloadJson),
      }).pipe(Effect.orElseSucceed(() => Option.none<OutboundTurn>()))
      if (
        Option.isNone(outbound) ||
        outbound.value.person.contextIdentityId !== input.personId ||
        !tasks.has(outbound.value.taskId) ||
        input.shownTurns.has(outbound.value.turnId)
      )
        continue
      items.push(turnItem(outbound.value, { state: "sending" }))
    }
    for (const taskId of input.tasks)
      for (const refused of yield* refusedTurns({ database, person, taskId }))
        if (!input.shownTurns.has(refused.turnId)) items.push(refused)
    return items
  })
}
