import { folderMentionHandle } from "@outer/gate/contracts/folder-upload"
import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import {
  FolderAuthoritySchema,
  SpaceFolderIdSchema,
  SpaceFolderMemberAccessSchema,
  SpaceFolderRegistrationInputSchema,
  SpaceFolderSpaceIdSchema,
  FolderCaptureSourceSchema,
} from "@outer/gate/contracts/space-folders"

export const AccountFolderDefinitionSchema = Schema.Struct({
  ...SpaceFolderRegistrationInputSchema.fields,
  spaceId: Schema.optional(SpaceFolderRegistrationInputSchema.fields.spaceId),
  descriptor: Schema.optional(
    SpaceFolderRegistrationInputSchema.fields.descriptor,
  ),
  source: Schema.optional(FolderCaptureSourceSchema),
  authority: Schema.optional(FolderAuthoritySchema),
})
export type AccountFolderDefinition = Schema.Schema.Type<
  typeof AccountFolderDefinitionSchema
>

export const AccountFolderPreparationSchema = Schema.Struct({
  state: Schema.Literals(["preparing", "failed", "cancelled"]),
  startedAt: GatewayNonEmptyStringSchema,
  message: Schema.optional(GatewayNonEmptyStringSchema),
}).annotate({
  identifier: "AccountFolderPreparation",
  description:
    "A new Folder that is still being prepared on this computer, such as a large repository being copied, or whose preparation failed. Set state to cancelled to stop its preparation or to dismiss a failed one.",
})
export type AccountFolderPreparation = Schema.Schema.Type<
  typeof AccountFolderPreparationSchema
>

export const AccountFolderLineSchema = Schema.Struct({
  ...AccountFolderDefinitionSchema.fields,
  folderId: Schema.optional(SpaceFolderIdSchema),
  revision: Schema.optional(GatewayNonEmptyStringSchema),
  owned: Schema.optional(Schema.Boolean),
  access: Schema.optional(SpaceFolderMemberAccessSchema),
  attachTo: Schema.optional(Schema.Array(SpaceFolderSpaceIdSchema)),
  preparation: Schema.optional(AccountFolderPreparationSchema),
})
export type AccountFolderLine = Schema.Schema.Type<
  typeof AccountFolderLineSchema
>

export const AccountFoldersSchema = Schema.Struct({
  folders: Schema.Array(AccountFolderLineSchema),
}).annotate({
  identifier: "AccountFolders",
  description:
    "Folders the person owns or has joined, generated from their registrations and membership. A new definition registers a Folder in the account Space; one with a source may leave out its descriptor, which its kind then reads from the folder, and attachTo names the Spaces to attach it to once it is registered. A registration that takes more than a few seconds goes on in the background: its line appears at once with its folderId and a preparation, and the preparation disappears when the Folder is registered and attached. Write the same definition again to retry a failed one. Existing owned lines allow displayName and mentionHandle edits with the revision kept as read. Registration source and custody stay immutable; register another Folder to change its source. Shared lines are read-only. Removing a line never deletes, revokes, detaches or changes membership; edit a Space's folders list to detach there, or use the authorized sharing API.",
})
export type AccountFolders = Schema.Schema.Type<typeof AccountFoldersSchema>

export const folderNameKey = (displayName: string) =>
  displayName.trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US")

export function renameAccountFolder(
  inventory: AccountFolders,
  folderId: string,
  name: string,
) {
  const displayName = name.trim()
  if (!displayName) return { error: "Enter a folder name." } as const
  const line = inventory.folders.find((entry) => entry.folderId === folderId)
  if (!line?.owned)
    return { error: "Only a folder you own can be renamed." } as const
  if (line.preparation)
    return {
      error: `${line.displayName} is still being made. Rename it once it is ready.`,
    } as const
  if (line.displayName === displayName) return { inventory } as const
  const key = folderNameKey(displayName)
  const others = inventory.folders.filter(
    (entry) => entry.folderId !== folderId,
  )
  const taken = others.find(
    (entry) =>
      entry.owned &&
      entry.preparation?.state !== "failed" &&
      folderNameKey(entry.displayName) === key,
  )
  if (taken)
    return {
      error: `You already have a folder named ${taken.displayName}. Choose another name.`,
    } as const
  const mentionHandle =
    folderNameKey(line.displayName) === key
      ? line.mentionHandle
      : folderMentionHandle(
          displayName,
          others.map((entry) => entry.mentionHandle),
        )
  return {
    inventory: {
      folders: inventory.folders.map((entry) =>
        entry === line ? { ...entry, displayName, mentionHandle } : entry,
      ),
    },
  } as const
}
