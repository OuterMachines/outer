import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  type FolderFileEntry,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Effect, Layer, Schema, type Types } from "effect"
import {
  makeCreationLayer,
  makeFolderMentionHandle,
  type CreationCatalog,
  type CreationResult,
} from "#creation-data"
import { makeVolumeFixture } from "#internal/volume-fixture"
import {
  CLIENT_FIXTURE_SPACES,
  FIXTURE_SPACE_COLORS,
} from "#internal/client-fixture-spaces"
import {
  addUploadedFilesToExplorer,
  countFolderItems,
  createExplorerDirectory,
  deleteExplorerEntry,
  getFolderNode,
  listFolderEntries,
  moveExplorerEntry,
  renameExplorerEntry,
  searchFolderEntries,
} from "#internal/folder-explorer-store"

export const makeCreationFixtureLayer = (
  spaceCount: number | undefined,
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
          spaceColor: FIXTURE_SPACE_COLORS.get(space.id),
        }))
      const projects = [
        "Atlas",
        "Birch",
        "Cedar",
        "Delta",
        "Echo",
        "Fjord",
        "Grove",
        "Harbor",
      ]
      const groups = [
        "Studio",
        "Lab",
        "Design",
        "Research",
        "Ops",
        "Team",
        "Works",
        "Notes",
      ]
      for (let index = 0; spaces.length < (spaceCount ?? 0); index += 1) {
        const project = projects[index % projects.length]
        const group =
          groups[Math.floor(index / projects.length) % groups.length]
        const number = spaces.length + 1
        const slug = `project-${number}`
        const space = {
          id: `space:${slug}`,
          slug,
          displayName: `${project} ${number} ${group}`,
          spaceColor:
            OUTER_IDENTITY_PALETTE[index % OUTER_IDENTITY_PALETTE.length]?.id,
        }
        spaces.push(space)
        onCreatedSpace?.(space)
      }
      const folders = new Map<
        string,
        {
          displayName: string
          readonly kind: string
          readonly localFolder: string | undefined
          spaceIds: ReadonlyArray<string>
        }
      >([
        [
          "space_folder:outer-folder",
          {
            displayName: "Space folder",
            kind: "Managed folder",
            localFolder: undefined,
            spaceIds: ["space:outer"],
          },
        ],
        [
          "space_folder:outer-repository",
          {
            displayName: "outer",
            kind: "Git repository",
            localFolder: "/Users/demo/Code/aster",
            spaceIds: ["space:outer"],
          },
        ],
        [
          "folder:product-assets",
          {
            displayName: "Q4 Launch Assets",
            kind: "Managed folder",
            localFolder: undefined,
            spaceIds: ["space:outer", "space:design"],
          },
        ],
      ])
      const volume = makeVolumeFixture()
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
                      computerId: "computer_fixture",
                      name: "MacBook Pro",
                      thisComputer: true,
                    },
                    {
                      computerId: "computer_fixture_studio",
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
            if (command.kind === "folder-access")
              return {
                kind: "failed",
                failure: {
                  _tag: "CreationFailure",
                  message:
                    "A connected Gateway is required to manage Folder access.",
                },
              }
            if (command.kind === "volume")
              return { kind: "volume", result: volume.run(command.input) }
            if (command.kind === "account-folders")
              return {
                kind: "account-folders",
                list: {
                  spaces: [...spaces],
                  folders: [
                    volume.entry(),
                    ...[...folders].map(([folderId, folder]) => ({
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
                  ],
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
                      "computer_fixture",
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
            if (command.kind === "list-folder-files") {
              const folder = folders.get(command.folderId)
              const isVolume = command.folderId.startsWith("volume:")
              const writable =
                !isVolume &&
                (folder === undefined || folder.kind === "Managed folder")
              const query = (command.query ?? "").trim()
              const nodes =
                query === ""
                  ? listFolderEntries(command.folderId, command.path)
                  : searchFolderEntries(command.folderId, command.path, query)
              return {
                kind: "folder-files-list",
                result: {
                  folderId: Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                    command.folderId,
                  ),
                  path: command.path,
                  writable,
                  truncated: false,
                  entries: nodes.map((node) => {
                    const name = node.path.split("/").at(-1) ?? node.path
                    const entry: Types.Mutable<FolderFileEntry> = {
                      path: node.path,
                      name,
                      kind: node.kind,
                      sizeBytes: node.sizeBytes,
                    }
                    if (!isVolume) entry.modifiedAt = node.modifiedAt
                    if (node.mediaType !== undefined)
                      entry.mediaType = node.mediaType
                    if (node.kind === "dir")
                      entry.itemCount = countFolderItems(
                        command.folderId,
                        node.path,
                      )
                    if (node.producerTaskId !== undefined)
                      entry.producerTaskId = node.producerTaskId
                    return entry
                  }),
                },
              }
            }
            if (command.kind === "read-folder-file") {
              const node = getFolderNode(command.folderId, command.path)
              const src = node?.src ?? node?.previewSrc ?? node?.videoSrc
              if (node === undefined || src === undefined) {
                return {
                  kind: "failed",
                  failure: {
                    _tag: "CreationFailure",
                    message: "This file could not be loaded.",
                  },
                }
              }
              return {
                kind: "folder-file-read",
                result: {
                  src,
                  mediaType: node.mediaType ?? "application/octet-stream",
                },
              }
            }
            if (command.kind === "mutate-folder-files") {
              const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                command.folderId,
              )
              const m = command.mutation
              if (m.kind === "mkdir") {
                const idx = m.path.lastIndexOf("/")
                const parent = idx < 0 ? "" : m.path.slice(0, idx)
                const name = idx < 0 ? m.path : m.path.slice(idx + 1)
                const res = createExplorerDirectory(
                  command.folderId,
                  parent,
                  name,
                )
                return res.ok
                  ? {
                      kind: "folder-files-mutated",
                      result: { folderId, paths: [res.path] },
                    }
                  : {
                      kind: "failed",
                      failure: { _tag: "CreationFailure", message: res.error },
                    }
              }
              if (m.kind === "rename") {
                const res = renameExplorerEntry(
                  command.folderId,
                  m.path,
                  m.newName,
                )
                return res.ok
                  ? {
                      kind: "folder-files-mutated",
                      result: { folderId, paths: [res.path] },
                    }
                  : {
                      kind: "failed",
                      failure: { _tag: "CreationFailure", message: res.error },
                    }
              }
              if (m.kind === "move") {
                const res = moveExplorerEntry(
                  command.folderId,
                  m.path,
                  m.targetDir,
                )
                return res.ok
                  ? {
                      kind: "folder-files-mutated",
                      result: { folderId, paths: [res.path] },
                    }
                  : {
                      kind: "failed",
                      failure: { _tag: "CreationFailure", message: res.error },
                    }
              }
              if (m.kind === "delete") {
                const ok = deleteExplorerEntry(command.folderId, m.path)
                return ok
                  ? {
                      kind: "folder-files-mutated",
                      result: { folderId, paths: [m.path] },
                    }
                  : {
                      kind: "failed",
                      failure: {
                        _tag: "CreationFailure",
                        message: "Item was not found.",
                      },
                    }
              }
              if (m.kind === "upload") {
                const files = m.files.map((item) => {
                  const bin = atob(item.dataBase64)
                  const bytes = new Uint8Array(bin.length)
                  for (let i = 0; i < bin.length; i += 1)
                    bytes[i] = bin.charCodeAt(i)
                  const name =
                    item.relativePath.split("/").at(-1) ?? item.relativePath
                  return {
                    relativePath: item.relativePath,
                    file: new File([bytes], name),
                  }
                })
                addUploadedFilesToExplorer(command.folderId, m.targetDir, files)
                return {
                  kind: "folder-files-mutated",
                  result: {
                    folderId,
                    paths: m.files.map((item) =>
                      m.targetDir === ""
                        ? item.relativePath
                        : `${m.targetDir}/${item.relativePath}`,
                    ),
                  },
                }
              }
              return {
                kind: "folder-files-mutated",
                result: {
                  folderId,
                  paths: [
                    m.targetDir === "" ? m.name : `${m.targetDir}/${m.name}`,
                  ],
                },
              }
            }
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
                command.source?.computerId === "computer_fixture"
                  ? command.source.path
                  : undefined,
              spaceIds: command.spaceIds,
            })
            return {
              kind: "folder",
              folderId: `folder:${key}`,
              displayName: command.displayName,
            }
          }).pipe(
            Effect.delay(
              command.kind === "volume" && command.input.action === "moveAt"
                ? "700 millis"
                : 0,
            ),
          ),
        ),
      )
    }),
  )
