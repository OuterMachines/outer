import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { LibraryFolderRef } from "@outer/gate/contracts/space-resources"
import { VOLUME_PROVIDER } from "@outer/gate/contracts/volume"
import { Effect } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { volumeSnapshot } from "#outer/folders/volume-storage"
import { LeadClients } from "#outer/lead/lead-client"
import {
  hiddenResource,
  resourceFailure,
} from "#outer/spaces/resource-authority"

export function jobFolderCustodian(
  actor: ContextIdentityRef,
  folder: LibraryFolderRef,
) {
  return Effect.gen(function* () {
    if (!ownerPrincipalRefsEqual(actor, folder.owner))
      return yield* Effect.fail(hiddenResource())
    const inaccessible = () =>
      resourceFailure(
        "unavailable",
        "The current Folder custodian cannot be reached.",
      )
    if (folder.providerId === VOLUME_PROVIDER) {
      const { catalog } = yield* volumeSnapshot(actor, folder.id).pipe(
        Effect.mapError(inaccessible),
      )
      if (!catalog) return yield* Effect.fail(hiddenResource())
      return catalog.writer
    }
    const repository = yield* SpaceFolderRepository
    const current = yield* repository
      .get(actor, folder.id)
      .pipe(Effect.mapError(hiddenResource))
    if (
      current.kindId !== folder.providerId ||
      current.status !== "active" ||
      current.role !== null ||
      current.family !== "materializable_file_tree"
    )
      return yield* Effect.fail(hiddenResource())
    yield* repository
      .assertNotRestricted(actor, folder.id)
      .pipe(Effect.mapError(hiddenResource))
    if (current.authority?.kind === "remote")
      return yield* Effect.fail(
        resourceFailure(
          "unsupported",
          "This provider cannot accept private job outputs.",
        ),
      )
    if (current.authority?.kind === "computer")
      return current.authority.computerId
    const lead = yield* (yield* LeadClients).of(actor).lead
    if (!lead) return yield* Effect.fail(inaccessible())
    return lead
  })
}
