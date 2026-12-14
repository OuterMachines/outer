import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { StagedFolderFile } from "@outer/gate/contracts/space-resources"
import type { VolumeCatalog, VolumeInput } from "@outer/gate/contracts/volume"
import { requireWriter } from "@outermachines/volume"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Equal, Option } from "effect"
import { LeadMembers } from "#outer/lead/lead-members"
import { outerTaskJobFolderCommits as commits } from "#outer/folders/copy-on-edit/schema"
import {
  fileFailure,
  fileReview,
  sameFileValue,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"
import { stageWrites, storeStage } from "#outer/folders/job-folder-ledger"
import { volumeIndex } from "#outer/folders/volume-index"
import {
  volumeAdmission,
  volumeSnapshot,
  staleVolume,
  waitForVolume,
  mismatch,
} from "#outer/folders/volume-storage"

export function acceptCustody(
  output: CustodyOutput,
  source: StagedFolderFile,
  here: string,
) {
  const { folder, actor, commitId } = output
  const accept = Effect.gen(function* () {
    if (output.mode === "volume") {
      const { catalog } = yield* volumeSnapshot(actor, folder.id)
      if (!catalog || !sameFileValue(catalog.resource, folder))
        return yield* Effect.fail(staleVolume)
      yield* requireWriter(catalog, here, catalog.generation).pipe(
        Effect.mapError(() => staleVolume),
      )
      const files = yield* volumeIndex(actor, catalog)
      if ((yield* files.lookup(commitId)) || (yield* files.removal(commitId)))
        return yield* Effect.fail(fileReview())
    }
    yield* output.authorize("stage")
    yield* output.assertLocal
    return yield* storeStage(output, "custodian", source, here)
  }).pipe(Effect.mapError(fileFailure))
  return output.mode === "volume"
    ? volumeAdmission.withPermit(folder.id, accept)
    : accept
}

export const pendingCustody = (folderId: string) =>
  and(
    eq(commits.side, "custodian"),
    eq(commits.folderId, folderId),
    inArray(commits.state, ["accepted", "conflict"]),
  )

export function checkVolumeId(folderId: string, commitId: string) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({ id: commits.commitId })
      .from(commits)
      .where(and(pendingCustody(folderId), eq(commits.commitId, commitId)))
      .get()
      .pipe(Effect.mapError(() => waitForVolume))
    if (row) return yield* Effect.fail(mismatch)
    return yield* Effect.void
  })
}

export const withVolumeDecision =
  (folderId: string, body: VolumeInput, background: boolean) =>
  <A, E, R>(action: Effect.Effect<A, E, R>) => {
    if (background && body.action === "advance")
      return volumeAdmission.withPermitIfAvailable(folderId, action).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(waitForVolume),
            onSome: Effect.succeed,
          }),
        ),
      )
    if (
      body.action === "advance" ||
      body.action === "move" ||
      body.action === "rename" ||
      body.action === "revoke"
    )
      return volumeAdmission.withPermit(folderId, action)
    if (body.action === "delete" || body.action === "begin")
      return stageWrites.withPermit(
        "custodian:" +
          (body.action === "delete" ? body.operationId : body.commitId),
        action,
      )
    if (body.action === "review" || body.action === "discard")
      return stageWrites.withPermit(
        "custodian:" + body.commitId,
        volumeAdmission.withPermit(folderId, action),
      )
    return action
  }

export function replicaAuthority(
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
  here: string,
  version: string,
) {
  return Effect.gen(function* () {
    const members = yield* LeadMembers
    const member = (computer: string) =>
      members.keyOf({ owner: actor, computer })
    const source = yield* member(catalog.writer)
    const destination = yield* member(here)
    if (Option.isNone(source) || Option.isNone(destination))
      return yield* Effect.fail(staleVolume)
    return Effect.gen(function* () {
      const latest = yield* volumeSnapshot(actor, catalog.resource.id)
      if (
        !latest.catalog ||
        latest.version !== version ||
        latest.here !== here ||
        !Equal.equals(source, yield* member(catalog.writer)) ||
        !Equal.equals(destination, yield* member(here))
      )
        return yield* Effect.fail(staleVolume)
      return yield* Effect.void
    })
  })
}
