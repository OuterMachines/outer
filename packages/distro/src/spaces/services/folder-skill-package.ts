import {
  prepareSkillEntry,
  type PreparedSkillSourceMember,
} from "@outer/authoring"
import { parseDeclarativeSkillFrontmatter } from "@outer/authoring/declarative-bundle-schema"
import type {
  CurrentPreparedSkillRegistry,
  CurrentPreparedSkillRegistryEntry,
  PreparedSkillEntry,
} from "@outer/gate/contracts/prepared-skill"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { Effect } from "effect"
import { putSkillObjectBytes } from "#outer/task/invocation/skill-object-store"

export type FolderSkills = {
  readonly entries: ReadonlyArray<{
    readonly preparedSkill: CurrentPreparedSkillRegistryEntry["preparedSkill"]
    readonly source: CurrentPreparedSkillRegistryEntry["source"]
    readonly ownerEnabled: boolean
  }>
  readonly diagnostics: CurrentPreparedSkillRegistry["diagnostics"]
}

export type SkillFolderTask = {
  readonly taskId: string
  readonly owner: OwnerPrincipalRef
}

export function prepareFolderSkill(input: {
  readonly name: string
  readonly owner: PreparedSkillEntry["owner"]
  readonly bundle: PreparedSkillEntry["bundle"]
  readonly members: ReadonlyArray<PreparedSkillSourceMember>
}) {
  return Effect.gen(function* () {
    const document = input.members.find((member) => member.path === "SKILL.md")
    if (document === undefined)
      return yield* Effect.fail(
        new Error("The skill directory needs a SKILL.md file."),
      )
    const text = yield* Effect.try({
      try: () =>
        new TextDecoder("utf-8", { fatal: true }).decode(document.bytes),
      catch: () => new Error("SKILL.md must be UTF-8 text."),
    })
    const frontmatter = yield* parseDeclarativeSkillFrontmatter(text)
    const preparedSkill = yield* prepareSkillEntry({
      skillId: input.name,
      owner: input.owner,
      bundle: input.bundle,
      displayName: frontmatter.name,
      description: frontmatter.description,
      members: input.members,
    })
    yield* Effect.forEach(
      input.members,
      (member) =>
        putSkillObjectBytes(member).pipe(
          Effect.flatMap((stored) =>
            stored.contentAddress ===
            preparedSkill.package.members.find(
              (file) => file.path === member.path,
            )?.contentAddress
              ? Effect.void
              : Effect.fail(
                  new Error(
                    `Skill file ${member.path} failed its content check.`,
                  ),
                ),
          ),
        ),
      { concurrency: 8, discard: true },
    )
    return preparedSkill
  })
}
