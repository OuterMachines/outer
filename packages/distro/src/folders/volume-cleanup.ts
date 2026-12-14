import type { VolumeCatalog } from "@outer/gate/contracts/volume"
import { Effect, FileSystem, Option, Path } from "effect"
import type { VolumeHeadHint } from "#outer/folders/volume-heads"
import {
  volumeAdmission,
  volumeManagementSnapshot,
  volumeStoreRoot,
  inaccessible,
} from "#outer/folders/volume-storage"
import {
  checkPendingCustody,
  volumeMoveLead,
} from "#outer/folders/volume-switch"
import { LeadMembers } from "#outer/lead/lead-members"

function holdsVolume(catalog: VolumeCatalog, here: string) {
  if (catalog.management?.action === "revoke") return false
  return (
    catalog.writer === here ||
    catalog.moves.some(
      (move) =>
        move.generation === catalog.generation &&
        move.source === catalog.writer &&
        move.destination === here &&
        move.state !== "confirmed" &&
        move.state !== "canceled",
    )
  )
}

function reclaimVolume({ actor, catalog, here, version }: VolumeHeadHint) {
  const folderId = catalog.resource.id
  return volumeAdmission.withPermitIfAvailable(
    folderId,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* volumeStoreRoot(actor, folderId)
      const released = path.join(
        path.dirname(root),
        "released-" + path.basename(root),
      )
      const present = (directory: string) =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(directory))) return false
          if (
            (yield* fs.realPath(directory)) !== path.resolve(directory) ||
            (yield* fs.stat(directory)).type !== "Directory"
          )
            return yield* Effect.fail(inaccessible)
          return true
        })
      if (yield* present(released))
        yield* fs.remove(released, { recursive: true })
      if (holdsVolume(catalog, here) || !(yield* present(root))) return
      const lead = yield* volumeMoveLead(actor)
      const member = yield* (yield* LeadMembers).keyOf({
        owner: actor,
        computer: here,
      })
      if (Option.isNone(member)) return
      yield* checkPendingCustody(catalog)
      const current = yield* volumeManagementSnapshot(
        actor,
        folderId,
        "currentIfConnected",
      )
      if (
        !current.catalog ||
        current.here !== here ||
        current.version !== version ||
        holdsVolume(current.catalog, here) ||
        (yield* volumeMoveLead(actor)) !== lead
      )
        return
      yield* fs.rename(root, released)
      if (yield* present(released))
        yield* fs.remove(released, { recursive: true })
    }),
  )
}

export function reconcileVolumeCleanup(page: readonly VolumeHeadHint[]) {
  return Effect.forEach(
    page,
    (hint) =>
      reclaimVolume(hint).pipe(
        Effect.catch(() =>
          Effect.logDebug("Volume storage reclamation deferred."),
        ),
      ),
    { discard: true },
  )
}
