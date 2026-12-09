import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { Effect, Schema } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { spaceRulesFailure } from "#outer/spaces/space-rules-read"

export function reconcileSpaceFolders(input: {
  readonly owner: OwnerPrincipalRef
  readonly spaceId: string
  readonly before: SpaceRules | null
  readonly rules: SpaceRules
}) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
      input.spaceId,
    )
    const next = input.rules.folders ?? []
    const retained = new Set(next.map((folder) => folder.folderId))
    for (const { folderId, skills } of next) {
      if (
        skills !== undefined &&
        (yield* repository.get(input.owner, folderId)).family !==
          "materializable_file_tree"
      )
        return yield* spaceRulesFailure(
          "rules_invalid",
          "Only file-tree Folders can serve skill packages.",
        )
      yield* repository.attach(input.owner, { folderId, spaceId })
    }
    for (const { folderId } of input.before?.folders ?? [])
      if (!retained.has(folderId))
        yield* repository.detach(input.owner, { folderId, spaceId })
    return yield* Effect.void
  })
}
