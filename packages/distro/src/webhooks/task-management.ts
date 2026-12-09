import { triggerPayloadValueIssue } from "@outer/services/trigger"
import { publishTaskWebhookStatus } from "#outer/webhooks/task-status"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  TaskWebhookConfigureInputSchema,
  TaskWebhookRotateInputSchema,
  TaskWebhookTestInputSchema,
  TaskWebhookStatusSchema,
  TASK_WEBHOOK_SOURCE,
  type TaskTrigger,
  type TaskTriggerSource,
} from "@outer/gate/contracts/task-trigger"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq } from "drizzle-orm"
import { Data, Effect, Option, Redacted, type Types } from "effect"
import { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import { TaskQueryService } from "#outer/task/queries/service"
import { TaskCommandService } from "#outer/task/commands/service"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"
import {
  taskSeatedHere,
  triggerAccepts,
} from "#outer/task/triggers/task-triggers"
import { admitTaskTriggerSources } from "#outer/task/triggers/trigger-admission"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import {
  commitTaskEntry,
  taskWebhookConfiguredKind,
  taskWebhookRotatedKind,
  taskWebhookConnectionRevealedKind,
} from "#outer/task/persistence/task-stream"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { Journal } from "#outer/journal/journal"
import {
  SpaceSecretRefused,
  SpaceSecrets,
} from "#outer/credentials/space-secrets"
import { authenticateTaskWebhook } from "#outer/webhooks/task-authentication"
import {
  taskWebhookGate,
  reconcileTaskWebhooks,
  taskWebhookDefinition,
  taskWebhookSecretName,
  newTaskWebhookSecrets,
  withTaskWebhookSecrets,
} from "#outer/webhooks/task-subscriptions"

export class TaskWebhookManagementRefused extends Data.TaggedError(
  "TaskWebhookManagementRefused",
)<{
  readonly status: 400 | 403 | 404 | 409
  readonly code: string
  readonly message: string
}> {}

type TaskWebhookAddress = {
  readonly taskId: string
  readonly triggerKey: string
  readonly personId: string
}

export const ownedTaskWebhook = (address: TaskWebhookAddress) =>
  Effect.gen(function* () {
    const found = yield* (yield* TaskQueryService).getTask(address.taskId)
    if (
      Option.isNone(found) ||
      found.value.identity.personId !== address.personId
    )
      return yield* new TaskWebhookManagementRefused({
        status: 404,
        code: "task_not_found",
        message: "Task not found.",
      })
    const task = found.value
    yield* requireTaskControlAuthorPrincipal({
      task,
      caller: personRef(address.personId),
      operation: "steer",
      tenancyOwner: null,
    }).pipe(
      Effect.mapError(
        () =>
          new TaskWebhookManagementRefused({
            status: 403,
            code: "not_task_author",
            message: "Only the Task's author can manage its webhook.",
          }),
      ),
    )
    if (task.standing !== true || task.settlement?.lifecycle === "terminal")
      return yield* new TaskWebhookManagementRefused({
        status: 409,
        code: "standing_task_required",
        message: "A webhook requires an active standing Task.",
      })
    if (!(yield* taskSeatedHere(task.taskId)))
      return yield* new TaskWebhookManagementRefused({
        status: 409,
        code: "seat_elsewhere",
        message: "Manage this webhook on the computer holding its Task's seat.",
      })
    return task
  })

const requiredRow = (address: TaskWebhookAddress) =>
  Effect.gen(function* () {
    const task = yield* ownedTaskWebhook(address)
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(outerTaskWebhookSubscriptions)
      .where(
        and(
          eq(outerTaskWebhookSubscriptions.taskId, address.taskId),
          eq(outerTaskWebhookSubscriptions.triggerKey, address.triggerKey),
        ),
      )
      .get()
    const trigger = task.triggers?.find(
      (candidate) => candidate.key === address.triggerKey,
    )
    if (
      row === undefined ||
      trigger === undefined ||
      row.sourceJson !== canonicalJson(trigger.source)
    )
      return yield* new TaskWebhookManagementRefused({
        status: 409,
        code: "setup_pending",
        message: "Webhook setup is pending on its receiving computer.",
      })
    return row
  })

export const readTaskWebhook = (address: TaskWebhookAddress) =>
  Effect.gen(function* () {
    const row = yield* requiredRow(address)
    const { webhook } = yield* taskWebhookDefinition(row)
    const rotationId = yield* withTaskWebhookSecrets(row, (secrets) =>
      Effect.succeed(secrets.rotationId ?? "initial"),
    ).pipe(
      Effect.catchTag("SpaceSecretRefused", (refused) =>
        Effect.fail(
          refused.code === "not_found" &&
            (row.status === "pending" || row.status === "failed")
            ? new SpaceSecretRefused({
                code: "custody_unavailable",
                name: refused.name,
                message:
                  "The webhook's credentials are not held yet; its setup retries.",
              })
            : refused,
        ),
      ),
    )
    const status: Types.Mutable<typeof TaskWebhookStatusSchema.Type> = {
      status: row.status,
    }
    if (row.message !== null) status.message = row.message
    if (row.lastReceivedAt !== null) status.lastReceivedAt = row.lastReceivedAt
    return {
      taskId: row.taskId,
      triggerKey: row.triggerKey,
      webhook,
      url:
        row.publicUrl === webhook.route.url
          ? `${row.publicUrl}/gateway/v1/webhooks/${encodeURIComponent(row.endpointId)}`
          : null,
      rotationId,
      status,
    }
  })

export const taskWebhookConnection = (
  address: TaskWebhookAddress,
  requestId: string,
) =>
  taskWebhookGate.withPermits(1)(
    Effect.gen(function* () {
      const details = yield* readTaskWebhook(address)
      const row = yield* requiredRow(address)
      yield* (yield* TaskCommandService).withTaskTransaction(
        row.taskId,
        Effect.gen(function* () {
          yield* (yield* OuterTaskRepository).writePendingTask(row.taskId)
          yield* commitTaskEntry({
            journal: yield* Journal,
            place: yield* (yield* ConversationReader).placeOfTask(row.taskId),
            taskId: row.taskId,
            kind: taskWebhookConnectionRevealedKind,
            value: { trigger: row.triggerKey, requestId },
            content: [],
            idempotencyKey: [
              "task.webhook.connection",
              row.triggerKey,
              requestId,
            ],
            author: { kind: "person", personId: address.personId },
          })
        }),
      )
      return yield* withTaskWebhookSecrets(row, (secrets) =>
        Effect.succeed({
          ...details,
          credential: {
            kind: details.webhook.authentication.kind,
            secret:
              details.webhook.authentication.kind === "bearer"
                ? secrets.token
                : secrets.signingSecret,
          },
        }),
      )
    }),
  )

export const configureTaskWebhook = (
  address: TaskWebhookAddress,
  input: typeof TaskWebhookConfigureInputSchema.Type,
) =>
  Effect.gen(function* () {
    const commands = yield* TaskCommandService
    yield* commands.withTaskTransaction(
      address.taskId,
      Effect.gen(function* () {
        const task = yield* ownedTaskWebhook(address)
        if (task.declaration !== undefined)
          return yield* new TaskWebhookManagementRefused({
            status: 409,
            code: "declared_in_space_json",
            message:
              "Edit this Task's declaration in space.json to configure its webhook.",
          })
        const existing = task.triggers?.find(
          (trigger) => trigger.key === address.triggerKey,
        )
        if (
          existing !== undefined &&
          (existing.source.kind !== "source" ||
            existing.source.webhook === undefined)
        )
          return yield* new TaskWebhookManagementRefused({
            status: 409,
            code: "trigger_kind_conflict",
            message:
              "This trigger key already names a different kind of trigger.",
          })
        const source: Types.Mutable<
          Extract<TaskTriggerSource, { kind: "source" }>
        > = {
          kind: "source",
          ...TASK_WEBHOOK_SOURCE,
          webhook: input.webhook,
        }
        if (input.prefilter !== undefined) source.prefilter = input.prefilter
        const trigger: Types.Mutable<TaskTrigger> = {
          label: "Webhook",
          key: address.triggerKey,
          source,
        }
        if (input.instructions !== undefined)
          trigger.instructions = input.instructions
        yield* admitTaskTriggerSources({
          triggers: [trigger],
          task: { standing: true },
          personId: address.personId,
          spaceId: task.spaceRef.spaceId,
          rules: null,
        }).pipe(
          Effect.catchTag("TaskTriggerAdmissionError", (refused) =>
            Effect.fail(
              refused.cause === undefined
                ? new TaskWebhookManagementRefused({
                    status: 409,
                    code: "webhook_refused",
                    message: refused.message,
                  })
                : refused,
            ),
          ),
        )
        yield* (yield* OuterTaskRepository).writePendingTask(task.taskId)
        yield* commitTaskEntry({
          journal: yield* Journal,
          place: yield* (yield* ConversationReader).placeOfTask(task.taskId),
          taskId: task.taskId,
          kind: taskWebhookConfiguredKind,
          value: { trigger },
          content: [],
          idempotencyKey: [
            "task.webhook.configure",
            address.triggerKey,
            input.requestId,
          ],
          author: { kind: "person", personId: address.personId },
        })
        return yield* Effect.void
      }),
    )
    yield* reconcileTaskWebhooks
    return yield* readTaskWebhook(address)
  })

export const rotateTaskWebhook = (
  address: TaskWebhookAddress,
  input: typeof TaskWebhookRotateInputSchema.Type,
) =>
  taskWebhookGate.withPermits(1)(
    Effect.gen(function* () {
      const row = yield* requiredRow(address)
      const current = yield* withTaskWebhookSecrets(row, Effect.succeed)
      if (current.rotationId !== input.requestId) {
        if ((current.rotationId ?? "initial") !== input.expectedRotationId)
          return yield* new TaskWebhookManagementRefused({
            status: 409,
            code: "credentials_changed",
            message:
              "Webhook credentials changed. Read the current rotationId before rotating again.",
          })
        yield* (yield* SpaceSecrets).hold({
          spaceId: row.spaceId,
          name: taskWebhookSecretName(row.id),
          value: Redacted.make(
            canonicalJson(yield* newTaskWebhookSecrets(input.requestId)),
          ),
        })
      }
      yield* (yield* TaskCommandService).withTaskTransaction(
        row.taskId,
        Effect.gen(function* () {
          yield* (yield* OuterTaskRepository).writePendingTask(row.taskId)
          yield* commitTaskEntry({
            journal: yield* Journal,
            place: yield* (yield* ConversationReader).placeOfTask(row.taskId),
            taskId: row.taskId,
            kind: taskWebhookRotatedKind,
            value: { trigger: row.triggerKey, requestId: input.requestId },
            content: [],
            idempotencyKey: [
              "task.webhook.rotate",
              row.triggerKey,
              input.requestId,
            ],
            author: { kind: "person", personId: address.personId },
          })
        }),
      )
      if (current.rotationId !== input.requestId)
        yield* (yield* SqliteGatewayDatabase).db
          .update(outerTaskWebhookSubscriptions)
          .set({
            lastReceivedAt: null,
            status: row.status === "ready" ? "available" : row.status,
            message: "Credentials rotated; update the sender.",
          })
          .where(eq(outerTaskWebhookSubscriptions.id, row.id))
      yield* publishTaskWebhookStatus(yield* requiredRow(address))
      return yield* readTaskWebhook(address)
    }),
  )

export const testTaskWebhook = (
  address: TaskWebhookAddress,
  input: typeof TaskWebhookTestInputSchema.Type,
) =>
  taskWebhookGate.withPermits(1)(
    Effect.gen(function* () {
      const row = yield* requiredRow(address)
      const { source, webhook, offered } = yield* taskWebhookDefinition(row)
      const checked = yield* withTaskWebhookSecrets(row, (secrets) =>
        authenticateTaskWebhook({ webhook, secrets, ...input }).pipe(
          Effect.result,
        ),
      )
      if (checked._tag === "Failure")
        return {
          authenticated:
            checked.failure._tag === "TaskWebhookRequestRefused" &&
            checked.failure.status !== 401,
          valid: false,
          matches: false,
          message: "The sample failed authentication or JSON validation.",
        }
      if (
        triggerPayloadValueIssue(
          offered.source.payloadSchema,
          checked.success.payload,
        )
      )
        return {
          authenticated: true,
          valid: false,
          matches: false,
          message: "The sample violates the trigger payload boundary.",
        }
      return {
        authenticated: true,
        valid: true,
        matches: triggerAccepts(
          { key: row.triggerKey, source },
          {
            kind: "source",
            ...TASK_WEBHOOK_SOURCE,
            payload: checked.success.payload,
            subject: checked.success.subject,
            actor: null,
            arrivalId: "sample",
            occurredAt: "2026-01-01T00:00:00.000Z",
          },
        ),
      }
    }),
  )
