import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, inArray, ne } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { storedMessageFilesIn } from "#outer/conversation/turn-attachments"
import { outerContentCollections } from "#outer/database/content-mention-schema"
import { outerJournalContent } from "#outer/database/fleet-fact-schema"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { answerRejects } from "#outer/task/authority/request-approval"

const KEYS_PER_READ = 400

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)
const decodeValue = Schema.decodeUnknownOption(Schema.Json)

function inPieces<T>(values: ReadonlyArray<T>) {
  const pieces: Array<Array<T>> = []
  for (let at = 0; at < values.length; at += KEYS_PER_READ)
    pieces.push(values.slice(at, at + KEYS_PER_READ))
  return pieces
}

export function requestLetsItsFilesGo(input: {
  readonly status: string
  readonly payload: unknown
  readonly response: unknown
}) {
  return (
    input.status === "expired" ||
    (input.status === "resolved" &&
      answerRejects({ payload: input.payload, response: input.response }))
  )
}

export function stageFilesOfRequest(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly payload: unknown
}) {
  return Effect.gen(function* () {
    const payload = decodeValue(input.payload)
    if (Option.isNone(payload)) return 0
    const addresses = new Set(
      storedMessageFilesIn(payload.value).map((file) => file.sha256),
    )
    if (addresses.size === 0) return 0
    const stagedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const address of addresses)
      yield* input.database.db
        .insert(outerContentCollections)
        .values({ address, stagedAt })
        .onConflictDoNothing()
        .run()
    return addresses.size
  })
}

export function contentOfRequestsLettingFilesGo(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly digests: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const db = input.database.db
    const subjects = new Map<string, Array<string>>()
    for (const piece of inPieces([...new Set(input.digests)]))
      for (const row of yield* db
        .select({
          digest: outerJournalContent.digest,
          subject: outerJournalContent.subject,
        })
        .from(outerJournalContent)
        .where(inArray(outerJournalContent.digest, piece))
        .all())
        subjects.set(row.subject, [
          ...(subjects.get(row.subject) ?? []),
          row.digest,
        ])
    const lettingGo = new Set<string>()
    for (const piece of inPieces([...subjects.keys()]))
      for (const request of yield* db
        .select({
          requestTaskId: outerRequestTaskProjection.requestTaskId,
          status: outerRequestTaskProjection.status,
          payloadJson: outerRequestTaskProjection.payloadJson,
          responseJson: outerRequestTaskProjection.responseJson,
        })
        .from(outerRequestTaskProjection)
        .where(
          and(
            inArray(outerRequestTaskProjection.requestTaskId, piece),
            ne(outerRequestTaskProjection.status, "pending"),
          ),
        )
        .all())
        if (
          requestLetsItsFilesGo({
            status: request.status,
            payload: Option.getOrUndefined(decodeJson(request.payloadJson)),
            response: Option.getOrUndefined(
              decodeJson(request.responseJson ?? "null"),
            ),
          })
        )
          for (const digest of subjects.get(request.requestTaskId) ?? [])
            lettingGo.add(digest)
    return lettingGo
  })
}
