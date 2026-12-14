import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import {
  BoundFoldersSchema,
  type BoundFolder,
} from "@outer/gate/contracts/space-resources"
import { SpaceFolderMentionHandleSchema } from "@outer/gate/contracts/space-folders"
import { Effect, Schema } from "effect"
import { spaceRulesFailure } from "#outer/spaces/space-rules-read"

const decode = Schema.decodeUnknownEffect(BoundFoldersSchema, {
  onExcessProperty: "error",
})

export function spaceFolderPolicy(file: SpaceRules, spaceId: string) {
  return Effect.gen(function* () {
    const bindings =
      "resourceBindings" in file
        ? yield* decode(file.resourceBindings).pipe(
            Effect.mapError(() =>
              spaceRulesFailure(
                "rules_invalid",
                "Update Outer to read these Folder bindings.",
              ),
            ),
          )
        : []
    if (bindings.some((binding) => binding.spaceId !== spaceId))
      return yield* Effect.fail(
        spaceRulesFailure(
          "rules_invalid",
          "A Folder binding must belong to this Space.",
        ),
      )
    const scoped = new Map<string, BoundFolder>(
      bindings.map((binding) => [binding.resource.id, binding]),
    )
    const aliases = new Set(bindings.map((binding) => binding.alias))
    const native = (file.folders ?? []).filter(
      ({ folderId }) => !scoped.has(folderId),
    )
    return { bindings, scoped, aliases, native }
  })
}

export type SpaceFolderPolicy = Effect.Success<
  ReturnType<typeof spaceFolderPolicy>
>

export function boundFolders(file: SpaceRules, spaceId: string) {
  return spaceFolderPolicy(file, spaceId).pipe(
    Effect.map(({ bindings }) => bindings),
  )
}

export function reviewedFolderRules(
  file: SpaceRules,
  bindings: readonly BoundFolder[],
  previous: readonly BoundFolder[],
) {
  const managed = new Set(
    [...previous, ...bindings].map((binding) => binding.resource.id),
  )
  const { folders, ...other } = file
  const native = folders?.filter(({ folderId }) => !managed.has(folderId))
  return {
    ...other,
    ...(native?.length || folders?.length === 0 ? { folders: native } : {}),
    resourceBindings: bindings,
  }
}

export function availableFolderHandle(
  base: string,
  taken: ReadonlySet<string>,
) {
  let name = base
  for (let suffix = 2; taken.has(name); suffix++) {
    const tail = "-" + suffix
    name = base.slice(0, 64 - tail.length) + tail
  }
  return Schema.decodeUnknownSync(SpaceFolderMentionHandleSchema)(name)
}

export function nativeFolderHandles(
  policy: SpaceFolderPolicy,
  registrations: ReadonlyArray<{
    readonly folderId: string | null
    readonly handle: string | null
  }>,
) {
  const taken = new Set(policy.aliases)
  for (const { handle } of registrations) if (handle) taken.add(handle)
  const names = new Map<
    string,
    {
      readonly original: string
      readonly local: typeof SpaceFolderMentionHandleSchema.Type
    }
  >()
  for (const { folderId, handle } of registrations) {
    if (!folderId || !handle || policy.scoped.has(folderId)) continue
    const local = policy.aliases.has(handle)
      ? availableFolderHandle(handle, taken)
      : Schema.decodeUnknownSync(SpaceFolderMentionHandleSchema)(handle)
    names.set(folderId, { original: handle, local })
    taken.add(local)
  }
  return { names, taken }
}
