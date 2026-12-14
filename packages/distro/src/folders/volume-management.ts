import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import type { VolumeCatalog, VolumeInput } from "@outer/gate/contracts/volume"
import { Effect } from "effect"
import { changeVolumeMetadata } from "#outer/folders/volume-metadata"
import {
  volumeLocations,
  volumeManagementSnapshot,
  inaccessible,
  invalid,
  mismatch,
  staleVolume,
  waitForVolume,
} from "#outer/folders/volume-storage"
import {
  checkPendingOutputs,
  volumeMoveLead,
} from "#outer/folders/volume-switch"

export const describeVolume = (
  catalog: VolumeCatalog,
  here: string,
  catalogVersion: string,
) => ({
  protocol: catalog.protocol,
  family: catalog.family,
  resource: catalog.resource,
  writer: catalog.writer,
  here,
  registrationSource: catalog.registrationSource,
  generation: catalog.generation,
  catalogVersion,
  displayName: catalog.displayName,
  locations: volumeLocations(catalog).map((item) => item.computerId),
  moves: catalog.moves,
})

type MetadataChange = Extract<VolumeInput, { action: "rename" | "revoke" }>

function observedChange(
  catalog: VolumeCatalog,
  here: string,
  catalogVersion: string,
  body: MetadataChange,
) {
  const last = catalog.management
  if (
    !last ||
    last.operationId !== body.operationId ||
    last.action !== body.action ||
    last.expectedVersion !== body.expectedVersion ||
    catalog.generation !== body.generation
  )
    return undefined
  if (body.action === "revoke")
    return {
      kind: "revoked" as const,
      operationId: body.operationId,
      generation: catalog.generation,
      catalogVersion,
    }
  return catalog.displayName === body.displayName
    ? describeVolume(catalog, here, catalogVersion)
    : undefined
}

export function reconcileVolumeChange(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  destination: string,
  body: MetadataChange,
) {
  return Effect.gen(function* () {
    const { catalog, version, here } = yield* volumeManagementSnapshot(
      actor,
      folderId,
      "currentIfConnected",
    )
    if (!catalog || !version || catalog.writer !== destination)
      return waitForVolume
    return observedChange(catalog, here, version, body) ?? waitForVolume
  })
}

export function manageVolume(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  body: MetadataChange,
  recheck: Effect.Effect<void, SpaceResourceFailure>,
) {
  return Effect.gen(function* () {
    yield* recheck
    const { catalog, here, version, save } = yield* volumeManagementSnapshot(
      actor,
      folderId,
      "currentIfConnected",
    )
    if (!catalog || !version) return yield* Effect.fail(inaccessible)
    const { action, operationId, expectedVersion, generation } = body
    if (catalog.writer !== here || catalog.generation !== generation)
      return yield* Effect.fail(staleVolume)
    const displayName =
      action === "rename" ? body.displayName : catalog.displayName
    if (action === "rename" && !displayName.trim())
      return yield* Effect.fail(invalid)
    const previous = catalog.management
    if (previous?.operationId === operationId) {
      const matched = observedChange(catalog, here, version, body)
      if (!matched) return yield* Effect.fail(mismatch)
      return matched
    }
    if (previous?.action === "revoke") return yield* Effect.fail(inaccessible)
    if (expectedVersion !== version) return yield* Effect.fail(staleVolume)
    const lead = yield* volumeMoveLead(actor)
    if (action === "revoke") yield* checkPendingOutputs(catalog)
    else if (catalog.moves.some((move) => move.state === "switching"))
      return yield* Effect.fail(staleVolume)
    const next = changeVolumeMetadata(
      catalog,
      { action, operationId, expectedVersion },
      displayName,
    )
    yield* recheck
    if ((yield* volumeMoveLead(actor)) !== lead)
      return yield* Effect.fail(waitForVolume)
    const result = observedChange(next, here, yield* save(next), body)
    if (!result) return yield* Effect.fail(mismatch)
    return result
  })
}
