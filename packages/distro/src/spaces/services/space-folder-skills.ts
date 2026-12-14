import {
  PREPARED_SKILL_MAX_MEMBERS,
  PREPARED_SKILL_MAX_MEMBER_BYTES,
  PREPARED_SKILL_MAX_TOTAL_BYTES,
  SPACE_SKILLS_DIRECTORY,
} from "@outer/gate/contracts/prepared-skill"
import {
  type ManagedFileTreeEntry,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Data, Effect, Option, Schema } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { spaceFolderPolicy } from "#outer/spaces/bound-folders"
import { SpaceRulesStore, type SpaceRulesPin } from "#outer/spaces/space-rules"
import {
  prepareFolderSkill,
  type FolderSkills,
  type SkillFolderTask,
} from "#outer/spaces/services/folder-skill-package"
import { readFolderSkills } from "#outer/spaces/services/folder-skills"
import { sha256Hex } from "#outer/crypto/hash"

export type SpaceFolderSkills = FolderSkills

export class SpaceSkillsRefused extends Data.TaggedError("SpaceSkillsRefused")<{
  readonly code: "managed_folder_required" | "too_many_skills"
  readonly message: string
}> {}

function mediaType(path: string) {
  if (path.endsWith(".md")) return "text/markdown"
  if (path.endsWith(".json")) return "application/json"
  if (path.endsWith(".txt")) return "text/plain"
  if (path.endsWith(".png")) return "image/png"
  if (path.endsWith(".svg")) return "image/svg+xml"
  return "application/octet-stream"
}

function packageFiles(entries: ReadonlyArray<ManagedFileTreeEntry>) {
  return Effect.gen(function* () {
    if (entries.some((entry) => entry.kind === "symlink"))
      return yield* Effect.fail(
        new Error("Skill packages cannot contain links."),
      )
    const files = entries.filter((entry) => entry.kind === "file")
    if (
      files.length > PREPARED_SKILL_MAX_MEMBERS ||
      files.some((file) => file.byteLength > PREPARED_SKILL_MAX_MEMBER_BYTES) ||
      files.reduce((bytes, file) => bytes + file.byteLength, 0) >
        PREPARED_SKILL_MAX_TOTAL_BYTES
    )
      return yield* Effect.fail(
        new Error("The skill package exceeds its size limits."),
      )
    return files
  })
}

function prepareSpaceSkill(input: {
  readonly spaceId: string
  readonly versionId: string
  readonly name: string
  readonly entries: ReadonlyArray<ManagedFileTreeEntry>
}) {
  return Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const prefix = `${SPACE_SKILLS_DIRECTORY}/${input.name}/`
    const files = yield* packageFiles(input.entries)
    const members = yield* Effect.forEach(
      files,
      (file) =>
        Effect.gen(function* () {
          const bytes = yield* runtime.content.readChunk({
            contentDigest: file.blobAddress,
            offset: 0,
            maxBytes: file.byteLength + 1,
          })
          if (bytes.byteLength !== file.byteLength)
            return yield* Effect.fail(
              new Error(`Skill file ${file.path} has changed size.`),
            )
          const path = file.path.slice(prefix.length)
          return {
            path,
            bytes,
            mediaType: mediaType(path),
            executable: file.kind === "file" && (file.mode & 0o111) !== 0,
          }
        }),
      { concurrency: 8 },
    )
    const preparedSkill = yield* prepareFolderSkill({
      name: input.name,
      owner: { kind: "space", ownerId: input.spaceId },
      bundle: {
        bundleId: input.spaceId,
        version: `sha256:${yield* sha256Hex([input.versionId])}`,
      },
      members,
    })
    return {
      preparedSkill,
      source: {
        kind: "space_folder" as const,
        sourceId: input.spaceId,
        bundleFingerprint: preparedSkill.package.fingerprint,
      },
      ownerEnabled: true,
    }
  })
}

export function readSpaceFolderSkills(input: {
  readonly spaceId: string
  readonly rules?: SpaceRulesPin | undefined
  readonly folderTask?: SkillFolderTask | undefined
}) {
  return Effect.gen(function* () {
    const store = yield* SpaceRulesStore
    const view = yield* input.rules === undefined
      ? store.current(input.spaceId)
      : store.at({ spaceId: input.spaceId, pin: input.rules })
    const native = yield* spaceFolderPolicy(view.file, input.spaceId).pipe(
      Effect.map(({ native }) => native),
      Effect.orElseSucceed(() => []),
    )
    const folderSkills = yield* readFolderSkills({
      spaceId: input.spaceId,
      owner: view.owner,
      folders: native,
      folderTask: input.folderTask,
    })
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const version = yield* repository.getVersion(
      view.owner,
      yield* Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
        view.revision.versionId,
      ),
    )
    const address = manifestAddressOf(version)
    if (Option.isNone(address))
      return yield* new SpaceSkillsRefused({
        code: "managed_folder_required",
        message: "Space skills require a managed Space folder.",
      })
    yield* runtime.ensureManifestPaths({
      spaceId: input.spaceId,
      folderId: version.ref.folderId,
      manifestAddress: address.value,
      preferPairId: null,
      paths: [SPACE_SKILLS_DIRECTORY],
    })
    const manifest = yield* runtime.spaceFolderManifest(version)
    const blocked = manifest.entries.find(
      (entry) =>
        (entry.path === ".outer" || entry.path === SPACE_SKILLS_DIRECTORY) &&
        entry.kind !== "directory",
    )
    if (blocked !== undefined)
      return {
        entries: folderSkills.entries,
        diagnostics: [
          ...folderSkills.diagnostics,
          {
            code: "space_skill_invalid",
            message: `${blocked.path} must be a directory.`,
          },
        ],
      } satisfies SpaceFolderSkills
    const prefix = `${SPACE_SKILLS_DIRECTORY}/`
    const files = manifest.entries.filter((entry) =>
      entry.path.startsWith(prefix),
    )
    const names = [
      ...new Set(
        files.map((entry) => entry.path.slice(prefix.length).split("/")[0]!),
      ),
    ].sort()
    if (names.length > PREPARED_SKILL_MAX_MEMBERS)
      return yield* new SpaceSkillsRefused({
        code: "too_many_skills",
        message: "The Space contains too many skill packages.",
      })
    const entries: Array<SpaceFolderSkills["entries"][number]> = [
      ...folderSkills.entries,
    ]
    const diagnostics: Array<SpaceFolderSkills["diagnostics"][number]> = [
      ...folderSkills.diagnostics,
    ]
    for (const name of names) {
      const root = `${prefix}${name}`
      const result = yield* prepareSpaceSkill({
        spaceId: input.spaceId,
        versionId: version.ref.versionId,
        name,
        entries: files.filter(
          (entry) => entry.path === root || entry.path.startsWith(`${root}/`),
        ),
      }).pipe(Effect.result)
      if (result._tag === "Success") {
        entries.push(result.success)
        continue
      }
      const reason =
        result.failure instanceof Error
          ? String(result.failure)
          : result.failure.message
      diagnostics.push({
        code: "space_skill_invalid",
        message: `${root}: ${reason}`.slice(0, 1_024),
      })
    }
    return {
      entries,
      diagnostics: diagnostics.slice(0, 64),
    } satisfies SpaceFolderSkills
  }).pipe(
    Effect.mapError(
      (cause) =>
        new Error("The Space's skill packages could not be read.", { cause }),
    ),
  )
}
