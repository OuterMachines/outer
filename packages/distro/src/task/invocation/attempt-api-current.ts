import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type AttemptApiGrant,
  verifyAttemptApiGrantDigest,
} from "@outer/gate/contracts/attempt-api-grant"
import {
  apiAttemptOfTask,
  taskKeepsCommands,
} from "#outer/execution-core/live-attempt"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { outerTaskPlaces } from "#outer/database/execution-host-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { AttemptProvisionAuthority } from "#outer/task/invocation/attempt-provision-authority"
import { TaskPlaceRecordSchema } from "#outer/place/repository"
import {
  AttemptApiAuthorityError,
  attemptApiRefused,
} from "#outer/task/invocation/attempt-api-grant"

export function currentAttemptApiGrant(input: {
  readonly grant: AttemptApiGrant
  readonly now: string
  readonly phase?: "launch" | "request"
}) {
  return Effect.gen(function* () {
    const grant = input.grant
    if (
      grant.issuedAt > input.now ||
      grant.expiresAt <= input.now ||
      !(yield* verifyAttemptApiGrantDigest(grant))
    )
      return yield* attemptApiRefused("grant_invalid")
    const live = yield* apiAttemptOfTask(grant.taskId)
    if (Option.isNone(live) || live.value.attempt.attemptId !== grant.attemptId)
      return yield* attemptApiRefused("attempt_unavailable")
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        task: taskRows,
        place: outerTaskPlaces.recordJson,
      })
      .from(taskRows)
      .innerJoin(
        outerTaskPlaces,
        eq(outerTaskPlaces.placeId, grant.place.placeId),
      )
      .where(
        and(
          eq(taskRows.taskId, grant.taskId),
          eq(taskRows.personId, grant.principal.contextIdentityId),
        ),
      )
      .get()
    if (!row) return yield* attemptApiRefused("attempt_unavailable")
    const place = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(TaskPlaceRecordSchema),
    )(row.place)
    if (
      canonicalJson(place.binding) !== canonicalJson(grant.place) ||
      !(
        ["ready", "active"].includes(place.state) ||
        (place.state === "released" && (yield* taskKeepsCommands(grant.taskId)))
      )
    )
      return yield* attemptApiRefused("grant_invalid")
    const task = yield* storedTaskOfRow(database, row.task)
    if (
      task.taskId !== grant.taskId ||
      task.rootRef.taskId !== grant.rootId ||
      task.settlement?.lifecycle === "terminal" ||
      task.authority.blockedReasons.length > 0
    )
      return yield* attemptApiRefused("permission_revoked")
    const space = yield* Effect.serviceOption(AttemptProvisionAuthority)
    if (Option.isNone(space))
      return yield* attemptApiRefused("permission_revoked")
    yield* space.value
      .authorizeUse({
        taskId: grant.taskId,
        purpose: input.phase === "launch" ? "dispatch" : "read",
        evaluatedAt: input.now,
      })
      .pipe(Effect.mapError(() => attemptApiRefused("permission_revoked")))
    return { grant, task }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof AttemptApiAuthorityError
        ? error
        : attemptApiRefused("attempt_unavailable"),
    ),
  )
}
