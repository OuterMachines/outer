import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import { Cause, Effect } from "effect"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"

export const forgetDetachedFolderPrewarm = (input: {
  readonly actor: OwnerPrincipalRef
  readonly spaceId: string
  readonly folderId: SpaceFolderId
}) => {
  const actor = input.actor
  if (actor.kind !== "context_identity") return Effect.void
  return SpaceRulesService.use((rules) =>
    rules.applyMutations({
      personId: actor.contextIdentityId,
      spaceId: input.spaceId,
      mutations: {
        mutations: [
          {
            type: "folders.prewarm.set",
            folderId: input.folderId,
            prewarm: null,
          },
        ],
      },
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A detached Folder's prewarm setting could not be removed from its Space's rules, so it stays there until the Folder is attached again or the setting is changed.",
            {
              code: "folder_prewarm_detach_kept",
              spaceId: input.spaceId,
              folderId: input.folderId,
              cause,
            },
          ),
    ),
    Effect.asVoid,
  )
}
