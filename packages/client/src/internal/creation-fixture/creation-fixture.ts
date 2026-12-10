import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { Effect, Layer, Schema } from "effect"
import {
  makeCreationLayer,
  makeFolderMentionHandle,
  type CreationCatalog,
  type CreationResult,
} from "#creation-data"
import { CLIENT_FIXTURE_SPACES } from "#internal/client-fixture-spaces"

export const makeCreationFixtureLayer = (
  onCreatedSpace?: (space: CreationCatalog["spaces"][number]) => void,
) =>
  Layer.unwrap(
    Effect.sync(() => {
      const spaces: Array<CreationCatalog["spaces"][number]> =
        CLIENT_FIXTURE_SPACES.map((space) => ({
          id: `space:${space.id}`,
          slug: space.id,
          displayName: space.label,
          description: space.description,
        }))
      const folders = new Map<
        string,
        {
          displayName: string
          readonly kind: string
          readonly localFolder: string | undefined
          spaceIds: ReadonlyArray<string>
        }
      >()
      const kinds: CreationCatalog["kinds"] = [
        {
          id: "outer.native.managed-file-tree",
          label: "Managed folder",
          description: "A folder for files shared with this Space.",
          credentialPolicy: "forbidden",
          supportsFolder: true,
          fields: [],
        },
        {
          id: "outer.vcs.git",
          label: "Git repository",
          description:
            "Connect a repository, including a shared library of skills.",
          credentialPolicy: "optional",
          supportsFolder: true,
          fields: [
            {
              field: "remote",
              label: "Remote URL",
              description: "HTTPS or SSH Git remote.",
              control: "url",
              required: true,
              defaultValue: null,
              options: [],
            },
            {
              field: "defaultBranch",
              label: "Default branch",
              description: null,
              control: "text",
              required: true,
              defaultValue: "main",
              options: [],
            },
          ],
        },
        {
          id: "outer.vcs.jj",
          label: "Jujutsu repository",
          description:
            "A Jujutsu repository with provider-owned colocated custody.",
          credentialPolicy: "optional",
          supportsFolder: true,
          fields: [
            {
              field: "remote",
              label: "Remote URL",
              description: "HTTPS or SSH Git-compatible remote.",
              control: "url",
              required: true,
              defaultValue: null,
              options: [],
            },
            {
              field: "defaultBookmark",
              label: "Default bookmark",
              description: null,
              control: "text",
              required: true,
              defaultValue: "main",
              options: [],
            },
          ],
        },
      ]
      return makeCreationLayer((command) =>
        Effect.runPromise(
          Effect.sync((): CreationResult => {
            if (command.kind === "catalog")
              return {
                kind: "catalog",
                catalog: {
                  spaces: [...spaces],
                  kinds,
                  computers: [
                    {
                      computerId: "computer:fixture",
                      name: "MacBook Pro",
                      thisComputer: true,
                    },
                    {
                      computerId: "computer:fixture-studio",
                      name: "Mac Studio",
                      thisComputer: false,
                    },
                  ],
                  folderPicker: true,
                  execution: {
                    modelScope: "all",
                    selectedChoiceId: null,
                    owner: "Fixture",
                    mayChange: { agent: true },
                    configured: false,
                    providers: [],
                    processors: [
                      {
                        processorId: "codex",
                        label: "Codex",
                        signIn: "signed_in",
                        providerSelection: "native",
                        providerIds: ["openai"],
                      },
                      {
                        processorId: "claude-code",
                        label: "Claude Code",
                        signIn: "signed_in",
                        providerSelection: "native",
                        providerIds: ["anthropic"],
                      },
                    ],
                    choices: [
                      {
                        choiceId: "codex-model",
                        label: "GPT-5.4",
                        available: true,
                        providerId: "openai",
                        processorId: "codex",
                        modelRouteRef: {
                          kind: "model_route",
                          accessProviderId: "openai",
                          routeId: "gpt-5.4",
                        },
                        variants: ["low", "medium", "high"],
                        speedTiers: ["fast"],
                      },
                      {
                        choiceId: "claude-model",
                        label: "Claude Sonnet",
                        available: true,
                        providerId: "anthropic",
                        processorId: "claude-code",
                        modelRouteRef: {
                          kind: "model_route",
                          accessProviderId: "anthropic",
                          routeId: "claude-sonnet",
                        },
                        variants: ["low", "high"],
                      },
                    ],
                  },
                },
              }
            if (command.kind === "choose-folder")
              return {
                kind: "picked_folder",
                path: "/Users/demo/Projects/shared-files",
              }
            if (command.kind === "space") {
              const baseSlug =
                command.displayName
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/gu, "-")
                  .replace(/^-|-$/gu, "") || "space"
              let slug = baseSlug
              let suffix = 2
              while (spaces.some((space) => space.slug === slug)) {
                slug = `${baseSlug}-${suffix}`
                suffix += 1
              }
              const space = {
                id: `space:${slug}`,
                slug,
                displayName: command.displayName,
                description: command.description,
                spaceAvatar: command.spaceAvatar,
                spaceColor: command.spaceColor,
              }
              spaces.push(space)
              onCreatedSpace?.(space)
              return { kind: "space", space }
            }
            if (command.kind === "spaces")
              return { kind: "spaces", spaces: [...spaces] }
            if (command.kind === "account-folders")
              return {
                kind: "account-folders",
                list: {
                  spaces: [...spaces],
                  folders: [...folders].map(([folderId, folder]) => ({
                    folderId,
                    displayName: folder.displayName,
                    kind: folder.kind,
                    family: "materializable_file_tree",
                    owned: true,
                    generation: 1,
                    spaceIds: folder.spaceIds,
                    ...(folder.localFolder === undefined
                      ? {}
                      : { localFolder: folder.localFolder }),
                  })),
                },
              }
            if (command.kind === "attach-folder") {
              const folder = folders.get(command.folderId)
              if (folder !== undefined)
                folder.spaceIds = [
                  ...folder.spaceIds.filter(
                    (spaceId) => !command.detach.includes(spaceId),
                  ),
                  ...command.attach.filter(
                    (spaceId) => !folder.spaceIds.includes(spaceId),
                  ),
                ]
              return {
                kind: "folder-changed",
                folderId: command.folderId,
              }
            }
            if (command.kind === "space-folder")
              return { kind: "space-folder", path: null }
            if (command.kind === "folder-upload-step")
              return {
                kind: "folder-upload",
                answer: {
                  kind: "refused",
                  code: "unreachable",
                  message: "Uploads are not part of this preview.",
                },
              }
            if (command.kind === "delete-space") {
              const index = spaces.findIndex(
                (space) => space.slug === command.slug,
              )
              if (index >= 0) spaces.splice(index, 1)
              return { kind: "space-deleted", slug: command.slug }
            }
            if (command.kind === "rename-folder") {
              const folder = folders.get(command.folderId)
              if (folder !== undefined)
                folder.displayName = command.displayName.trim()
              return {
                kind: "folder-changed",
                folderId: command.folderId,
              }
            }
            if (command.kind === "list-folder-mirrors")
              return {
                kind: "folder-mirrors",
                result: {
                  localComputerId:
                    Schema.decodeUnknownSync(ComputerIdSchema)(
                      "computer:fixture",
                    ),
                  mirrors: [],
                },
              }
            if (command.kind === "inspect-folder-mirror")
              return {
                kind: "folder-mirror-inspect",
                result: {
                  status: "empty_or_new",
                  resolvedPath: command.localPath,
                  message: "Ready to sync to this folder.",
                },
              }
            if (
              command.kind === "bind-folder-mirror" ||
              command.kind === "update-folder-mirror" ||
              command.kind === "sync-folder-mirror" ||
              command.kind === "set-folder-authority"
            )
              return {
                kind: "failed",
                failure: {
                  _tag: "CreationFailure",
                  message: "Sync changes are not part of this preview.",
                },
              }
            if (command.kind === "unbind-folder-mirror")
              return { kind: "folder-mirror-unbound", unbound: true }
            if (command.kind === "remove-folder") {
              folders.delete(command.folderId)
              return {
                kind: "folder-changed",
                folderId: command.folderId,
              }
            }
            const key = makeFolderMentionHandle(
              command.displayName,
              [...folders.keys()].map((id) => id.replace(/^folder:/u, "")),
            )
            folders.set(`folder:${key}`, {
              displayName: command.displayName,
              kind:
                kinds.find((kind) => kind.id === command.kindId)?.label ??
                command.kindId,
              localFolder:
                command.source?.computerId === "computer:fixture"
                  ? command.source.path
                  : undefined,
              spaceIds: command.spaceIds,
            })
            return {
              kind: "folder",
              folderId: `folder:${key}`,
              displayName: command.displayName,
            }
          }),
        ),
      )
    }),
  )
