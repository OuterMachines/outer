import type {
  AppScope,
  AppTurnInput,
  AppUploadReference,
} from "@outer/gate/contracts/apps"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import type { AuthoredSubmission } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Data, Effect, Option } from "effect"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { standsInSpace } from "#outer/spaces/space-standing"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { TaskSpaceAccess } from "#outer/spaces/task-space-access"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  type TurnIntakeInput,
  turnChoices,
} from "#outer/task/ingress/turn-intake"

export interface PairedAppAuthority {
  readonly personId: string
  readonly ownerPrincipal: ContextIdentityRef
  readonly appConnectionId: string
  readonly scopes: ReadonlySet<AppScope>
  readonly spaceIds: ReadonlySet<string>
}

export class PairedAppIntakeError extends Data.TaggedError(
  "PairedAppIntakeError",
)<{
  readonly code: "invalid_request" | "forbidden" | "not_found"
  readonly message: string
}> {}

const refuse = (code: PairedAppIntakeError["code"], message: string) =>
  Effect.fail(new PairedAppIntakeError({ code, message }))

const uploadPart = (upload: AppUploadReference) => ({
  kind: "attachment",
  mediaType: upload.mediaType,
  metadata: {
    pairedUpload: {
      schemaVersion: upload.schemaVersion,
      reference: upload.reference,
      uploadId: upload.uploadId,
      spaceSlug: upload.spaceSlug,
      fileName: upload.fileName,
      mediaType: upload.mediaType,
      sizeBytes: upload.sizeBytes,
      contentSha256: upload.contentSha256,
    },
  },
})

export const pairedAppTurn = (request: {
  readonly authority: PairedAppAuthority
  readonly turn: AppTurnInput
  readonly resolvedUploads: ReadonlyArray<AppUploadReference>
  readonly sentBy: TurnIntakeInput["sentBy"]
}) =>
  Effect.gen(function* () {
    const { authority, turn, resolvedUploads } = request
    if (!authority.scopes.has("intent.submit"))
      return yield* refuse(
        "forbidden",
        "App connection is not approved for intent.submit",
      )
    const approved = (spaceId: string) => authority.spaceIds.has(spaceId)
    const uploadsIn = (spaceSlug: string) =>
      resolvedUploads.every((upload) => upload.spaceSlug === spaceSlug)
        ? Effect.void
        : refuse(
            "not_found",
            "Upload reference belongs to a different Space than the turn's root",
          )
    const to = turn.to
    if (to.kind === "main") {
      if (resolvedUploads.length > 0)
        return yield* refuse(
          "invalid_request",
          "Upload references require a Space or Task root",
        )
      const spaces = (yield* (yield* OuterSpacesRepository).listUserSpaces(
        authority.ownerPrincipal,
      )).filter((space) => !isAccountSpace(space))
      if (spaces.length === 0 || spaces.some((space) => !approved(space.id)))
        return yield* refuse(
          "forbidden",
          "A Main turn requires an app grant covering every authorized Space",
        )
    } else if (to.kind === "space") {
      const spaces = yield* (yield* OuterSpacesRepository).listUserSpaces(
        authority.ownerPrincipal,
      )
      const database = yield* SqliteGatewayDatabase
      const selected =
        spaces.find((space) => space.id === to.spaceId) ??
        (yield* Effect.gen(function* () {
          const stands = yield* standsInSpace(database, {
            spaceId: to.spaceId,
            contextIdentityId: authority.personId,
          })
          return !stands
            ? undefined
            : {
                id: to.spaceId,
                slug: (yield* readRulesSpace(database, to.spaceId)).slug,
              }
        }).pipe(Effect.orElseSucceed(() => undefined)))
      if (!selected || !approved(selected.id))
        return yield* refuse(
          "forbidden",
          "The Space is outside the app connection grant",
        )
      yield* uploadsIn(selected.slug)
    } else {
      const taskTree = yield* (yield* TaskQueryService)
        .getTaskForOwner({
          taskId: to.taskId,
          ownerPrincipal: authority.ownerPrincipal,
        })
        .pipe(Effect.orElseSucceed(() => Option.none()))
      if (Option.isNone(taskTree))
        return yield* refuse("not_found", "Task is unavailable")
      const space = yield* (yield* TaskSpaceAccess)
        .requireTask({
          rootId: taskTree.value.rootRef.taskId,
          taskId: to.taskId,
          viewerPrincipal: authority.ownerPrincipal,
          approvedSpaceIds: authority.spaceIds,
        })
        .pipe(Effect.catch(() => refuse("not_found", "Task is unavailable")))
      yield* uploadsIn(space.spaceSlug)
    }
    const submission: AuthoredSubmission = {
      ...turn.submission,
      parts: [...turn.submission.parts, ...resolvedUploads.map(uploadPart)],
    }
    return {
      key: turn.idempotencyKey,
      author: authority.ownerPrincipal,
      to: turn.to,
      origin: {
        kind: request.sentBy === "person" ? "user" : "external",
        source: `gateway.apps.intent.submit:${authority.appConnectionId}`,
        metadata: { appConnectionId: authority.appConnectionId },
      },
      sentBy: request.sentBy,
      submission,
      requestedAt: turn.requestedAt,
      start: { kind: "agent" },
      ...turnChoices(turn),
    } satisfies TurnIntakeInput
  })

export const pairedAppAnswerAllowed = (request: {
  readonly authority: PairedAppAuthority
  readonly requestId: string
}) =>
  Effect.gen(function* () {
    if (!request.authority.scopes.has("intent.submit"))
      return yield* refuse(
        "forbidden",
        "App connection is not approved for intent.submit",
      )
    const interaction =
      yield* (yield* OuterInteractionRepository).getInteraction({
        personId: request.authority.personId,
        requestId: request.requestId,
      })
    const interactionSpace = interaction
      ? yield* (yield* OuterSpacesRepository)
          .getUserSpaceById(
            request.authority.ownerPrincipal,
            interaction.spaceId,
          )
          .pipe(Effect.orElseSucceed(() => null))
      : null
    if (
      !interaction ||
      !interactionSpace ||
      !request.authority.spaceIds.has(interactionSpace.id)
    )
      return yield* refuse("not_found", "Interaction is unavailable")
    yield* Effect.gen(function* () {
      const task = yield* (yield* TaskQueryService).getTaskForOwner({
        taskId: interaction.taskId,
        ownerPrincipal: request.authority.ownerPrincipal,
      })
      if (Option.isNone(task))
        return yield* refuse("not_found", "Task is unavailable")
      yield* (yield* TaskSpaceAccess).requireTask({
        rootId: task.value.rootRef.taskId,
        taskId: interaction.taskId,
        viewerPrincipal: request.authority.ownerPrincipal,
        approvedSpaceIds: request.authority.spaceIds,
      })
      return yield* Effect.void
    }).pipe(Effect.catch(() => refuse("not_found", "Task is unavailable")))
    return yield* Effect.void
  })
