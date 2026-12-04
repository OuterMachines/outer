import {
  QuestionFileValueSchema,
  questionFileFieldIds,
  questionOfPayload,
} from "@outer/gate/contracts/question"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import type { MessageFile } from "#outer/conversation/turn-attachments"
import { outerRequestTaskProjection } from "#outer/database/task-schema"

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayRecordSchema),
)
const decodeValues = Schema.decodeUnknownOption(
  Schema.Struct({ values: Schema.Record(Schema.String, Schema.Unknown) }),
)
const decodeFiles = Schema.decodeUnknownOption(
  Schema.Array(QuestionFileValueSchema),
)

function answeredFilesIn(input: {
  readonly payload: unknown
  readonly response: unknown
}): ReadonlyArray<MessageFile> {
  const payload = Schema.decodeUnknownOption(GatewayRecordSchema)(input.payload)
  const answer = decodeValues(input.response)
  if (Option.isNone(payload) || Option.isNone(answer)) return []
  const question = questionOfPayload(payload.value)
  if (question === undefined) return []
  return questionFileFieldIds(question).flatMap((id) =>
    Option.getOrElse(decodeFiles(answer.value.values[id]), () => []).flatMap(
      (file) =>
        file.path === undefined || !/^sha256:[a-f0-9]{64}$/u.test(file.sha256)
          ? []
          : [
              {
                name: file.name,
                mediaType: file.mediaType,
                sizeBytes: file.sizeBytes,
                sha256: file.sha256,
              },
            ],
    ),
  )
}

export function answeredFilesOf(
  database: SqliteGatewayDatabaseService,
  taskId: string,
) {
  return database.db
    .select({
      payloadJson: outerRequestTaskProjection.payloadJson,
      responseJson: outerRequestTaskProjection.responseJson,
    })
    .from(outerRequestTaskProjection)
    .where(
      and(
        eq(outerRequestTaskProjection.taskId, taskId),
        eq(outerRequestTaskProjection.status, "resolved"),
      ),
    )
    .orderBy(
      asc(outerRequestTaskProjection.updatedAt),
      asc(outerRequestTaskProjection.requestTaskId),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap((row) =>
          row.responseJson === null
            ? []
            : answeredFilesIn({
                payload: Option.getOrUndefined(decodeRecord(row.payloadJson)),
                response: Option.getOrUndefined(decodeRecord(row.responseJson)),
              }),
        ),
      ),
    )
}
