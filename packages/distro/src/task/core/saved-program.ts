import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  savedProgramPath,
  type TaskProgram,
  type TaskSavedProgram,
} from "@outer/gate/contracts/task-execution"
import { Data, Effect, Option, Schema } from "effect"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { selectForScope } from "#outer/plugins/plugin-scope"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { spacePluginFilePath } from "@outer/gate/contracts/space-rules"

export class SavedProgramUnavailable extends Data.TaggedError(
  "SavedProgramUnavailable",
)<{
  readonly code: "saved_program_unknown" | "saved_program_unreadable"
  readonly message: string
  readonly cause?: unknown
}> {}

function unreadable(name: string) {
  return (cause: unknown) =>
    cause instanceof SavedProgramUnavailable
      ? cause
      : new SavedProgramUnavailable({
          code: "saved_program_unreadable",
          message: `The saved workflow ${name} could not be read.`,
          cause,
        })
}

function pluginCopyRoot(input: {
  readonly spaceId: string
  readonly personId: string | undefined
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    if (Option.isNone(loaded)) return Option.none<string>()
    const scope = yield* loaded.value.scopeOf({
      spaceId: input.spaceId,
      person: input.personId ?? null,
    })
    const copy = selectForScope((yield* loaded.value.current).plugins, {
      scope,
      pluginId: (plugin) => plugin.pluginId,
      places: (plugin) => plugin.places,
    }).find((plugin) => plugin.pluginId === input.pluginId)
    return copy === undefined ? Option.none<string>() : Option.some(copy.root)
  })
}

function readCopyFile(input: { readonly root: string; readonly path: string }) {
  return Effect.gen(function* () {
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    if (Option.isNone(loaded)) return null
    const content = yield* loaded.value.readCopyFile(input)
    return content === null || content.trim().length === 0 ? null : { content }
  })
}

function readFolderFile(input: {
  readonly folderId: string
  readonly versionId: string
  readonly path: string
}) {
  return Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
      input.folderId,
    )
    const version = yield* folders.getVersion(
      yield* folders.ownerForFolder(folderId),
      yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
        input.versionId,
      ),
    )
    const file = yield* (yield* SpaceFolderRuntimeService).spaceFolderFile({
      version,
      path: input.path,
    })
    return file === null || file.content.trim().length === 0 ? null : file
  })
}

function savedProgramVersion(input: {
  readonly spaceId: string
  readonly personId: string | undefined
  readonly executor: TaskSavedProgram
}) {
  return Effect.gen(function* () {
    const view = yield* (yield* SpaceRulesStore).current(input.spaceId)
    const pluginId = input.executor.plugin
    const spaceFolder = {
      folderId: view.revision.folderId,
      versionId: view.revision.versionId,
    }
    if (pluginId === undefined)
      return {
        ...spaceFolder,
        path: savedProgramPath(input.executor.saved),
        place: "the Space folder",
      }
    const spaceCopy = spacePluginFilePath(
      pluginId,
      `${input.executor.saved}.js`,
    )
    if ((yield* readFolderFile({ ...spaceFolder, path: spaceCopy })) !== null)
      return { ...spaceFolder, path: spaceCopy, place: "the Space folder" }
    const root = yield* pluginCopyRoot({
      spaceId: input.spaceId,
      personId: input.personId,
      pluginId,
    })
    if (Option.isNone(root))
      return yield* new SavedProgramUnavailable({
        code: "saved_program_unknown",
        message: `saved_program_unknown: neither the Space nor its author's account has the plugin ${pluginId} on to read the saved workflow ${input.executor.saved} from.`,
      })
    return {
      root: root.value,
      path: savedProgramPath(input.executor.saved),
      place: `the plugin ${pluginId}`,
    }
  })
}

export function readSavedProgram(input: {
  readonly spaceId: string
  readonly personId?: string
  readonly executor: TaskSavedProgram
}) {
  const name = input.executor.saved
  return Effect.gen(function* () {
    const located = yield* savedProgramVersion({
      spaceId: input.spaceId,
      personId: input.personId,
      executor: input.executor,
    })
    const file =
      located.root !== undefined
        ? yield* readCopyFile({ root: located.root, path: located.path })
        : yield* readFolderFile(located)
    if (file === null)
      return yield* new SavedProgramUnavailable({
        code: "saved_program_unknown",
        message: `saved_program_unknown: ${located.place} has no saved workflow ${located.path}.`,
      })
    const program: TaskProgram = {
      kind: "program",
      language: "code_mode",
      source: file.content,
      saved: name,
    }
    return input.executor.plugin === undefined
      ? program
      : { ...program, plugin: input.executor.plugin }
  }).pipe(Effect.mapError(unreadable(name)))
}
