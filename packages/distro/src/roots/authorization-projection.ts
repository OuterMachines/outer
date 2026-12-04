import { taskLabel } from "@outer/gate/contracts/task"
import { readTaskPlace } from "#outer/roots/root-space"
import { standsInSpace } from "#outer/spaces/space-standing"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { GatewayRecordSchema } from "@outer/gate/contracts/common"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { AdmittedInteractionAddressingSchema } from "@outer/gate/contracts/person-addressed-interaction"
import {
  TaskAuthorizationPageSchema,
  TaskAuthorizationQuerySchema,
  type TaskAuthorization,
  type TaskAuthorizationQuery,
  TASK_AUTHORIZATIONS_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-authorizations"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task-refs"
import { and, asc, eq } from "drizzle-orm"
import { subtreeTaskIds } from "#outer/roots/root-space"
import { Data, Effect, Option, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { outerRequestTaskProjection } from "#outer/database/task-schema"
import { withSqliteReadSnapshot } from "#outer/database/sqlite-transaction"
import { taskEvidenceOf } from "#outer/task/outputs/task-evidence"
import { readAddressedInteraction } from "#outer/runtime/interaction-read-authority"
import { authorizeInteractionAddressee } from "#outer/runtime/person-addressed-interaction-authority"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { TaskQueryService } from "#outer/task/queries/service"
import { answeredInRootId } from "#outer/task/core/started-from"

export class TaskAuthorizationProjectionError extends Data.TaggedError(
  "TaskAuthorizationProjectionError",
)<{
  readonly code: "stale_cursor" | "unavailable"
  readonly message: string
}> {}

const record = (
  input: unknown,
): Schema.Schema.Type<typeof GatewayRecordSchema> =>
  Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(input),
    () => ({}),
  )
const text = (input: unknown) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(input), () => "")
const optionSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.String,
})
const permissionResolutionSchema = Schema.Struct({
  outcome: Schema.Literals(["grant", "reject"]),
  persistTarget: Schema.optional(Schema.Literals(["none", "session", "space"])),
})

export function taskAuthorizationResolutions(input: {
  readonly id: string
  readonly kind: string
  readonly payload: Schema.Schema.Type<typeof GatewayRecordSchema>
}): TaskAuthorization["resolutions"] {
  if (input.kind === "elicitation")
    return (["submit", "decline", "cancel"] as const).map((decision) => ({
      id: decision,
      label:
        decision === "submit"
          ? "Answer"
          : decision === "decline"
            ? "Reject with note"
            : "Cancel",
      action:
        decision === "submit"
          ? "answer"
          : decision === "decline"
            ? "reject"
            : "cancel",
      command: { kind: "elicitation", requestId: input.id, decision },
    }))
  const presentation = record(input.payload.presentation)
  const options = Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Array(optionSchema))(
      presentation.options,
    ),
    () => [],
  )
  const resolutionById = record(input.payload.optionResolution)
  return options
    .slice(0, 32)
    .flatMap((option): TaskAuthorization["resolutions"] => {
      if (input.kind !== "permission")
        return [
          {
            id: option.id,
            label: option.label.slice(0, 256),
            action: "choose",
            command: { requestId: input.id, optionId: option.id },
          },
        ]
      const resolution = Schema.decodeUnknownOption(permissionResolutionSchema)(
        resolutionById[option.id],
      )
      if (
        Option.isNone(resolution) ||
        (resolution.value.persistTarget !== undefined &&
          resolution.value.persistTarget !== "none")
      )
        return []
      return [
        {
          id: option.id,
          label: option.label.slice(0, 256),
          action: resolution.value.outcome === "grant" ? "approve" : "reject",
          command: {
            kind: "permission",
            requestId: input.id,
            optionId: option.id,
          },
        },
      ]
    })
}

export function readTaskAuthorizations(input: {
  readonly rootId: string
  readonly taskId: string
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly approvedSpaceIds: ReadonlySet<string> | null
  readonly canReadEvidence: boolean
  readonly query: TaskAuthorizationQuery
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const evidence = taskEvidenceOf(yield* SqliteGatewayDatabase)
    const tasks = yield* TaskQueryService
    const history = yield* TaskSpaceAccess
    const tenancy = yield* TaskTenancyOwnerQueryService
    const query = yield* Schema.decodeUnknownEffect(
      TaskAuthorizationQuerySchema,
      { onExcessProperty: "error" },
    )(input.query)
    const actor = {
      rootId: input.rootId,
      viewerPrincipal: input.viewer,
      approvedSpaceIds: input.approvedSpaceIds,
    }
    const project = Effect.gen(function* () {
      const author = yield* tasks.getTaskAuthor(input.rootId)
      const place = yield* readTaskPlace(input.rootId)
      if (
        author?.contextIdentityId !== input.viewer.contextIdentityId &&
        !(
          place !== undefined &&
          place !== null &&
          (yield* standsInSpace(database, {
            spaceId: place.spaceId,
            contextIdentityId: input.viewer.contextIdentityId,
          }))
        )
      )
        yield* tenancy.assertOwner({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: { kind: "task", taskId: input.rootId },
          ownerPrincipal: input.viewer,
        })
      const subtree = yield* subtreeTaskIds({
        database,
        rootId: input.rootId,
        taskId: input.taskId,
      })
      const treePending = yield* database.db
        .select({
          interactionId: outerRequestTaskProjection.interactionId,
          requestTaskId: outerRequestTaskProjection.requestTaskId,
          taskId: outerRequestTaskProjection.taskId,
          updatedAt: outerRequestTaskProjection.updatedAt,
        })
        .from(outerRequestTaskProjection)
        .where(
          and(
            eq(outerRequestTaskProjection.rootId, input.rootId),
            eq(outerRequestTaskProjection.status, "pending"),
          ),
        )
        .orderBy(
          asc(outerRequestTaskProjection.createdAt),
          asc(outerRequestTaskProjection.interactionId),
        )
        .all()
      const pending = treePending.filter((row) => subtree.has(row.taskId))
      const revision = yield* sha256Hex([
        canonicalJson(pending.map((row) => [row.interactionId, row.updatedAt])),
      ])
      if (query.cursor !== null && query.cursor.revision !== revision)
        return yield* Effect.fail(
          new TaskAuthorizationProjectionError({
            code: "stale_cursor",
            message: "Pending authorizations changed; refresh the first page.",
          }),
        )
      const offset = query.cursor?.offset ?? 0
      if (offset > pending.length)
        return yield* Effect.fail(
          new TaskAuthorizationProjectionError({
            code: "stale_cursor",
            message: "The authorization cursor is outside this projection.",
          }),
        )
      const items = yield* Effect.forEach(
        pending.slice(offset, offset + query.limit),
        (row) =>
          Effect.gen(function* () {
            const access = yield* history
              .requireTask({ ...actor, taskId: row.taskId })
              .pipe(Effect.option)
            if (Option.isNone(access))
              return { visibility: "withheld" as const }
            const addressed = yield* readAddressedInteraction({
              viewer: input.viewer,
              requestId: row.interactionId,
            }).pipe(Effect.option)
            if (Option.isNone(addressed) || addressed.value === null)
              return { visibility: "withheld" as const }
            const interaction = addressed.value
            const task = yield* tasks.getTask(interaction.taskId)
            if (
              Option.isNone(task) ||
              task.value.rootRef.taskId !== input.rootId
            )
              return yield* Effect.fail(
                new TaskAuthorizationProjectionError({
                  code: "unavailable",
                  message: "The requesting Task is unavailable.",
                }),
              )
            const answeredIn = yield* answeredInRootId({
              task: task.value,
              listedIn: input.rootId,
              taskOf: (taskId) => tasks.getTask(taskId),
            })
            const declaredRefs = Option.getOrElse(
              Schema.decodeUnknownOption(Schema.Array(TaskEvidenceRefSchema))(
                interaction.payload.evidenceRefs,
              ),
              () => [],
            )
            const refs = [
              ...new Map(
                declaredRefs.map((ref) => [canonicalJson(ref), ref]),
              ).values(),
            ]
            const references = yield* Effect.forEach(refs.slice(0, 32), (ref) =>
              Effect.gen(function* () {
                if (!input.canReadEvidence)
                  return { visibility: "withheld" as const }
                const visible = yield* Effect.gen(function* () {
                  yield* history.requireTask({ ...actor, taskId: ref.taskId })
                  const sourceTask = yield* tasks.getTask(ref.taskId)
                  if (
                    Option.isNone(sourceTask) ||
                    sourceTask.value.rootRef.taskId !== input.rootId ||
                    !sourceTask.value.evidenceRefs.some(
                      (owned) => canonicalJson(owned) === canonicalJson(ref),
                    )
                  )
                    return false
                  const source = yield* evidence.getEvidence(
                    ref.evidenceId,
                    ref.taskId,
                  )
                  if (
                    Option.isNone(source) ||
                    source.value.taskId !== ref.taskId ||
                    source.value.kind !== ref.kind
                  )
                    return false
                  const metadata = record(source.value.metadata)
                  const body = record(metadata.interaction)
                  if (
                    body.interactionId !== undefined ||
                    metadata.interactionId !== undefined
                  ) {
                    const addressing = yield* Schema.decodeUnknownEffect(
                      AdmittedInteractionAddressingSchema,
                    )(body.addressing ?? metadata.addressing)
                    yield* authorizeInteractionAddressee({
                      addressing,
                      payload: body.payload,
                      taskId: ref.taskId,
                      viewer: input.viewer,
                    })
                  }
                  return true
                }).pipe(Effect.option)
                return Option.isSome(visible) && visible.value
                  ? { visibility: "visible" as const, ref }
                  : { visibility: "withheld" as const }
              }),
            )
            const presentation = record(interaction.payload.presentation)
            const ask = text(presentation.message) || text(presentation.title)
            return {
              visibility: "visible" as const,
              requestId: interaction.id,
              kind:
                interaction.kind === "permission"
                  ? ("pending_approval" as const)
                  : ("pending_question" as const),
              rootId: answeredIn,
              taskId: interaction.taskId,
              attemptId: interaction.attemptId,
              requestingTask: taskLabel(task.value).slice(0, 256),
              ask: ask.slice(0, 4096),
              askTruncated: ask.length > 4096,
              escalation: {
                kind: "host_interaction_request" as const,
                requestTaskId: row.requestTaskId,
                issuedAt: interaction.createdAt,
                consequenceClass:
                  task.value.admissionDisposition?.consequenceClass ?? null,
              },
              references,
              referencesTruncated: refs.length > 32,
              resolutions: taskAuthorizationResolutions(interaction),
              openRoot: { rootId: answeredIn },
            }
          }),
      )
      return yield* Schema.decodeUnknownEffect(TaskAuthorizationPageSchema, {
        onExcessProperty: "error",
      })({
        schemaVersion: TASK_AUTHORIZATIONS_SCHEMA_VERSION,
        rootId: input.rootId,
        revision,
        pendingCount: pending.length,
        filingAllowed: treePending.length === 0,
        items,
        nextCursor:
          offset + items.length < pending.length
            ? { offset: offset + items.length, revision }
            : null,
      })
    })
    return yield* withSqliteReadSnapshot(project, database)
  })
}
