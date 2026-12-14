import {
  changeWriter,
  confirmedMove,
  fenceReplica,
} from "@outermachines/volume"
import { asVolumeFailure } from "#outer/folders/volume-errors"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  StagedFolderFileSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import type {
  VolumeProviderRequest,
  VolumeProviderReply,
  VolumeCatalog,
} from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, gt } from "drizzle-orm"
import { pendingCustody } from "#outer/folders/volume-custody"
import { Effect, Option, Schema } from "effect"
import { outerTaskJobFolderCommits as commits } from "#outer/folders/copy-on-edit/schema"
import {
  volumeAdmission,
  volumeSnapshot,
  staleVolume,
  waitForVolume,
  inaccessible,
} from "#outer/folders/volume-storage"
import { admitVolumeMove } from "#outer/folders/volume-admission"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"

export function volumeMoveLead(actor: ContextIdentityRef) {
  return Effect.gen(function* () {
    const view = yield* (yield* LeadConnections).view(actor)
    if (
      (view.state !== "leading" && view.state !== "following") ||
      !view.caughtUp ||
      !view.lead ||
      view.provisionalUntil !== undefined
    )
      return yield* Effect.fail(waitForVolume)
    return view.lead
  })
}

const unsettled: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "conflict",
  next: "reconcile",
  message:
    "Settle pending uploads and job outputs on the current host before moving or revoking this Volume.",
}

export function checkPendingOutputs(catalog: VolumeCatalog) {
  return Effect.gen(function* () {
    if (
      catalog.index?.pending ||
      catalog.entries.some(
        (entry) => entry.status !== "published" && entry.status !== "canceled",
      )
    )
      return yield* Effect.fail(unsettled)
    return yield* checkPendingCustody(catalog)
  })
}

export function checkPendingCustody(catalog: VolumeCatalog) {
  return Effect.gen(function* () {
    const db = (yield* SqliteGatewayDatabase).db
    const decode = Schema.decodeUnknownEffect(
      Schema.fromJsonString(StagedFolderFileSchema),
      { onExcessProperty: "error" },
    )
    const pending = pendingCustody(catalog.resource.id)
    let after: string | undefined
    for (;;) {
      const rows = yield* db
        .select({ commitId: commits.commitId, source: commits.sourceJson })
        .from(commits)
        .where(
          after === undefined
            ? pending
            : and(pending, gt(commits.commitId, after)),
        )
        .orderBy(commits.commitId)
        .limit(32)
        .all()
        .pipe(Effect.mapError(() => waitForVolume))
      for (const row of rows) {
        const source = yield* decode(row.source).pipe(
          Effect.mapError(() => waitForVolume),
        )
        if (
          canonicalJson(source.target.folder) ===
          canonicalJson(catalog.resource)
        )
          return yield* Effect.fail(unsettled)
        after = row.commitId
      }
      if (rows.length < 32) break
    }
    return yield* Effect.void
  })
}

export function prepareVolumeSwitch(
  actor: ContextIdentityRef,
  peer: string,
  call: Extract<VolumeProviderRequest, { kind: "switch" }>,
) {
  const { folderId, generation, operationId } = call
  return volumeAdmission
    .withPermit(
      folderId,
      Effect.gen(function* () {
        const { catalog, version, here, save } = yield* volumeSnapshot(
          actor,
          folderId,
        )
        const move = catalog?.moves.find((m) => m.operationId === operationId)
        if (
          !catalog ||
          !version ||
          !move ||
          move.generation !== generation ||
          catalog.generation !== generation ||
          catalog.writer !== here ||
          move.source !== here ||
          move.destination !== peer ||
          (move.state !== "ready" && move.state !== "switching")
        )
          return yield* Effect.fail(staleVolume)
        yield* checkPendingOutputs(catalog)
        if (
          Option.isNone(
            yield* (yield* LeadMembers).keyOf({ owner: actor, computer: peer }),
          )
        )
          return yield* Effect.fail(inaccessible)
        yield* volumeMoveLead(actor)
        if (move.state === "ready") yield* admitVolumeMove
        const moves = yield* fenceReplica(
          catalog,
          operationId,
          here,
          peer,
          catalog.index?.pending ?? 0,
        ).pipe(Effect.mapError(asVolumeFailure))
        const authorityVersion = moves
          ? yield* save({ ...catalog, moves })
          : version
        return {
          kind: "switching",
          generation,
          operationId,
          authorityVersion,
        } satisfies VolumeProviderReply
      }),
    )
    .pipe(
      Effect.mapError((error) =>
        error._tag === "SpaceResourceFailure" ? error : waitForVolume,
      ),
    )
}

export function confirmVolumeSwitch(
  actor: ContextIdentityRef,
  checked: VolumeCatalog,
  move: VolumeCatalog["moves"][number],
  authorityVersion: string | undefined,
  lead: string,
) {
  return Effect.gen(function* () {
    const { catalog, version, here, save } = yield* volumeSnapshot(
      actor,
      checked.resource.id,
    )
    if (!catalog) return yield* Effect.fail(waitForVolume)
    if (
      here !== move.destination ||
      checked.writer !== move.source ||
      checked.generation !== move.generation
    )
      return yield* Effect.fail(staleVolume)
    if (
      Option.isNone(
        yield* (yield* LeadMembers).keyOf({
          owner: actor,
          computer: move.source,
        }),
      )
    )
      return yield* Effect.fail(inaccessible)
    if ((yield* volumeMoveLead(actor)) !== lead)
      return yield* Effect.fail(waitForVolume)
    const previous = confirmedMove(catalog, move)
    if (previous) return previous
    if (!authorityVersion) return yield* Effect.fail(staleVolume)
    if (version !== authorityVersion) return yield* Effect.fail(waitForVolume)
    const expected = {
      ...checked,
      moves: checked.moves.map((m) =>
        m === move ? { ...m, state: "switching" } : m,
      ),
    }
    if (canonicalJson(expected) !== canonicalJson(catalog))
      return yield* Effect.fail(staleVolume)
    const {
      writer,
      generation,
      moves,
      move: confirmed,
    } = yield* changeWriter(catalog, move.operationId, here, "confirmed").pipe(
      Effect.mapError(asVolumeFailure),
    )
    yield* save({ ...catalog, writer, generation, moves })
    return confirmed
  })
}
