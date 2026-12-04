import { type ProjectionData } from "#outer/spaces/services/space-projection-data"
import {
  ComposerProviderQueryInputSchema,
  ComposerProviderQueryResultSchema,
  GatewayCommandInfoSchema,
  type ComposerProviderQueryInput,
} from "@outer/gate"
import { SpaceFolderSchema } from "@outer/gate/contracts/space-folders"

import { Effect, Schema } from "effect"

import { allSpaces } from "#outer/spaces/services/space-projection/space"

import {
  ComposerProviderContextSchema,
  ComposerSourceContributionSchema,
} from "@outer/gate"

import { accessRootsForSpace } from "#outer/spaces/services/space-projection/folders"

import { listServices } from "#outer/spaces/services/space-projection/services"

import { providerCapabilities } from "#outer/spaces/services/space-projection/metadata"

function composerAvailableSpaces(data: ProjectionData) {
  return allSpaces(data).pipe(
    Effect.map((spaces) =>
      spaces.map((space) => ({
        id: space.id,
        slug: space.slug,
        displayName: space.displayName,
        description: space.description,
        workspaceMode:
          space.workspaceMode === "isolated" ? space.workspaceMode : "shared",
      })),
    ),
  )
}

export function composerProviderContext(
  data: ProjectionData,
  spaceSlug: string,
) {
  return Effect.gen(function* () {
    return yield* Schema.decodeUnknownEffect(ComposerProviderContextSchema, {
      onExcessProperty: "error",
    })({
      searchRoots: (yield* accessRootsForSpace(data, spaceSlug)).map(
        (root) => ({
          rootPath: root.hostPath,
          rootKind:
            root.kind === "additional_mount"
              ? ("additional_mount" as const)
              : ("working_directory" as const),
        }),
      ),
      availableSpaces: yield* composerAvailableSpaces(data),
    })
  })
}

export function composerEnabledProviderIds(
  data: ProjectionData,
  spaceSlug: string,
) {
  return new Set(
    listServices(data, spaceSlug)
      .filter((service) => service.enabled && service.globallyActive)
      .flatMap((service) => {
        const capabilities = providerCapabilities(service, "composer_source")
        return capabilities.some((capability) =>
          Schema.is(ComposerSourceContributionSchema)(capability),
        )
          ? [service.id]
          : []
      }),
  )
}

export function projectComposerCommandEntries(input: {
  readonly query: ComposerProviderQueryInput
  readonly commands: ReadonlyArray<
    Schema.Schema.Type<typeof GatewayCommandInfoSchema>
  >
}) {
  return Effect.gen(function* () {
    const queryInput = yield* Schema.decodeUnknownEffect(
      ComposerProviderQueryInputSchema,
      { onExcessProperty: "error" },
    )(input.query)
    const commands = yield* Schema.decodeUnknownEffect(
      Schema.Array(GatewayCommandInfoSchema),
    )(input.commands)
    const query = queryInput.query.trim().toLowerCase()
    const limit = queryInput.limit ?? 20
    return yield* Schema.decodeUnknownEffect(
      ComposerProviderQueryResultSchema,
      { onExcessProperty: "error" },
    )({
      // A text-first send is never a command: no command action creates
      // Task and no composer entry sets a pre-send action.
      entries: commands
        .filter(
          (command) =>
            !query ||
            command.name.toLowerCase().includes(query) ||
            command.title.toLowerCase().includes(query) ||
            command.description?.toLowerCase().includes(query),
        )
        .slice(0, limit)
        .map((command) => ({
          entryId: command.id,
          label: command.title || command.name,
          detail: command.description,
          aliases: [command.name, command.title],
          action: {
            type: "invoke_command" as const,
            commandName: command.name,
          },
        })),
    })
  })
}

export function projectComposerFolderEntries(input: {
  readonly query: ComposerProviderQueryInput
  readonly folders: ReadonlyArray<Schema.Schema.Type<typeof SpaceFolderSchema>>
}) {
  return Effect.gen(function* () {
    const queryInput = yield* Schema.decodeUnknownEffect(
      ComposerProviderQueryInputSchema,
      { onExcessProperty: "error" },
    )(input.query)
    const folders = yield* Schema.decodeUnknownEffect(
      Schema.Array(SpaceFolderSchema),
    )(input.folders)
    const query = queryInput.query.trim().toLowerCase()
    const limit = queryInput.limit ?? 20
    return yield* Schema.decodeUnknownEffect(
      ComposerProviderQueryResultSchema,
      { onExcessProperty: "error" },
    )({
      entries: folders
        .filter(
          (folder) =>
            !query ||
            folder.displayName.toLowerCase().includes(query) ||
            folder.mentionHandle.toLowerCase().includes(query) ||
            folder.kindId.toLowerCase().includes(query),
        )
        .slice(0, limit)
        .map((folder) => ({
          entryId: folder.folderId,
          label: folder.displayName,
          detail: `${folder.kindId.replaceAll(/[.-]/g, " ")} · @${folder.mentionHandle}`,
          aliases: [folder.displayName, folder.mentionHandle, folder.kindId],
          action: {
            type: "insert_mention" as const,
            name: folder.displayName,
            path: `folder://${encodeURIComponent(folder.mentionHandle)}?folderId=${encodeURIComponent(folder.folderId)}&spaceId=${encodeURIComponent(folder.spaceId)}&family=${encodeURIComponent(folder.family)}`,
            content: folder.displayName,
          },
        })),
    })
  })
}
