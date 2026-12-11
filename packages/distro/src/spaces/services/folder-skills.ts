import { inventoryPreparedSkillDirectory } from "@outer/authoring"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { PREPARED_SKILL_MAX_MEMBERS } from "@outer/gate/contracts/prepared-skill"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import {
  TaskFolderBindingSetSchema,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { Effect, FileSystem, Path, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import {
  prepareFolderSkill,
  type FolderSkills,
  type SkillFolderTask,
} from "#outer/spaces/services/folder-skill-package"

function skillDirectory(root: string, directory: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    let current = yield* fs.realPath(root)
    for (const part of directory === "." ? [] : directory.split("/")) {
      const next = path.join(current, part)
      if ((yield* fs.realPath(next)) !== next)
        return yield* Effect.fail(
          new Error("Skill directories cannot contain links."),
        )
      current = next
    }
    if ((yield* fs.stat(current)).type !== "Directory")
      return yield* Effect.fail(
        new Error("The skill source must be a directory."),
      )
    return current
  })
}

const FOLDER_SKILLS_CACHE_LIMIT = 128
const folderSkillsCacheByRuntime = new WeakMap<
  object,
  Map<string, FolderSkills>
>()

function readLibrary(input: {
  readonly owner: OwnerPrincipalRef
  readonly version: SpaceFolderVersion
  readonly directory: string
  readonly taskId: string | undefined
}) {
  return Effect.gen(function* () {
    const folderRuntime = yield* SpaceFolderRuntimeService
    const cacheable = input.taskId === undefined
    const ownerKey =
      input.owner.kind === "context_identity"
        ? `context_identity\0${input.owner.contextIdentityId}`
        : `collective\0${input.owner.collectiveContextId}`
    const cacheKey = cacheable
      ? `${ownerKey}\0${input.version.ref.folderId}\0${input.version.ref.versionId}\0${input.directory}`
      : undefined
    let runtimeCache: Map<string, FolderSkills> | undefined
    if (cacheKey !== undefined) {
      runtimeCache = folderSkillsCacheByRuntime.get(folderRuntime)
      const cached = runtimeCache?.get(cacheKey)
      if (cached !== undefined) return cached
    }
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const tree = yield* folderRuntime.folderVersionTree(input.owner, {
      folderId: input.version.ref.folderId,
      versionId: input.version.ref.versionId,
      taskId: input.taskId,
    })
    const directory = yield* skillDirectory(tree, input.directory)
    const names = (yield* fs.readDirectory(directory)).sort()
    if (names.length > PREPARED_SKILL_MAX_MEMBERS)
      return yield* Effect.fail(
        new Error("The skill directory contains too many entries."),
      )
    const bundle = {
      bundleId: `sha256:${yield* sha256Hex([JSON.stringify([input.version.ref.folderId, input.directory])])}`,
      version: `sha256:${yield* sha256Hex([input.version.ref.versionId])}`,
    }
    const entries: Array<FolderSkills["entries"][number]> = []
    const diagnostics: Array<FolderSkills["diagnostics"][number]> = []
    for (const name of names) {
      const result = yield* Effect.gen(function* () {
        const packageRoot = path.join(directory, name)
        if ((yield* fs.realPath(packageRoot)) !== packageRoot)
          return yield* Effect.fail(
            new Error("Skill packages cannot be links."),
          )
        if (
          (yield* fs.stat(packageRoot)).type !== "Directory" ||
          !(yield* fs.exists(path.join(packageRoot, "SKILL.md")))
        )
          return null
        const preparedSkill = yield* prepareFolderSkill({
          name,
          owner: { kind: "folder", ownerId: input.version.ref.folderId },
          bundle,
          members: yield* inventoryPreparedSkillDirectory({ packageRoot }),
        })
        return {
          preparedSkill,
          source: {
            kind: "folder" as const,
            sourceId: input.version.ref.folderId,
            versionId: input.version.ref.versionId,
            directory: input.directory,
            bundleFingerprint: preparedSkill.package.fingerprint,
          },
          ownerEnabled: true,
        }
      }).pipe(Effect.result)
      if (result._tag === "Success") {
        if (result.success !== null) entries.push(result.success)
      } else
        diagnostics.push({
          code: "folder_skill_invalid",
          message:
            `${input.version.ref.folderId}/${input.directory}/${name}: ${String(result.failure)}`.slice(
              0,
              1_024,
            ),
        })
    }
    const built = { entries, diagnostics } satisfies FolderSkills
    if (cacheKey !== undefined) {
      if (runtimeCache === undefined) {
        runtimeCache = new Map()
        folderSkillsCacheByRuntime.set(folderRuntime, runtimeCache)
      }
      runtimeCache.set(cacheKey, built)
      if (runtimeCache.size > FOLDER_SKILLS_CACHE_LIMIT) {
        const oldest = runtimeCache.keys().next()
        if (!oldest.done) runtimeCache.delete(oldest.value)
      }
    }
    return built
  }).pipe(Effect.scoped)
}

export function readFolderSkills(input: {
  readonly spaceId: string
  readonly owner: OwnerPrincipalRef
  readonly folders: SpaceRules["folders"]
  readonly folderTask?: SkillFolderTask | undefined
}) {
  return Effect.gen(function* () {
    const sources = (input.folders ?? []).filter(
      (entry) => entry.skills !== undefined,
    )
    if (sources.length === 0)
      return { entries: [], diagnostics: [] } satisfies FolderSkills
    const repository = yield* SpaceFolderRepository
    const task = input.folderTask
    const bindings =
      task === undefined
        ? null
        : yield* repository.getTaskRecord(task.taskId).pipe(
            Effect.flatMap((record) =>
              Schema.decodeUnknownEffect(TaskFolderBindingSetSchema)(
                record.folderBindings,
              ),
            ),
            Effect.map((set) => set.bindings),
          )
    const entries: Array<FolderSkills["entries"][number]> = []
    const diagnostics: Array<FolderSkills["diagnostics"][number]> = []
    for (const source of sources) {
      const binding = bindings?.find(
        (candidate) =>
          candidate.folderId === source.folderId &&
          candidate.status === "active" &&
          candidate.kind === "workspace",
      )
      if (task !== undefined && binding === undefined) continue
      const result = yield* Effect.gen(function* () {
        if (
          task === undefined &&
          !(yield* repository.sharing(
            input.owner,
            source.folderId,
          )).attachments.some(
            (attachment) => attachment.spaceId === input.spaceId,
          )
        )
          return yield* Effect.fail(
            new Error("The skill Folder is no longer attached or accessible."),
          )
        const version = yield* task !== undefined &&
        binding?.kind === "workspace"
          ? repository.getTaskBoundVersion(
              task.owner,
              task.taskId,
              source.folderId,
              binding.baseVersionRef.versionId,
            )
          : repository.head(input.owner, source.folderId)
        return yield* readLibrary({
          owner: task?.owner ?? input.owner,
          version,
          directory: source.skills!.directory,
          taskId: task?.taskId,
        })
      }).pipe(Effect.result)
      if (result._tag === "Success") {
        entries.push(...result.success.entries)
        diagnostics.push(...result.success.diagnostics)
      } else
        diagnostics.push({
          code: "folder_skill_unavailable",
          message: `${source.folderId}: ${String(result.failure)}`.slice(
            0,
            1_024,
          ),
        })
    }
    return {
      entries,
      diagnostics: [
        ...diagnostics.filter(
          (diagnostic) => diagnostic.code === "folder_skill_unavailable",
        ),
        ...diagnostics.filter(
          (diagnostic) => diagnostic.code !== "folder_skill_unavailable",
        ),
      ].slice(0, 64),
    } satisfies FolderSkills
  })
}
