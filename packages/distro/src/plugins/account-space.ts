import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  ACCOUNT_SPACE_SLUG,
  decodeSpaceRulesValue,
} from "@outer/gate/contracts/space-rules"
import { Effect } from "effect"
import { createSpace } from "#outer/folders/space-folder"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  installSpaceRules,
  withNewSpaceFolder,
} from "#outer/spaces/services/space-rules-service"

const ACCOUNT_SPACE_NAME = "Account"

export function accountSpaceOf(owner: ContextIdentityRef) {
  return Effect.flatMap(OuterSpacesRepository, (spaces) =>
    spaces.getUserSpace(owner, ACCOUNT_SPACE_SLUG),
  )
}

export function provisionAccountSpace(input: {
  readonly owner: ContextIdentityRef
  readonly personId: string
  readonly spaceId: string
  readonly now: string
}) {
  return Effect.gen(function* () {
    const existing = yield* accountSpaceOf(input.owner)
    if (existing !== null) return existing
    const rules = yield* decodeSpaceRulesValue({ name: ACCOUNT_SPACE_NAME })
    return yield* withNewSpaceFolder(
      {
        actor: input.owner,
        space: { id: input.spaceId, slug: ACCOUNT_SPACE_SLUG },
        rules,
      },
      (made) =>
        Effect.gen(function* () {
          const space = yield* createSpace({
            actor: input.owner,
            space: {
              id: input.spaceId,
              slug: ACCOUNT_SPACE_SLUG,
              displayName: ACCOUNT_SPACE_NAME,
              description:
                "Your account: the plugins that apply to you and your computers.",
              workspaceMode: "shared",
              workingDirectory: null,
              provenance: null,
              createdAt: input.now,
              updatedAt: input.now,
            },
            folder: made.folder,
          })
          yield* installSpaceRules({
            spaceId: space.id,
            personId: input.personId,
            rules,
            staged: made.rules,
          })
          return space
        }),
    )
  })
}
