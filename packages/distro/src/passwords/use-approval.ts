import { personRef } from "@outer/gate/contracts/context-identity"
import type { PasswordEntry } from "@outer/gate/contracts/passwords"
import { Clock, Effect, Option, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import { PasswordRefused } from "#outer/passwords/vault-service"
import { createRuntimeEvent } from "#outer/runtime/events"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { RequestTaskService } from "#outer/task/core/request-task"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

export const PASSWORD_USE_APPROVAL_PREFIX = "passwords-use:" as const

const SelectionSchema = Schema.Struct({ optionId: Schema.String })

export function askPasswordUseApproval(input: {
  readonly taskId: string
  readonly entry: PasswordEntry
  readonly purpose: "fill" | "use" | "enroll"
}) {
  return Effect.gen(function* () {
    const unasked = new PasswordRefused({
      code: "approval_refused",
      message: `Outer could not ask the person to approve using the saved password for ${input.entry.site}, so it was not opened.`,
    })
    const denied = new PasswordRefused({
      code: "approval_refused",
      message: `The person did not approve using the saved password for ${input.entry.site}, so it was not opened.`,
    })
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const requests = yield* Effect.serviceOption(RequestTaskService)
    const queries = yield* Effect.serviceOption(TaskQueryService)
    const crypto = yield* Effect.serviceOption(Crypto.Crypto)
    if (
      Option.isNone(interactions) ||
      Option.isNone(requests) ||
      Option.isNone(queries) ||
      Option.isNone(crypto)
    )
      return yield* unasked
    const found = yield* queries.value
      .getTask(input.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(found)) return yield* unasked
    const task = found.value
    const attempt = latestOwnAttempt(task)
    if (attempt === undefined) return yield* unasked
    const personId = task.identity.personId
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const requestId = `${PASSWORD_USE_APPROVAL_PREFIX}${yield* crypto.value.randomUUIDv4.pipe(Effect.mapError(() => unasked))}`
    const attemptId = attempt.attemptId
    const action =
      input.purpose === "fill"
        ? "fill"
        : input.purpose === "enroll"
          ? "enroll with"
          : "use"
    const sourceLabel =
      input.entry.holder === "external"
        ? ` from ${input.entry.sourceDisplayName ?? input.entry.sourceId ?? "external vault"}`
        : input.entry.holder === "keychain"
          ? " from your keychain"
          : " from this Space"
    const title = `Allow password for ${input.entry.site}?`
    const message = `This Space's agent wants to ${action} the protected ${input.entry.kind} ${input.entry.username} for ${input.entry.site}${sourceLabel}. Approve once to open it for this call.`
    const asked = yield* interactions.value
      .request({
        requester: "passwords",
        interaction: {
          id: requestId,
          personId,
          kind: "permission",
          status: "pending",
          response: null,
          createdAt,
          updatedAt: createdAt,
          payload: {
            addressee: { kind: "person", principals: [personRef(personId)] },
            permission: "use_password",
            patterns: [input.entry.site, input.entry.username],
            metadata: {
              spaceId: task.identity.spaceId,
              taskId: input.taskId,
              attemptId,
              site: input.entry.site,
              username: input.entry.username,
              purpose: input.purpose,
            },
            delivery: { kind: "app", taskId: input.taskId, attemptId },
            presentation: {
              title,
              message,
              options: [
                { id: "approve", label: "Allow once", style: "primary" },
                { id: "deny", label: "Deny", style: "danger" },
              ],
            },
            optionResolution: {
              approve: { outcome: "grant" },
              deny: { outcome: "reject" },
            },
          },
        },
        authorityContext: {
          permission: "use_password",
          patterns: [input.entry.site, input.entry.username],
        },
        syncEvent: createRuntimeEvent({
          personId,
          type: "runtime.interaction.asked",
          source: "passwords",
          requestId,
          spaceId: task.identity.spaceId,
          properties: {
            requestId,
            kind: "permission",
            taskId: input.taskId,
            attemptId,
            permission: "use_password",
            patterns: [input.entry.site, input.entry.username],
          },
        }),
      })
      .pipe(Effect.mapError(() => unasked))
    const answer = yield* requests.value
      .awaitAnswer({ requestTaskId: asked.requestTaskId })
      .pipe(Effect.mapError(() => unasked))
    const approved = Option.match(
      Schema.decodeUnknownOption(SelectionSchema)(answer.response),
      {
        onNone: () => false,
        onSome: (selection) => selection.optionId === "approve",
      },
    )
    if (!approved) return yield* denied
    return undefined
  })
}
