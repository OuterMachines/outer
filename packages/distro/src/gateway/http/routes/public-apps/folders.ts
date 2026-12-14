import { isPersonalDevice } from "#outer/gateway/http/paired-device-operations"
import {
  AccountFoldersSchema,
  renameAccountFolder,
} from "@outer/gate/contracts/account-folders"
import { forgetDetachedFolderPrewarm } from "#outer/spaces/detached-folder-prewarm"
import { ACCOUNT_FOLDERS_PATH } from "@outer/gate/contracts/account-settings"
import {
  AppFolderCommandSchema,
  AppFolderCreateInputSchema,
  type AppFolderEntrySchema,
  AppFoldersSnapshotSchema,
} from "@outer/gate/contracts/app-management"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceFolderService } from "@outer/gate/contracts/space-folders"
import { Effect, Schema, type Types } from "effect"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import {
  badRequest,
  forbidden,
  ok,
  readJsonBody,
  refusal,
  unauthorized,
} from "#outer/gateway/http/responses"
import type {
  GatewayOperationHandlers,
  GatewayRouteContext,
} from "#outer/gateway/http/routes/context"
import {
  accountSettingsChange,
  accountSettingsView,
} from "#outer/users/account-settings-view"

const inventoryOf = (
  view: Effect.Success<ReturnType<typeof accountSettingsView>>,
) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AccountFoldersSchema))(
    view.files.find((file) => file.path === ACCOUNT_FOLDERS_PATH)?.content ??
      '{"folders":[]}',
  )

function appFolderRoute(
  context: GatewayRouteContext,
  route: "list" | "command" | "create",
) {
  return Effect.gen(function* () {
    const { auth, request, options } = context
    if (!auth?.personId)
      return unauthorized(
        request,
        options,
        "Folder management requires a paired person.",
      )
    const actor = personRef(auth.personId)
    const folders = yield* SpaceFolderService
    if (route === "list") {
      const view = yield* accountSettingsView({ personId: auth.personId })
      const inventory = yield* inventoryOf(view)
      const kinds = yield* folders.listKinds(actor)
      const entries = yield* Effect.forEach(
        inventory.folders.filter(
          (entry) => !entry.mentionHandle.startsWith("plugin-"),
        ),
        (entry) =>
          Effect.gen(function* () {
            if (!entry.folderId) return []
            const preparation = entry.preparation
            if (
              preparation !== undefined &&
              preparation.state !== "cancelled"
            ) {
              const allTargets = entry.attachTo ?? []
              const visibleSpaceIds = auth.appEverySpace
                ? allTargets
                : allTargets.filter((spaceId) =>
                    auth.appSpaceIds?.includes(spaceId),
                  )
              if (
                !auth.appEverySpace &&
                allTargets.length > 0 &&
                visibleSpaceIds.length === 0
              )
                return []
              return [
                {
                  folderId: entry.folderId,
                  displayName: entry.displayName,
                  mentionHandle: entry.mentionHandle,
                  kindId: entry.kindId,
                  family: entry.family,
                  owned: entry.owned ?? false,
                  generation: 0,
                  spaceIds: visibleSpaceIds,
                  preparation:
                    preparation.message === undefined
                      ? { state: preparation.state }
                      : {
                          state: preparation.state,
                          message: preparation.message,
                        },
                },
              ]
            }
            const folder = yield* folders.get(actor, entry.folderId)
            if (folder.status !== "active") return []
            const sharing = yield* folders.sharing(actor, entry.folderId)
            const allSpaceIds = sharing.attachments.map(
              (attachment) => attachment.spaceId,
            )
            const visibleSpaceIds = auth.appEverySpace
              ? allSpaceIds
              : allSpaceIds.filter((spaceId) =>
                  auth.appSpaceIds?.includes(spaceId),
                )
            if (
              !auth.appEverySpace &&
              allSpaceIds.length > 0 &&
              visibleSpaceIds.length === 0
            )
              return []
            const appEntry: Types.Mutable<typeof AppFolderEntrySchema.Encoded> =
              {
                folderId: entry.folderId,
                displayName: entry.displayName,
                mentionHandle: entry.mentionHandle,
                kindId: entry.kindId,
                family: entry.family,
                owned: entry.owned ?? false,
                generation: folder.generation,
                spaceIds: visibleSpaceIds,
              }
            if (folder.authority !== undefined)
              appEntry.authority = folder.authority
            if (entry.source !== undefined) appEntry.source = entry.source
            return [appEntry]
          }),
        { concurrency: 4 },
      )
      const snapshot = yield* Schema.decodeUnknownEffect(
        AppFoldersSnapshotSchema,
      )({ folders: entries.flat(), kinds: kinds.kinds })
      return ok(request, options, snapshot)
    }
    const creation =
      route === "create"
        ? yield* decodeRequest(AppFolderCreateInputSchema, {
            onExcessProperty: "error",
          })(yield* readJsonBody(request))
        : undefined
    const command = creation
      ? { action: "create" as const, definition: creation.definition }
      : yield* decodeRequest(AppFolderCommandSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(request))
    if (command.action === "create") {
      if (
        creation?.attachTo?.some(
          (spaceId) => !auth.appSpaceIds?.includes(spaceId),
        )
      )
        return forbidden(
          request,
          options,
          "This phone is not approved for an attached Space.",
        )
      if (command.definition.spaceId !== undefined)
        return badRequest(
          request,
          options,
          "Create the Folder in your account, then attach it to an approved Space.",
        )
      const view = yield* accountSettingsView({ personId: auth.personId })
      const inventory = yield* inventoryOf(view)
      if (
        inventory.folders.some(
          (entry) => entry.mentionHandle === command.definition.mentionHandle,
        )
      )
        return refusal(request, options, {
          status: 409,
          code: "folder_exists",
          message:
            "A Folder already uses this handle. Refresh the list before creating another.",
        })
      const changed = yield* accountSettingsChange({
        personId: auth.personId,
        author: { kind: "person" },
        baseVersionId: view.versionId ?? undefined,
        files: [
          {
            path: ACCOUNT_FOLDERS_PATH,
            content: JSON.stringify({
              folders: [
                ...inventory.folders,
                { ...command.definition, attachTo: creation?.attachTo },
              ],
            }),
          },
        ],
      })
      if (changed.refused.length > 0)
        return badRequest(
          request,
          options,
          changed.refused.map((item) => item.message).join(" "),
        )
      const refreshed = yield* inventoryOf(
        yield* accountSettingsView({ personId: auth.personId }),
      )
      const created = refreshed.folders.find(
        (entry) => entry.mentionHandle === command.definition.mentionHandle,
      )
      if (!created?.folderId)
        return refusal(request, options, {
          status: 409,
          code: "folder_not_created",
          message: "The Folder was not created. Refresh and try again.",
        })
      return ok(request, options, { folderId: created.folderId }, 201)
    }
    if (command.action === "attach" || command.action === "detach") {
      if (!auth.appSpaceIds?.includes(command.input.spaceId))
        return forbidden(
          request,
          options,
          "This phone is not approved for that Space.",
        )
      if (command.action === "attach")
        yield* folders.attach(actor, command.input)
      else {
        yield* folders.detach(actor, command.input)
        yield* forgetDetachedFolderPrewarm({
          actor,
          spaceId: command.input.spaceId,
          folderId: command.input.folderId,
        })
      }
      return ok(request, options, { folderId: command.input.folderId })
    }
    if (command.action === "rename") {
      if (!isPersonalDevice(auth))
        return forbidden(
          request,
          options,
          "Renaming a folder requires a paired personal device approved for every Space.",
        )
      const view = yield* accountSettingsView({ personId: auth.personId })
      const inventory = yield* inventoryOf(view)
      const { folderId, displayName } = command.input
      const renamed = renameAccountFolder(inventory, folderId, displayName)
      if (renamed.error !== undefined)
        return badRequest(request, options, renamed.error)
      if (renamed.inventory !== inventory) {
        const changed = yield* accountSettingsChange({
          personId: auth.personId,
          author: { kind: "person" },
          baseVersionId: view.versionId ?? undefined,
          files: [
            {
              path: ACCOUNT_FOLDERS_PATH,
              content: JSON.stringify(renamed.inventory),
            },
          ],
        })
        if (!changed.applied || changed.refused.length)
          return badRequest(
            request,
            options,
            changed.refused.map((item) => item.message).join(" ") ||
              "The new name was not saved.",
          )
      }
      return ok(request, options, { folderId })
    }
    if (command.action !== "remove")
      return badRequest(request, options, "Unsupported Folder command.")
    const view = yield* accountSettingsView({ personId: auth.personId })
    const preparing = (yield* inventoryOf(view)).folders.find(
      (entry) =>
        entry.folderId === command.input.folderId &&
        entry.preparation !== undefined,
    )
    if (!auth.appEverySpace) {
      const targetSpaces =
        preparing !== undefined
          ? (preparing.attachTo ?? [])
          : (yield* folders.sharing(
              actor,
              command.input.folderId,
            )).attachments.map((attachment) => attachment.spaceId)
      const allApproved =
        targetSpaces.length > 0 &&
        targetSpaces.every((spaceId) => auth.appSpaceIds?.includes(spaceId))
      if (!allApproved)
        return forbidden(
          request,
          options,
          "Removing a Folder requires access to every Space it belongs to.",
        )
    }
    if (preparing?.preparation !== undefined) {
      const changed = yield* accountSettingsChange({
        personId: auth.personId,
        author: { kind: "person" },
        baseVersionId: view.versionId ?? undefined,
        files: [
          {
            path: ACCOUNT_FOLDERS_PATH,
            content: JSON.stringify({
              folders: [
                {
                  ...preparing,
                  preparation: { ...preparing.preparation, state: "cancelled" },
                },
              ],
            }),
          },
        ],
      })
      if (changed.refused.length > 0)
        return badRequest(
          request,
          options,
          changed.refused.map((item) => item.message).join(" "),
        )
      return ok(request, options, { folderId: command.input.folderId })
    }
    yield* folders.revoke(actor, command.input)
    return ok(request, options, { folderId: command.input.folderId })
  }).pipe(
    Effect.catchTag("SpaceFolderError", (error) =>
      Effect.succeed(
        refusal(context.request, context.options, {
          status: error.code === "folder_authorization_denied" ? 403 : 409,
          code: error.code,
          message: error.message,
        }),
      ),
    ),
    Effect.catchTag("AccountSettingsError", (error) =>
      Effect.succeed(
        refusal(context.request, context.options, {
          status: error.code === "not_authorized" ? 403 : 409,
          code: error.code,
          message: error.message,
        }),
      ),
    ),
  )
}

export const publicAppFolderOperations = {
  "apps.folders.list": (input) => appFolderRoute(input, "list"),
  "apps.folders.change": (input) => appFolderRoute(input, "command"),
  "apps.folders.create": (input) => appFolderRoute(input, "create"),
} satisfies GatewayOperationHandlers
