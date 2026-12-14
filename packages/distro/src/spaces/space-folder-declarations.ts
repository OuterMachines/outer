import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { Clock, Effect, Schema } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { retractTaskFolderBindings } from "#outer/folders/task-folder-bindings"
import { spaceFolderPolicy } from "#outer/spaces/bound-folders"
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
    const policy = yield* spaceFolderPolicy(input.rules, spaceId)
    const previous = input.before
      ? yield* spaceFolderPolicy(input.before, spaceId)
      : null
    const next = policy.native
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
    const detach = new Set(
      (input.before?.folders ?? []).flatMap(({ folderId }) =>
        retained.has(folderId) ? [] : [folderId],
      ),
    )
    const withdraw = new Set(detach)
    for (const binding of [...(previous?.bindings ?? []), ...policy.bindings]) {
      const { id } = binding.resource
      if (
        binding.mode === "volume" ||
        withdraw.has(id) ||
        previous?.scoped.get(id)?.revision === policy.scoped.get(id)?.revision
      )
        continue
      withdraw.add(id)
      const sharing = yield* repository.sharing(input.owner, id).pipe(
        Effect.catchIf(
          (error) => error.code === "folder_missing",
          () => Effect.succeed(null),
        ),
      )
      if (
        sharing?.attachments.some(
          (attachment) => attachment.spaceId === spaceId,
        )
      )
        detach.add(id)
    }
    if (!withdraw.size) return yield* Effect.void
    const database = yield* SqliteGatewayDatabase
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    for (const folderId of withdraw) {
      yield* retractTaskFolderBindings(database, {
        folderId,
        spaceId,
        status: "revoked",
        includeReleasedRows: true,
        retireEditCopies: true,
        at,
      })
      if (detach.has(folderId))
        yield* repository.detach(input.owner, { folderId, spaceId })
    }
    return yield* Effect.void
  })
}
