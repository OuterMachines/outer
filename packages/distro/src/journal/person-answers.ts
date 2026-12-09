import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { fleetOwnerFactScope } from "@outer/gate/contracts/fleet-fact"
import { Effect, Option, Schema } from "effect"
import { resolveJournalEntry } from "#outer/journal/content"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import { Journal } from "#outer/journal/journal"
import {
  personAnswerRefusedKind,
  RefusedAnswerSchema,
} from "#outer/journal/person-answer-refused-kind"
import {
  personAnswerSentKind,
  SentAnswerSchema,
} from "#outer/journal/person-answer-sent-kind"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { holderRefusalSentence } from "#outer/journal/refusal-wording"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { RequestAnswerRefused } from "#outer/task/core/request-answer"
import { requestAnswerCommandIdOf } from "#outer/task/core/request-answer-command"

export type SentAnswer = Schema.Schema.Type<typeof SentAnswerSchema> & {
  readonly answeredOn: string
}

type RefusedAnswer = Schema.Schema.Type<typeof RefusedAnswerSchema>

type PersonAnswers = {
  readonly sent: ReadonlyArray<SentAnswer>
  readonly refused: ReadonlyArray<RefusedAnswer>
}

export class AnswerAlreadyGiven extends RequestAnswerRefused {}

export function readPersonAnswers(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: ContextIdentityRef
  readonly requestId: string
}) {
  return Effect.gen(function* () {
    const rows = yield* readJournalSubjectRecords({
      database: input.database,
      scope: fleetOwnerFactScope(input.person),
      groups: [personAnswerSentKind.group],
      subject: input.requestId,
    })
    const sent = new Map<string, SentAnswer>()
    const refused: Array<RefusedAnswer> = []
    for (const row of rows) {
      const entry = yield* decodeStoredRecord(row.recordJson).pipe(
        Effect.flatMap((record) =>
          resolveJournalEntry(
            { record, revision: row.revision },
            input.database,
          ),
        ),
      )
      if (entry.kind === personAnswerRefusedKind.kind) {
        const value = yield* Schema.decodeUnknownEffect(RefusedAnswerSchema)(
          entry.value,
        )
        if (value.requestId === input.requestId)
          refused.push({
            ...value,
            commandId: requestAnswerCommandIdOf(value.commandId),
          })
        continue
      }
      if (entry.kind !== personAnswerSentKind.kind) continue
      const value = yield* Schema.decodeUnknownEffect(SentAnswerSchema)(
        entry.value,
      )
      if (value.requestId !== input.requestId) continue
      const answer = {
        ...value,
        answeredOn: entry.writtenBy.computer.computerId,
      }
      const known = sent.get(value.commandId)
      if (known === undefined || answerComesFirst(answer, known))
        sent.set(value.commandId, answer)
    }
    return { sent: [...sent.values()], refused } satisfies PersonAnswers
  })
}

function answerComesFirst(answer: SentAnswer, other: SentAnswer) {
  return answer.sentAt === other.sentAt
    ? answer.commandId < other.commandId
    : answer.sentAt < other.sentAt
}

export function standingAnswer(answers: PersonAnswers) {
  const refused = new Set(answers.refused.map((refusal) => refusal.commandId))
  let first: SentAnswer | undefined
  for (const answer of answers.sent)
    if (
      !refused.has(answer.commandId) &&
      (first === undefined || answerComesFirst(answer, first))
    )
      first = answer
  return Option.fromNullishOr(first)
}

export function answersOutrunBy(answers: PersonAnswers, winner: SentAnswer) {
  return answers.sent.filter(
    (answer) =>
      answer.commandId !== winner.commandId && answerComesFirst(winner, answer),
  )
}

function outrunCommandIds(answers: PersonAnswers) {
  return new Set(
    answers.sent
      .filter((answer) =>
        answers.sent.some(
          (other) =>
            other.commandId !== answer.commandId &&
            answerComesFirst(other, answer),
        ),
      )
      .map((answer) => answer.commandId),
  )
}

export function latestAnswerRefusal(answers: PersonAnswers) {
  const outrun = outrunCommandIds(answers)
  let latest: RefusedAnswer | undefined
  for (const refusal of answers.refused)
    if (
      !outrun.has(refusal.commandId) &&
      (latest === undefined || refusal.refusedAt > latest.refusedAt)
    )
      latest = refusal
  return Option.map(Option.fromNullishOr(latest), (refusal) => ({
    message: holderRefusalSentence(refusal.message),
    refusedAt: refusal.refusedAt,
  }))
}

export function knownComputerName(computerId: string) {
  return Effect.gen(function* () {
    const local = yield* Effect.serviceOption(LocalComputerIdentity)
    const here = Option.isNone(local)
      ? Option.none<{ readonly computerId: string; readonly name: string }>()
      : yield* local.value.named().pipe(Effect.option)
    if (Option.isSome(here) && here.value.computerId === computerId)
      return Option.some(here.value.name)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    if (Option.isNone(pairings)) return Option.none<string>()
    const pairs = yield* pairings.value.listPairedComputers({})
    return Option.fromNullishOr(
      pairs.findLast((pair) => pair.peer.computerId === computerId)?.peer
        .displayName,
    )
  })
}

export function computerNamed(computerId: string) {
  return knownComputerName(computerId).pipe(
    Effect.map(Option.getOrElse(() => "another of your computers")),
  )
}

export function holderNamed(answer: SentAnswer) {
  return knownComputerName(answer.holderComputerId).pipe(
    Effect.map((known) =>
      Option.getOrElse(
        Option.orElse(known, () => Option.fromNullishOr(answer.holderName)),
        () => "the computer that holds this Task",
      ),
    ),
  )
}

export function answeredOnSentence(computer: string) {
  return `Already answered on ${computer}.`
}

export function answerWaitsSentence(input: {
  readonly answeredOn: string
  readonly holder: string
}) {
  return `Answered on ${input.answeredOn} — waiting for ${input.holder} to wake.`
}

export function refuseUnlessStanding(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: ContextIdentityRef
  readonly requestId: string
  readonly commandId: string
}) {
  return Effect.gen(function* () {
    const winner = standingAnswer(yield* readPersonAnswers(input))
    if (Option.isSome(winner) && winner.value.commandId !== input.commandId)
      yield* new AnswerAlreadyGiven({
        message: answeredOnSentence(
          yield* computerNamed(winner.value.answeredOn),
        ),
      })
  })
}

export function recordAnswerSent(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly person: ContextIdentityRef
  readonly answer: Schema.Schema.Type<typeof SentAnswerSchema>
}) {
  return Effect.gen(function* () {
    const recorded = yield* readPersonAnswers({
      database: input.database,
      person: input.person,
      requestId: input.answer.requestId,
    })
    if (
      recorded.sent.some(
        (answer) => answer.commandId === input.answer.commandId,
      )
    )
      return
    const value = yield* personAnswerSentKind.encode(input.answer)
    yield* (yield* Journal).commit({
      owner: input.person,
      kind: personAnswerSentKind.kind,
      subject: input.answer.requestId,
      idempotencyKey: `${input.answer.commandId}:sent`,
      input: value,
      author: { kind: "person", personId: input.person.contextIdentityId },
      decide: Effect.succeed([
        {
          kind: personAnswerSentKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}
