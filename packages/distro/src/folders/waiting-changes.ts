import {
  decodeSpaceFolderVersion,
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
  type SpaceFolderVersionRef,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type {
  SealedEditCopy,
  TaskLandingNote,
} from "@outer/gate/contracts/task"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { landingsOf } from "#outer/folders/branches/landings"
import { SpaceFolderRepository } from "#outer/folders/repository"

export type WaitingChange = {
  readonly version: SpaceFolderVersion
  readonly copyId: string
  readonly computerId: string
  readonly original?: SpaceFolderVersionRef | undefined
  readonly startedElsewhere?: boolean
  readonly onlyExisting?: boolean
  readonly landedBefore?: {
    readonly version: SpaceFolderVersionRef
    readonly revision: string
  }
  readonly keepsBase?: boolean
}

export type WaitingChanges = {
  readonly taskId: string
  readonly key: string
  readonly versions: ReadonlyArray<WaitingChange>
  readonly merged: boolean
}

type WaitingTask = {
  readonly taskId: string
  readonly settlement?: { readonly lifecycle: string } | null | undefined
  readonly landing?: ReadonlyArray<TaskLandingNote> | undefined
  readonly attempts: ReadonlyArray<{
    readonly settlement?:
      | {
          readonly terminalOutcome?: { readonly kind: string } | null
          readonly copies?: ReadonlyArray<SealedEditCopy> | undefined
        }
      | null
      | undefined
  }>
}

const MERGE_KEY_PREFIX = "merge:"

export function mergeKeyPrefix(taskId: string) {
  return `${MERGE_KEY_PREFIX}${taskId}:`
}

const MergedEvidenceSchema = Schema.Struct({
  merged: Schema.Struct({
    proposal: Schema.Struct({ versionId: Schema.String }),
    copyId: Schema.String,
  }),
})

function completedSettlements(taskId: string, prefix: string) {
  return Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const keys = yield* folders.taskOperationKeys({ taskId, prefix })
    const settlements = yield* Effect.forEach(
      keys.filter((key) => key.status === "completed"),
      (key) => folders.getSettlementByIdempotency(taskId, key.idempotencyKey),
    )
    return settlements.flatMap((settlement) =>
      settlement === null ? [] : [settlement],
    )
  })
}

function mergedEvidence(taskId: string) {
  return completedSettlements(taskId, mergeKeyPrefix(taskId)).pipe(
    Effect.map((settlements) =>
      settlements.flatMap((settlement) =>
        settlement.items.flatMap((item) =>
          Option.toArray(
            Schema.decodeUnknownOption(MergedEvidenceSchema)(
              item.changeSet.providerEvidence,
            ),
          ),
        ),
      ),
    ),
  )
}

function mergedVersionIds(taskId: string) {
  return mergedEvidence(taskId).pipe(
    Effect.map(
      (evidence) =>
        new Set(evidence.map((merged) => merged.merged.proposal.versionId)),
    ),
  )
}

function latestSealedCopies(task: WaitingTask) {
  const latest = task.attempts
    .toReversed()
    .find(
      (attempt) => attempt.settlement?.terminalOutcome?.kind === "succeeded",
    )
  return (latest?.settlement?.copies ?? []).filter(
    (copy) => copy.sealedVersionId !== null,
  )
}

const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)
const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)

function landedWhereStarted(taskId: string) {
  return landingsOf(taskId).pipe(
    Effect.map((landings) =>
      landings.flatMap((landing) =>
        landing.whereStarted ? [landing.versionId] : [],
      ),
    ),
  )
}

function discardedFolderIds(task: WaitingTask) {
  return new Set(
    (task.landing ?? []).flatMap((note) =>
      note.kind === "restricted_edit_discarded" ? [note.folderId] : [],
    ),
  )
}

function sealedChanges(
  task: WaitingTask,
  landed: ReadonlyArray<SealedEditCopy> | undefined,
) {
  return Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const live =
      landed === undefined
        ? (yield* liveCopiesOf(task.taskId)).filter(
            (copy) => copy.scope === "task",
          )
        : []
    const held = live.filter((copy) => copy.sealedVersionId !== null)
    const merged = new Set([
      ...(yield* mergedVersionIds(task.taskId)),
      ...(yield* landedWhereStarted(task.taskId)),
    ])
    const discarded = discardedFolderIds(task)
    const copies: ReadonlyArray<SealedEditCopy> =
      landed !== undefined
        ? landed.filter((copy) => copy.sealedVersionId !== null)
        : held.length > 0
          ? held.map((copy) => ({
              copyId: copy.copyId,
              folderId: copy.folderId,
              computerId: copy.computerId,
              baseVersionId: copy.base.version.versionId,
              sealedVersionId: copy.sealedVersionId,
            }))
          : latestSealedCopies(task).filter(
              (copy) =>
                !live.some((here) => here.copyId === copy.copyId) &&
                (merged.has(String(copy.sealedVersionId)) ||
                  !discarded.has(copy.folderId)),
            )
    if (copies.length === 0)
      return merged.size === 0
        ? Option.none<WaitingChanges>()
        : Option.some<WaitingChanges>({
            taskId: task.taskId,
            key: `sealed:${[...merged].toSorted().join(",")}`,
            versions: [],
            merged: true,
          })
    const unmerged = copies.filter(
      (copy) => !merged.has(String(copy.sealedVersionId)),
    )
    const versions = yield* Effect.forEach(unmerged, (copy) =>
      Effect.all([
        decodeVersionId(copy.sealedVersionId),
        decodeFolderId(copy.folderId).pipe(
          Effect.flatMap(folders.ownerForFolder),
        ),
      ]).pipe(
        Effect.flatMap(([versionId, actor]) =>
          folders.getVersion(actor, versionId),
        ),
        Effect.map(
          (version): WaitingChange => ({
            version: decodeSpaceFolderVersion({
              ...version,
              state: "available",
            }),
            copyId: copy.copyId,
            computerId: copy.computerId,
          }),
        ),
      ),
    )
    return Option.some<WaitingChanges>({
      taskId: task.taskId,
      key: `sealed:${copies
        .map((copy) => copy.sealedVersionId)
        .toSorted((left, right) =>
          compareCanonicalText(String(left), String(right)),
        )
        .join(",")}`,
      versions,
      merged: unmerged.length === 0,
    })
  })
}

export function waitingChanges(
  task: WaitingTask,
  landed?: ReadonlyArray<SealedEditCopy>,
) {
  return Effect.gen(function* () {
    if (task.settlement?.lifecycle === "terminal")
      return Option.none<WaitingChanges>()
    const sealed = yield* sealedChanges(task, landed)
    return Option.isSome(sealed) && !sealed.value.merged
      ? sealed
      : Option.none<WaitingChanges>()
  })
}
