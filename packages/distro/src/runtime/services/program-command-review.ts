import { leadDigest } from "@outer/gate/contracts/lead"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, gt, sql } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { outerToolProgramExecutions } from "#outer/database/tool-program-lifecycle-schema"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { TaskQueryService } from "#outer/task/queries/service"

export const ProgramCommand = Schema.Struct({
  executionId: Schema.optionalKey(Schema.String),
  callId: Schema.String,
  inputDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
})
export type ProgramCommand = typeof ProgramCommand.Type
export type ProgramCommandReview = {
  readonly command: ProgramCommand
  readonly surfaceId: string
  readonly manifest: string
}

type ReviewScope = {
  readonly personId: string
  readonly taskId: string
  readonly attemptId: string
  readonly spaceId: string
  readonly placeId: string
  readonly computerId: string
  readonly deadlineAt: string | null
  readonly policy: string
  readonly rules: string
  readonly permission: string
  readonly patterns: readonly string[]
  readonly program: ProgramCommandReview
}

export function programCommandGrant(input: ReviewScope) {
  return Effect.gen(function* () {
    const { command, surfaceId, manifest } = input.program
    const marker = command.callId.lastIndexOf(":bridge:")
    if (marker < 1 || !/^[1-9][0-9]*$/u.test(command.callId.slice(marker + 8)))
      return undefined
    const controller = command.callId.slice(0, marker)
    const now = yield* Clock.currentTimeMillis
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerToolProgramExecutions)
      .where(
        and(
          eq(outerToolProgramExecutions.taskId, input.taskId),
          eq(outerToolProgramExecutions.attemptId, input.attemptId),
          eq(outerToolProgramExecutions.controllerToolCallId, controller),
          eq(outerToolProgramExecutions.status, "running"),
          eq(outerToolProgramExecutions.surfaceId, surfaceId),
          eq(outerToolProgramExecutions.manifestFingerprint, manifest),
          gt(
            outerToolProgramExecutions.runtimeLeaseExpiresAt,
            new Date(now).toISOString(),
          ),
        ),
      )
      .limit(2)
      .all()
    const [run] = rows
    if (
      rows.length !== 1 ||
      !run?.runtimeLeaseId ||
      !run.runtimeLeaseExpiresAt ||
      (command.executionId !== undefined &&
        run.executionId !== command.executionId)
    )
      return undefined
    const expires = Math.min(
      Date.parse(run.runtimeLeaseExpiresAt),
      input.deadlineAt === null ? Infinity : Date.parse(input.deadlineAt),
    )
    if (!Number.isFinite(expires) || expires <= now) return undefined
    const current = yield* (yield* SpaceRulesStore).current(input.spaceId)
    if (canonicalJson(current.file) !== input.rules) return undefined
    const scope = leadDigest(
      canonicalJson([
        "program-command.v1",
        input.personId,
        run.taskId,
        run.attemptId,
        run.executionId,
        controller,
        run.startedAt,
        run.ownerAddress,
        run.runtimeLeaseId,
        run.runtimeLeaseEpoch,
        run.runtimeAbi,
        surfaceId,
        manifest,
        run.limitsJson,
        input.spaceId,
        current.revision.versionId,
        input.placeId,
        input.computerId,
        input.policy,
        input.permission,
        input.patterns,
        command.inputDigest,
      ]),
    )
    return { scope, expiresAt: new Date(expires).toISOString() }
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function approvedForProgram(
  input: ReviewScope,
  grant: { readonly scope: string },
) {
  return Effect.gen(function* () {
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const database = yield* SqliteGatewayDatabase
    const ask = outerRequestTaskProjection
    const seen = yield* database.db
      .select({ id: ask.requestTaskId })
      .from(ask)
      .where(
        and(
          eq(ask.personId, input.personId),
          eq(ask.taskId, input.taskId),
          eq(ask.attemptId, input.attemptId),
          eq(ask.kind, "permission"),
          eq(ask.status, "resolved"),
          sql`json_extract(${ask.responseJson}, '$.optionId') = 'approve_script'`,
          sql`json_extract(${ask.payloadJson}, '$.optionResolution.approve_script.outcome') = 'grant'`,
          sql`json_extract(${ask.payloadJson}, '$.metadata.scriptGrant.scope') = ${grant.scope}`,
          sql`json_extract(${ask.payloadJson}, '$.metadata.scriptGrant.expiresAt') > ${now}`,
        ),
      )
      .get()
    if (!seen) return false
    const found = yield* (yield* TaskQueryService).getTask(seen.id)
    const result = Option.getOrUndefined(found)?.settlement?.externalResult
    return (
      result?.kind === "request" &&
      result.outcome === "answered" &&
      result.answeredBy === undefined
    )
  }).pipe(Effect.orElseSucceed(() => false))
}
