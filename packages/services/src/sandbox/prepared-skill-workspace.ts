import type { FolderContentStore } from "#services/folder-content/index"
import type { SandboxHostPreparedSkillPackage } from "#services/sandbox/host"
import {
  folderLogicalWorkspaceFromEntries,
  type WorkspaceHostBinding,
} from "#services/sandbox/workspace-provider"
import type { FolderLogicalMaterializationSet } from "@outer/gate/contracts/space-folders"
import { Effect, Path } from "effect"

export function preparedSkillProcessorWorkspace(input: {
  readonly packages: ReadonlyArray<SandboxHostPreparedSkillPackage>
  readonly content: Pick<FolderContentStore, "importBytes">
}) {
  return Effect.gen(function* () {
    if (
      new Set(input.packages.map((skill) => skill.skillId)).size !==
      input.packages.length
    )
      return yield* Effect.fail(new Error("Prepared Skill IDs must be unique."))
    const files = yield* Effect.forEach(
      input.packages.flatMap((skill) =>
        skill.members.map((member) => ({ skill, member })),
      ),
      ({ skill, member }) =>
        input.content.importBytes(member.bytes).pipe(
          Effect.flatMap((stored) =>
            stored.contentDigest === member.contentAddress
              ? Effect.succeed({
                  kind: "file" as const,
                  path: `skills/${skill.skillId}/${member.path}`,
                  mode: member.executable === true ? 0o555 : 0o444,
                  byteLength: stored.byteLength,
                  contentDigest: stored.contentDigest,
                })
              : Effect.fail(
                  new Error(
                    `Prepared Skill member ${member.path} changed beneath its content address.`,
                  ),
                ),
          ),
        ),
    )
    return yield* folderLogicalWorkspaceFromEntries({
      logicalTarget: "/workspace/processor",
      entries: [{ kind: "directory", path: "skills", mode: 0o555 }, ...files],
    })
  })
}

export function preparedSkillMountWorkspace(input: {
  readonly skills: FolderLogicalMaterializationSet
  readonly mounts: WorkspaceHostBinding["mounts"]
  readonly processorDir: string
  readonly skillsDir: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const mount = input.mounts.find(
      (candidate) => candidate.hostPath === input.processorDir,
    )
    const folderPath = path.relative(input.processorDir, input.skillsDir)
    if (
      mount === undefined ||
      (folderPath !== "skills" && path.dirname(folderPath) !== "skills")
    )
      return undefined
    return yield* folderLogicalWorkspaceFromEntries({
      logicalTarget: mount.targetPath,
      entries: input.skills
        .flatMap((page) => page.entries)
        .map((entry) => ({
          ...entry,
          path:
            entry.path === "skills"
              ? folderPath
              : path.join(folderPath, path.relative("skills", entry.path)),
        })),
    })
  })
}
