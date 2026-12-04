import { folderComputerOf } from "#outer/folders/folder-computer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { decodeJournalEntryHeader } from "#outer/journal/entry"
import {
  folderEntryVersion,
  folderLineageSubject,
} from "#outer/folders/folder-entry"
import {
  decodePreparedFolderSettlement,
  decodeFolderCommitOperation,
  decodeFolderCommitOperationItem,
  decodeSpaceFolderReceipt,
  decodeSpaceFolderVersion,
  FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION,
  FOLDER_WORKSPACE_SCHEMA_VERSION,
  folderMergePreviewHistory,
  SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
  SpaceFolderError,
  SpaceFolderIdSchema,
  SpaceFolderReceiptIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolderId,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import type { SealedEditCopy, TaskView } from "@outer/gate/contracts/task"
import { FOLDER_RESOLUTIONS_MAX } from "@outer/gate/contracts/task-tools"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Result,
  Schedule,
  Schema,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import {
  copiesNamed,
  markCopiesMerged,
} from "#outer/folders/copy-on-edit/copies"
import {
  FolderMergeAuthority,
  ForwardedFolderMerge,
} from "#outer/folders/folder-merge-authority"
import {
  type FolderMergeDecide,
  FolderMergeForward,
  offerFolderMergeDecider,
} from "#outer/folders/folder-merge-forward"
import { pullSpacesFirst } from "#outer/fleet/fleet-changes"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { diskIsFull } from "#outer/database/disk-full"
import { CarriedFolderEntry } from "#outer/folders/folder-content-sources"
import { folderEntryForVersion } from "#outer/fleet/folder-content-replication"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
  pairedComputerWait,
} from "#outer/computers/pairing-repository"
import type { FolderMergeResult } from "@outer/gate/contracts/journal-command-kinds"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { announceRefusedFolderMerge } from "#outer/folders/folder-merge-refusals"
import {
  type RecoverableFolderSettlement,
  SpaceFolderRepository,
} from "#outer/folders/repository"
import {
  dropHeadPublish,
  holdHeadPublish,
  whileHeadsFinalize,
} from "#outer/folders/folder-head-changes"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { FolderCommits } from "#outer/commits/folder-commits"
import {
  type CommittedChange,
  committedChanges,
  requireCommitsSaid,
} from "#outer/folders/merge-commits"
import {
  CHANGES_PENDING,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import {
  mergeKeyPrefix,
  type WaitingChange,
  type WaitingChanges,
  waitingChanges,
} from "#outer/folders/waiting-changes"
import { makeBranchLanding } from "#outer/folders/branches/landing"
import {
  onlyExistingAsked,
  ontoKnown,
  withArrived,
  withExisting,
  withoutExisting,
  withoutLine,
} from "#outer/folders/branches/merge-options"
import {
  KeptMerges,
  WaitsForOwnerFolder,
} from "#outer/folders/waits-for-owner-folder"
import { TaskBranches } from "#outer/folders/branches/task-branches"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  boundedNote,
  type FolderMergeConflict,
  type FolderMergeOnto,
  type FolderMergeOutcome,
  FolderMergeRefused,
  type FolderMergeRequest,
  type FolderMergeUnlanded,
} from "#outer/folders/folder-merge-types"
import * as Crypto from "@outer/utils/crypto"
import type { OwnerFolderSync } from "#outer/folders/owner-folder"

const OWNER_FOLDER_READ_RETRY = Schedule.spaced("500 millis")
const OWNER_FOLDER_READ_RETRIES = 4

type CapturedBeforeMerge =
  | {
      readonly change: CommittedChange
      readonly outcome: OwnerFolderSync
    }
  | {
      readonly change: CommittedChange
      readonly outcome: "unread"
      readonly reason: string
    }

type KeptChanges = {
  readonly computer: string | null
  readonly headElsewhere: boolean
  readonly changes: ReadonlyArray<CommittedChange>
}

type SettledKeptMerge = {
  readonly changes: ReadonlyArray<WaitingChange>
  readonly merged: Result.Result<FolderMergeOutcome, FolderMergeRefused>
}
const LandedNotesSchema = Schema.Struct({
  line: Schema.optional(Schema.NonEmptyString),
  note: Schema.optional(Schema.NonEmptyString),
  revision: Schema.optional(Schema.NonEmptyString),
})

type LandedNotes = {
  line?: string
  note?: string
  revision?: string
}

function landedLine(version: SpaceFolderVersion) {
  const read = Schema.decodeUnknownOption(LandedNotesSchema)(
    version.ref.providerAttestation.details,
  )
  const landed: LandedNotes = {}
  if (Option.isNone(read)) return landed
  if (read.value.line !== undefined) landed.line = read.value.line
  if (read.value.revision !== undefined) landed.revision = read.value.revision
  if (read.value.note !== undefined) {
    const note = boundedNote(read.value.note)
    if (note.length > 0) landed.note = note
  }
  return landed
}

function withSealedNote(
  attestation: SpaceFolderVersion["ref"]["providerAttestation"],
  proposal: SpaceFolderVersion,
) {
  const read = Schema.decodeUnknownOption(LandedNotesSchema)
  const note = [
    read(proposal.ref.providerAttestation.details),
    read(attestation.details),
  ]
    .flatMap((noted) =>
      Option.isNone(noted) || noted.value.note === undefined
        ? []
        : [noted.value.note],
    )
    .join(" ")
  return note === ""
    ? attestation
    : {
        ...attestation,
        details: { ...attestation.details, note: boundedNote(note) },
      }
}

function uncommittedEditRefusal(
  paths: ReadonlyArray<string>,
  folderPath: string,
) {
  return new FolderMergeRefused({
    code: "uncommitted_edit",
    message: `your person has an edit they have not committed yet to ${paths.join(", ")} in ${folderPath}, ${paths.length === 1 ? "a file your merge changes" : "files your merge changes"}, so nothing was merged and their edit is untouched. Your copy keeps your changes. Merging again waits on your person: once they commit that edit or set it aside, merge again.`,
  })
}

function refused(code: FolderMergeRefused["code"], message: string) {
  return (cause: unknown) =>
    cause instanceof FolderMergeRefused
      ? cause
      : new FolderMergeRefused({ code, message, cause })
}

type FolderMergeApi = {
  readonly holdFolderHead: (
    folderId: SpaceFolderId,
  ) => Effect.Effect<void, FolderMergeRefused>
  readonly waiting: (
    taskId: string,
  ) => Effect.Effect<Option.Option<WaitingChanges>, FolderMergeRefused>
  readonly merge: (
    input: FolderMergeRequest,
  ) => Effect.Effect<FolderMergeOutcome, FolderMergeRefused>
}

export class FolderMerge extends Context.Service<FolderMerge, FolderMergeApi>()(
  "@outer/distro/FolderMerge",
) {}

export const folderMergeLayer = Layer.effect(
  FolderMerge,
  Effect.gen(function* () {
    const folders = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const queries = yield* TaskQueryService
    const commands = yield* TaskCommandService
    const heads = yield* FolderHeadSeat
    const handoff = yield* SeatHandoff
    const forwards = yield* FolderMergeForward
    const pairings = yield* OuterComputerPairingRepository
    const local = yield* LocalComputerIdentity
    const crypto = yield* Crypto.Crypto
    const database = yield* SqliteGatewayDatabase
    const commits = yield* FolderCommits
    const branchLanding = makeBranchLanding({
      branches: yield* TaskBranches,
      folders,
      runtime,
      database,
    })
    const now = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )
    const folderTurns = makeKeyedPermits()
    const oneMergeAtATime =
      (folderIds: ReadonlyArray<string>) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        [...new Set(folderIds)]
          .toSorted()
          .reduceRight(
            (inner, folderId) => folderTurns.withPermit(folderId, inner),
            effect,
          )

    const holdHead = (folderId: SpaceFolderId) =>
      Effect.gen(function* () {
        const seat = yield* folders.folderHeadSeat(folderId)
        yield* heads.take(seat).pipe(
          Effect.catch((cause) =>
            cause.code === "seat_unavailable" ||
            cause.code === "recovery_not_safe"
              ? Effect.gen(function* () {
                  const holder = yield* heads.holder(seat)
                  if (holder === (yield* local.current()).computerId)
                    return `The folder's head is on this computer, which cannot merge into it yet: ${cause.message} The merge runs once it can.`
                  const held = yield* pairedComputerWait(
                    pairings,
                    database,
                    holder,
                  )
                  const asked = yield* handoff
                    .request({
                      family: "folder",
                      objectId: seat.folderId,
                      spaceId: seat.spaceId,
                      ownerPrincipal: seat.ownerPrincipal,
                    })
                    .pipe(Effect.result)
                  if (asked._tag === "Failure")
                    return asked.failure.code === "handoff_refused"
                      ? yield* new FolderMergeRefused({
                          code: "busy",
                          message: asked.failure.message,
                          headStaysOn: holder,
                        })
                      : asked.failure.message
                  if (Option.isNone(asked.success.decided))
                    return held.update !== undefined
                      ? `The folder's head is on ${held.computer}: ${held.update} The merge waits until then.`
                      : `The folder's head is on ${held.computer}, which has not answered this computer's request for it yet; the merge waits until it answers or the head moves to this computer.`
                  return yield* heads.take(seat).pipe(
                    Effect.as(null),
                    Effect.orElseSucceed(
                      () =>
                        `The folder's head was handed to this computer by ${held.computer}; the merge runs as the hand-off arrives.`,
                    ),
                  )
                }).pipe(
                  Effect.flatMap((message) =>
                    message === null
                      ? Effect.void
                      : Effect.fail(
                          new FolderMergeRefused({ code: "busy", message }),
                        ),
                  ),
                )
              : Effect.fail(
                  new FolderMergeRefused({
                    code: "failed",
                    message: cause.message,
                    cause,
                  }),
                ),
          ),
          Effect.provideService(Crypto.Crypto, crypto),
        )
      }).pipe(
        Effect.mapError(
          refused(
            "failed",
            "The folder's head could not be held on this computer.",
          ),
        ),
      )

    const holdFolderHead: FolderMergeApi["holdFolderHead"] = holdHead

    const waitingOf = (
      task: Pick<TaskView, "taskId" | "settlement" | "landing" | "attempts">,
      landed?: ReadonlyArray<SealedEditCopy>,
    ) =>
      waitingChanges(task, landed).pipe(
        Effect.provideService(SpaceFolderRepository, folders),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(
          refused(
            "failed",
            "The Task's changes waiting to merge are unreadable.",
          ),
        ),
        Effect.flatMap((waits) =>
          landed === undefined && task.settlement?.lifecycle !== "terminal"
            ? local.current().pipe(
                Effect.flatMap((here) =>
                  branchLanding.arrivedChanges(task.taskId, here.computerId),
                ),
                Effect.map((arrived) =>
                  withArrived(task.taskId, waits, arrived),
                ),
                Effect.mapError(
                  refused(
                    "failed",
                    "The work that arrived on the Task's branch is unreadable.",
                  ),
                ),
              )
            : Effect.succeed(waits),
        ),
      )

    const waiting: FolderMergeApi["waiting"] = (taskId) =>
      queries.getTask(taskId).pipe(
        Effect.mapError(refused("failed", "The Task is unreadable.")),
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeed(Option.none<WaitingChanges>())
            : waitingOf(found.value),
        ),
      )

    const ownerOf = (taskId: string) =>
      queries.getTaskOwnerBinding(taskId).pipe(
        Effect.mapError(
          refused("failed", "The Task's owner could not be read."),
        ),
        Effect.flatMap((binding) =>
          binding === null
            ? Effect.fail(
                new FolderMergeRefused({
                  code: "not_authorized",
                  message:
                    "The Task's root Task has no owner, so nothing merges for it.",
                }),
              )
            : Effect.succeed(binding.ownerPrincipal),
        ),
      )

    const recordRefusedVersions = (input: {
      readonly taskId: string
      readonly versions: ReadonlyArray<SpaceFolderVersion>
    }) =>
      Effect.gen(function* () {
        const recordedAt = yield* now
        yield* commands.recordLandingNotes({
          taskId: input.taskId,
          notes: input.versions.map((version) => ({
            kind: "kept_unmerged" as const,
            folderId: version.ref.folderId,
            versionId: version.ref.versionId,
            recordedAt,
          })),
        })
      })

    const recordLandedLines = (taskId: string, merged: FolderMergeOutcome) =>
      Effect.gen(function* () {
        if (merged.outcome !== "merged") return
        const recordedAt = yield* now
        const notes = merged.versions.flatMap(({ folderId, versionId, line }) =>
          line === undefined
            ? []
            : [
                {
                  kind: "landed_on" as const,
                  folderId,
                  versionId,
                  line,
                  recordedAt,
                },
              ],
        )
        if (notes.length > 0)
          yield* commands.recordLandingNotes({ taskId, notes })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("A merge's landing note was not recorded", {
            taskId,
            message: cause.message,
          }),
        ),
      )

    const discardOpenMerges = (actor: OwnerPrincipalRef, taskId: string) =>
      Effect.gen(function* () {
        const open = (yield* folders.taskOperationKeys({
          taskId,
          prefix: mergeKeyPrefix(taskId),
        })).filter(
          (key) => key.status === "preparing" || key.status === "prepared",
        )
        yield* Effect.forEach(
          open,
          (key) =>
            runtime.discardMerge(actor, taskId, key.idempotencyKey).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("A stale merge preparation stays behind", {
                  taskId,
                  idempotencyKey: key.idempotencyKey,
                  message: cause.message,
                }),
              ),
            ),
          { discard: true },
        )
      })

    const publishOwnerFolders = (folderIds: ReadonlyArray<string>) =>
      Effect.forEach(folderIds, (folderId) =>
        runtime.publishOwnerFolder(folderId).pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning(
              "Writing the merge into the owner's folder will be retried",
              { folderId, message: cause.message },
            ).pipe(Effect.as(false)),
          ),
        ),
      ).pipe(Effect.map((published) => published.every(Boolean)))

    const clearReleasedFolderWaits = Effect.suspend(() =>
      Effect.forEach(
        runtime.takeReleasedFolderWaits(),
        ({ taskId, reason }) =>
          queries.getTask(taskId).pipe(
            Effect.flatMap((task) =>
              Option.getOrUndefined(task)?.landing?.some(
                (note) =>
                  note.kind === "merge_waiting" && note.reason === reason,
              ) === true
                ? commands.setMergeNote({ taskId, note: null })
                : Effect.void,
            ),
            Effect.catch((cause) =>
              Effect.logWarning(
                "A Task's note that its merge waits on the owner's folder stays",
                { taskId, message: cause.message },
              ),
            ),
          ),
        { discard: true },
      ),
    )

    const waitForOwnerFolder = (taskId: string, waits: WaitsForOwnerFolder) =>
      Effect.gen(function* () {
        if (waits.question === null)
          yield* announceRefusedFolderMerge(database, { taskId })
        else {
          yield* commands.addDependencies({
            taskId,
            dependsOn: [{ taskId: waits.question }],
            reason: `Its changes go into ${waits.folder}, which takes no merges until its person answers Task ${waits.question}.`,
          })
          const asked = yield* queries.getTask(waits.question)
          if (
            Option.isNone(asked) ||
            asked.value.settlement?.lifecycle === "terminal"
          )
            yield* announceRefusedFolderMerge(database, { taskId })
        }
        return yield* new FolderMergeRefused({
          code: "unpinned",
          message:
            waits.question === null
              ? `${waits.folder} takes no merges until its pinned branch or working copy is back; this Task's changes wait.`
              : `${waits.folder} takes no merges until its person answers Task ${waits.question}; this Task's changes wait on it.`,
        })
      }).pipe(
        Effect.mapError(
          refused(
            "failed",
            "The Task could not wait on its owner's folder's question.",
          ),
        ),
      )

    const asRefused = (cause: unknown) =>
      cause instanceof FolderMergeRefused
        ? cause
        : cause instanceof SpaceFolderError &&
            (cause.code === "folder_head_conflict" ||
              cause.code === "folder_writer_unavailable")
          ? new FolderMergeRefused({
              code: "busy",
              message:
                "The folder moved while this merge was prepared; merge again.",
              moved: true,
              cause,
            })
          : cause instanceof SpaceFolderError &&
              cause.code === "provider_unavailable"
            ? new FolderMergeRefused({
                code: "busy",
                message: `The change cannot be read on this computer yet; merge again: ${cause.message}`,
                cause,
              })
            : new FolderMergeRefused({
                code: "failed",
                message:
                  Predicate.hasProperty(cause, "message") &&
                  Predicate.isString(cause.message)
                    ? cause.message
                    : "The merge failed.",
                cause,
              })

    const decide = (decided: {
      readonly taskId: string
      readonly actor: OwnerPrincipalRef
      readonly merging: ReadonlyArray<CommittedChange>
      readonly refusedVersions: ReadonlyArray<SpaceFolderVersion>
      readonly input: FolderMergeRequest
      readonly here: string
    }) =>
      Effect.gen(function* () {
        const { actor, merging, refusedVersions, input, here } = decided
        const task = { taskId: decided.taskId }
        const elsewhere = merging.find((change) => change.computerId !== here)
        if (elsewhere !== undefined)
          return yield* new FolderMergeRefused({
            code: "elsewhere",
            message: `Task ${task.taskId}'s edit copy ${elsewhere.copyId} is on computer ${elsewhere.computerId}, so its changes merge there.`,
          })
        const copyIds = merging.map((change) => change.copyId)
        const heldCopies = yield* copiesNamed(copyIds).pipe(
          Effect.withSpan("folder_merge.read_copies"),
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.mapError(
            refused("failed", "The Task's edit copies are unreadable."),
          ),
        )
        const retiredCopy = heldCopies.find((copy) => copy.retiredAt !== null)
        if (retiredCopy !== undefined)
          return yield* new FolderMergeRefused({
            code: "not_waiting",
            message: `Task ${task.taskId}'s edit copy ${retiredCopy.copyId} was retired, so it merges nothing.`,
          })
        const options =
          input.options === undefined || Object.keys(input.options).length === 0
            ? undefined
            : input.options
        const taskEdits = (change: WaitingChange) =>
          runtime
            .uncommittedEdits({
              before: change.version.parentVersionRef!,
              after: change.version.ref,
            })
            .pipe(Effect.withSpan("folder_merge.task_edits"))
        const [captured, editsAhead] = yield* Effect.all(
          [
            Effect.forEach(merging, (change) =>
              runtime
                .captureBeforeMerge(change.version, input.preview === true)
                .pipe(
                  Effect.retry({
                    schedule: OWNER_FOLDER_READ_RETRY,
                    times:
                      input.preview === true ? 0 : OWNER_FOLDER_READ_RETRIES,
                  }),
                  Effect.map(
                    (outcome): CapturedBeforeMerge => ({ change, outcome }),
                  ),
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "The owner's folder was not read before the merge",
                      {
                        taskId: task.taskId,
                        message: cause.message,
                        preview: input.preview === true,
                      },
                    ).pipe(
                      Effect.as<CapturedBeforeMerge>({
                        change,
                        outcome: "unread",
                        reason: cause.message,
                      }),
                    ),
                  ),
                ),
            ).pipe(Effect.withSpan("folder_merge.capture")),
            input.preview !== true && options === undefined
              ? Effect.forEach(merging, taskEdits).pipe(
                  Effect.exit,
                  Effect.map(Option.some),
                )
              : Effect.succeedNone,
          ],
          { concurrency: 2 },
        )
        const missing = captured.find((entry) => entry.outcome === "missing")
        if (missing !== undefined && input.preview !== true) {
          const folderId = missing.change.version.ref.folderId
          const folder = yield* folders.getTaskRegisteredFolder(
            actor,
            task.taskId,
            folderId,
          )
          const folderPath = yield* runtime.folderOnThisComputer(folderId)
          const computer = yield* local.named().pipe(
            Effect.map((named) => named.name),
            Effect.orElseSucceed(() => "the computer that holds it"),
          )
          return yield* new FolderMergeRefused({
            code: "busy",
            message: `${folder.displayName} is not at ${folderPath ?? "its place"} on ${computer}, as when the drive that holds it is not attached; this Task's changes wait until the folder is back.`,
          })
        }
        const unread = captured.find((entry) => entry.outcome === "unread")
        if (unread !== undefined && input.preview !== true) {
          const folder = yield* folders.getTaskRegisteredFolder(
            actor,
            task.taskId,
            unread.change.version.ref.folderId,
          )
          const computer = yield* local.named().pipe(
            Effect.map((named) => named.name),
            Effect.orElseSucceed(() => "the computer that holds it"),
          )
          return yield* new FolderMergeRefused({
            code: "busy",
            message:
              `${folder.displayName} on ${computer} could not be read just before the merge, so nothing has merged yet; it merges once the folder can be read. ${unread.outcome === "unread" ? unread.reason : ""}`.trimEnd(),
          })
        }
        const onto: Array<FolderMergeOnto> = []
        const toMerge: Array<CommittedChange> = []
        let gone = false
        for (const change of merging) {
          if (options === undefined) {
            toMerge.push(change)
            continue
          }
          const answer = yield* runtime.mergeOnto(actor, {
            taskRef: { kind: "task", taskId: task.taskId },
            original: change.version.parentVersionRef!,
            proposal: change.version.ref,
            ...ontoKnown(change),
            options: withoutExisting(options),
            ...(change.commits === undefined
              ? {}
              : {
                  committer: change.commits.committer,
                  author: change.commits.author,
                }),
            maxPaths: 500,
            occurredAt: yield* now,
          })
          if (answer.outcome === "not_onto") toMerge.push(change)
          else if (answer.outcome === "gone") {
            toMerge.push(change)
            gone = true
          } else if (answer.outcome === "merged")
            onto.push({
              folderId: change.version.ref.folderId,
              folder: answer.folder,
              onto: answer.onto,
              revision: answer.revision,
              paths: answer.paths,
              ...(answer.said === undefined ? {} : { said: answer.said }),
            })
          else if (answer.outcome === "moved")
            return yield* new FolderMergeRefused({
              code: "busy",
              message: answer.message,
              moved: true,
            })
          else
            return yield* new FolderMergeRefused({
              code: answer.outcome === "unsupported" ? "unsupported" : "failed",
              message:
                answer.outcome === "unsupported"
                  ? answer.message
                  : `${answer.message} The clashing files are ${answer.paths.join(", ")}.`,
            })
        }
        const refusedRefs = refusedVersions.map((version) => ({
          folderId: version.ref.folderId,
          versionId: version.ref.versionId,
        }))
        const mergedCopies = heldCopies.filter((copy) =>
          toMerge.some((change) => change.copyId === copy.copyId),
        )
        if (toMerge.length === 0) {
          if (input.preview === true)
            return {
              outcome: "clean",
              changes: [],
            } satisfies FolderMergeOutcome
          yield* recordRefusedVersions({
            taskId: task.taskId,
            versions: refusedVersions,
          })
          return {
            outcome: "merged",
            versions: [],
            refused: refusedRefs,
            onto,
            folderWait: null,
          } satisfies FolderMergeOutcome
        }
        const unpinned = captured.find(
          (entry) =>
            entry.outcome === "unpinned" &&
            toMerge.some(
              (change) =>
                change.version.ref.folderId ===
                entry.change.version.ref.folderId,
            ),
        )
        if (unpinned !== undefined && input.preview !== true) {
          const folder = yield* folders.getTaskRegisteredFolder(
            actor,
            task.taskId,
            unpinned.change.version.ref.folderId,
          )
          return new WaitsForOwnerFolder({
            folder: folder.displayName,
            question: yield* runtime.ownerFolderQuestion(folder),
          })
        }
        if (input.preview !== true) {
          const edits = Option.isSome(editsAhead)
            ? yield* editsAhead.value
            : yield* Effect.forEach(toMerge, taskEdits)
          for (const [index, change] of toMerge.entries()) {
            const touched = edits[index] ?? []
            if (touched.length > 0)
              return yield* uncommittedEditRefusal(
                touched,
                (yield* folders.getTaskRegisteredFolder(
                  actor,
                  task.taskId,
                  change.version.ref.folderId,
                )).displayName,
              )
          }
        }
        yield* discardOpenMerges(actor, task.taskId).pipe(
          Effect.withSpan("folder_merge.discard_open"),
        )
        yield* Effect.forEach(
          toMerge,
          (change) => holdHead(change.version.ref.folderId),
          { discard: true },
        ).pipe(Effect.withSpan("folder_merge.hold_head"))
        const readingOnce = yield* folders.readsOnce
        const currentHeads = yield* Effect.forEach(toMerge, (change) =>
          folders.headTaskRegisteredFolder(
            actor,
            task.taskId,
            change.version.ref.folderId,
          ),
        ).pipe(Effect.withSpan("folder_merge.read_heads"), readingOnce)
        const nonce = yield* crypto.randomUUIDv4
        const digest = yield* sha256Hex([
          canonicalJson({
            domain: "outer.folder-merge.v1",
            taskId: task.taskId,
            versions: toMerge.map((change) => change.version.ref.versionId),
            heads: currentHeads.map((head) => head.ref.versionId),
            nonce,
          }),
        ]).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const idempotencyKey = `${mergeKeyPrefix(task.taskId)}${digest}`
        const at = yield* now
        const operation = yield* folders
          .putCommitOperation(
            decodeFolderCommitOperation({
              schemaVersion: FOLDER_WORKSPACE_SCHEMA_VERSION,
              operationId: `folder_merge:${digest}`,
              taskRef: { kind: "task", taskId: task.taskId },
              headScope: { scope: "canonical" },
              headOutcome: "pending",
              expectedHeads: [],
              preparedVersions: [],
              status: "preparing",
              idempotencyKey,
              createdAt: at,
              updatedAt: at,
            }),
          )
          .pipe(Effect.withSpan("folder_merge.open_operation"))
        const settlementReceiptId = Schema.decodeUnknownSync(
          SpaceFolderReceiptIdSchema,
        )(`receipt:folder-settlement:${operation.operationId}`)
        const resolutions =
          input.resolutions === undefined
            ? undefined
            : input.resolutions.map((resolution) => ({
                path: resolution.path,
                take:
                  resolution.take === "task"
                    ? ("proposal" as const)
                    : ("canonical" as const),
              }))
        const conflicts: Array<FolderMergeConflict> = []
        const changes: Array<
          Extract<
            FolderMergeOutcome,
            { readonly outcome: "clean" }
          >["changes"][number]
        > = []
        for (const [index, change] of toMerge.entries()) {
          const version = change.version
          const head = currentHeads[index]!
          const original = change.original ?? version.parentVersionRef!
          const nextVersionId = Schema.decodeUnknownSync(
            SpaceFolderVersionIdSchema,
          )(`folder_version:merge:${digest}:${version.ref.folderId}`)
          const held = yield* runtime.heldClashes({
            taskId: task.taskId,
            folderId: version.ref.folderId,
            version,
          })
          const settledHere = [
            ...(resolutions ?? []),
            ...(held.onto !== head.ref.versionId ||
            original.versionId === head.ref.versionId
              ? []
              : held.files.flatMap((path) =>
                  resolutions?.some((resolution) => resolution.path === path)
                    ? []
                    : [{ path, take: "proposal" as const }],
                )),
          ].slice(0, FOLDER_RESOLUTIONS_MAX)
          const response = yield* runtime
            .prepareMerge(actor, {
              operationId: operation.operationId,
              taskRef: { kind: "task", taskId: task.taskId },
              original,
              proposal: version.ref,
              canonical: head.ref,
              nextVersionId,
              settlementReceiptId,
              maxPaths: 500,
              maxBytes: 1024 * 1024,
              occurredAt: at,
              ...change.commits,
              resolutions: settledHere.length === 0 ? undefined : settledHere,
              ...(change.startedElsewhere === true
                ? { startedElsewhere: true }
                : {}),
              options: gone ? withoutLine(options) : withoutExisting(options),
            })
            .pipe(Effect.withSpan("folder_merge.prepare"), readingOnce)
          if (response.outcome === "unsupported") {
            yield* runtime.discardMerge(actor, task.taskId, idempotencyKey)
            return yield* new FolderMergeRefused({
              code: "unsupported",
              message: response.message,
            })
          }
          if (response.outcome === "content_conflict") {
            conflicts.push({
              folderId: version.ref.folderId,
              folderVersion: {
                versionId: head.ref.versionId,
                ordinal: head.ref.ordinal,
              },
              paths: response.paths,
            })
            continue
          }
          const prepared = decodeSpaceFolderVersion({
            ...head,
            ref: {
              ...head.ref,
              versionId: nextVersionId,
              ordinal: head.ref.ordinal + 1,
              providerRef: response.version.providerRef,
              providerRefDigest: response.version.providerRefDigest,
              providerAttestation: withSealedNote(
                response.version.attestation,
                version,
              ),
              providerRefFormatVersion:
                response.version.attestation.providerRefFormatVersion,
            },
            state: "prepared",
            parentVersionRef: head.ref,
            producerTaskRef: { kind: "task", taskId: task.taskId },
            settlementReceiptId,
            restoredFromVersionRef: null,
            createdAt: at,
          })
          const folder = yield* folders
            .getTaskRegisteredFolder(actor, task.taskId, version.ref.folderId)
            .pipe(readingOnce)
          const edited =
            input.preview === true ||
            (head.ref.versionId === original.versionId &&
              prepared.ref.providerRefDigest === version.ref.providerRefDigest)
              ? []
              : yield* runtime
                  .uncommittedEdits({ before: head.ref, after: prepared.ref })
                  .pipe(Effect.withSpan("folder_merge.uncommitted_edits"))
          if (edited.length > 0) {
            yield* runtime.discardMerge(actor, task.taskId, idempotencyKey)
            return yield* uncommittedEditRefusal(edited, folder.displayName)
          }
          if (input.preview === true) {
            const read =
              response.changeSet ??
              (yield* runtime.mergedChangeSet(
                folder,
                head.ref,
                prepared.ref,
                change.copyId,
              ))
            changes.push({
              folderId: version.ref.folderId,
              paths: read.changes.map((change) => change.path),
              history:
                read.history === undefined
                  ? undefined
                  : folderMergePreviewHistory(read.history),
              ...(input.diffs === true
                ? {
                    diff: {
                      changes: read.changes,
                      textDiffs: read.textDiffs,
                      truncated: read.truncated,
                    },
                  }
                : {}),
            })
          }
          const providerEvidence = Object.fromEntries([
            [
              "merged",
              {
                original: { versionId: original.versionId },
                proposal: { versionId: version.ref.versionId },
                copyId: change.copyId,
              },
            ],
            ...(resolutions === undefined
              ? []
              : [["resolutions", resolutions]]),
            ...(response.changeSet === null ? [[CHANGES_PENDING, true]] : []),
          ])
          yield* folders
            .stagePreparedSettlementItem(
              actor,
              decodeFolderCommitOperationItem({
                itemId: `folder_commit_item:${operation.operationId}:${version.ref.folderId}`,
                operationId: operation.operationId,
                folderId: version.ref.folderId,
                kindId: folder.kindId,
                expectedHead: head.ref,
                preparedVersion: prepared,
                workspaceId: null,
                preparationId: response.preparationId,
                status: "prepared",
                changeSet: {
                  folderId: version.ref.folderId,
                  previousVersionRef: head.ref,
                  nextVersionRef: prepared.ref,
                  ...(response.changeSet ?? {
                    changes: [],
                    textDiffs: [],
                    truncated: false,
                    fullDiffArtifactId: null,
                  }),
                  reviewRef: response.proposedReviewRef,
                  providerEvidence,
                },
                settlementReceipt: decodeSpaceFolderReceipt({
                  schemaVersion: SPACE_FOLDER_RECEIPT_SCHEMA_VERSION,
                  receiptId: settlementReceiptId,
                  spaceId: folder.spaceId,
                  subject: {
                    kind: "task",
                    taskRef: { kind: "task", taskId: task.taskId },
                  },
                  action: "folder_settled",
                  disposition: "completed",
                  actor,
                  folderId: null,
                  taskRef: { kind: "task", taskId: task.taskId },
                  attemptId: null,
                  credentialBinding: null,
                  details: {
                    schemaVersion: FOLDER_SETTLEMENT_RECEIPT_SCHEMA_VERSION,
                    operationId: operation.operationId,
                    taskRef: { kind: "task", taskId: task.taskId },
                  },
                  occurredAt: at,
                }),
                finalReviewRef: null,
                createdAt: at,
                updatedAt: at,
              }),
            )
            .pipe(Effect.withSpan("folder_merge.stage"))
        }
        if (conflicts.length > 0 || input.preview === true) {
          yield* runtime.discardMerge(actor, task.taskId, idempotencyKey)
          return conflicts.length > 0
            ? ({
                outcome: "conflict",
                conflicts,
              } satisfies FolderMergeOutcome)
            : ({ outcome: "clean", changes } satisfies FolderMergeOutcome)
        }
        if (refusedVersions.length > 0)
          yield* recordRefusedVersions({
            taskId: task.taskId,
            versions: refusedVersions,
          })
        const durable = yield* folders
          .getSettlementByIdempotency(task.taskId, idempotencyKey)
          .pipe(Effect.withSpan("folder_merge.read_settlement"))
        {
          if (durable === null || durable.items.length !== toMerge.length)
            return yield* new FolderMergeRefused({
              code: "failed",
              message: "A partly prepared merge cannot be committed.",
            })
          const expected = canonicalJson(
            durable.items.map((item) => item.preparedVersion.ref),
          )
          const headVersionIds = durable.items.map(
            (item) => item.preparedVersion.ref.versionId,
          )
          const headPublished = yield* holdHeadPublish(database, headVersionIds)
          yield* whileHeadsFinalize(
            database,
            headVersionIds,
            Effect.gen(function* () {
              yield* folders
                .commitPreparedSettlement(
                  actor,
                  decodePreparedFolderSettlement({
                    operation: {
                      ...durable.operation,
                      status: "prepared",
                      expectedHeads: durable.items.map(
                        (item) => item.expectedHead,
                      ),
                      preparedVersions: durable.items.map(
                        (item) => item.preparedVersion,
                      ),
                    },
                    items: durable.items,
                  }),
                )
                .pipe(
                  Effect.provideService(FolderMergeAuthority, {
                    operationId: durable.operation.operationId,
                    inCommit: markCopiesMerged({
                      copyIds: mergedCopies.map((copy) => copy.copyId),
                    }).pipe(
                      Effect.provideService(SqliteGatewayDatabase, database),
                      Effect.mapError(
                        (cause) =>
                          new SpaceFolderError({
                            code: "settlement_commit_failed",
                            message: cause.message,
                            cause,
                          }),
                      ),
                      Effect.flatMap((marked) =>
                        marked.length === mergedCopies.length
                          ? Effect.void
                          : Effect.fail(
                              new SpaceFolderError({
                                code: "folder_authorization_denied",
                                message:
                                  "An edit copy this merge names was retired before the folder's head moved.",
                              }),
                            ),
                      ),
                    ),
                    verify: Effect.gen(function* () {
                      const current = yield* folders.getSettlementByIdempotency(
                        task.taskId,
                        idempotencyKey,
                      )
                      if (
                        current === null ||
                        canonicalJson(
                          current.items.map((item) => item.preparedVersion.ref),
                        ) !== expected
                      )
                        return yield* new SpaceFolderError({
                          code: "folder_authorization_denied",
                          message:
                            "The prepared merge changed before the folder's head moved.",
                        })
                      return yield* Effect.void
                    }),
                  }),
                  Effect.withSpan("folder_merge.commit"),
                  Effect.andThen(
                    publishOwnerFolders(
                      toMerge.map((change) => change.version.ref.folderId),
                    ).pipe(Effect.withSpan("folder_merge.publish")),
                  ),
                  Effect.onExit((exit) =>
                    Exit.isSuccess(exit)
                      ? Deferred.succeed(headPublished, exit.value)
                      : dropHeadPublish(database, headVersionIds).pipe(
                          Effect.andThen(
                            Deferred.succeed(headPublished, false),
                          ),
                        ),
                  ),
                )
              yield* runtime
                .finalizeMerge(task.taskId, idempotencyKey)
                .pipe(Effect.withSpan("folder_merge.finalize"))
            }),
          )
          yield* runtime.baseCopiesOnMerged({
            taskId: task.taskId,
            merged: mergedCopies.flatMap((copy) => {
              const change = toMerge.find(
                (candidate) => candidate.copyId === copy.copyId,
              )
              return change === undefined || change.keepsBase === true
                ? []
                : [{ copyId: copy.copyId, version: change.version.ref }]
            }),
          })
          yield* Effect.forEach(
            toMerge,
            (change) => {
              const item = durable.items.find(
                (candidate) =>
                  candidate.folderId === change.version.ref.folderId,
              )
              return runtime.heldLanded({
                taskId: task.taskId,
                folderId: change.version.ref.folderId,
                version: change.version,
                headVersionId:
                  item?.preparedVersion.ref.versionId ??
                  change.version.ref.versionId,
                exact:
                  item?.expectedHead.versionId ===
                  change.version.parentVersionRef?.versionId,
              })
            },
            { discard: true },
          )
        }
        const folderWait =
          toMerge
            .map((change) =>
              runtime.folderWait(change.version.ref.folderId, task.taskId),
            )
            .find((reason) => reason !== null) ?? null
        if (folderWait !== null)
          yield* commands.setMergeNote({
            taskId: task.taskId,
            note: { kind: "merge_waiting", reason: folderWait, inHead: true },
          })
        return {
          outcome: "merged",
          versions: (durable?.items ?? []).map((item) => {
            const published = runtime.folderPublished(
              item.folderId,
              item.preparedVersion.ref.versionId,
            )
            return {
              folderId: item.folderId,
              versionId: item.preparedVersion.ref.versionId,
              ordinal: item.preparedVersion.ref.ordinal,
              ...landedLine(item.preparedVersion),
              ...(published === null ? {} : { published }),
            }
          }),
          refused: refusedRefs,
          onto,
          folderWait,
        } satisfies FolderMergeOutcome
      }).pipe(
        Effect.withSpan("folder_merge.decide"),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(asRefused),
        oneMergeAtATime(
          decided.merging.map((change) => change.version.ref.folderId),
        ),
        Effect.ensuring(clearReleasedFolderWaits),
      )

    const folderComputer = (folderId: SpaceFolderId) =>
      folderComputerOf({
        folders,
        headSeats: heads,
        localComputer: local,
        folderOnThisComputer: runtime.folderOnThisComputer,
        folderId,
      })

    const headHeldHere = (folderId: SpaceFolderId) =>
      Effect.gen(function* () {
        const holder = yield* heads.holder(
          yield* folders.folderHeadSeat(folderId),
        )
        return holder === null || holder === (yield* local.current()).computerId
      })

    const folderKeptHere = (folderId: SpaceFolderId) =>
      Effect.gen(function* () {
        const folder = yield* folders
          .ownerForFolder(folderId)
          .pipe(Effect.flatMap((owner) => folders.get(owner, folderId)))
        return (yield* folderComputer(folderId)) === null &&
          ((yield* folders.folderRecords(undefined, folderId)).length > 0 ||
            (yield* headHeldHere(folderId)))
          ? { folder, here: true }
          : { folder, here: false }
      })

    const whereKept = (merging: ReadonlyArray<CommittedChange>) =>
      Effect.gen(function* () {
        const kept = new Map<string, KeptChanges>()
        for (const change of merging) {
          const folderId = change.version.ref.folderId
          const computer = yield* folderComputer(folderId)
          const headElsewhere =
            computer === null && !(yield* headHeldHere(folderId))
          const key = headElsewhere
            ? `head:${folderId}`
            : `computer:${computer ?? ""}`
          kept.set(key, {
            computer,
            headElsewhere,
            changes: [...(kept.get(key)?.changes ?? []), change],
          })
        }
        const distance = (one: KeptChanges) =>
          one.computer !== null ? 2 : one.headElsewhere ? 1 : 0
        return kept.size === 0
          ? [
              {
                computer: null,
                headElsewhere: false,
                changes: [],
              } satisfies KeptChanges,
            ]
          : [...kept.values()].toSorted(
              (left, right) => distance(left) - distance(right),
            )
      }).pipe(
        Effect.mapError(
          refused("failed", "Where the Task's folders are kept is unreadable."),
        ),
      )

    const folderName = (folderId: SpaceFolderId) =>
      folders.ownerForFolder(folderId).pipe(
        Effect.flatMap((owner) => folders.get(owner, folderId)),
        Effect.map((folder): string => folder.displayName),
        Effect.orElseSucceed((): string => folderId),
      )

    const refusalTold = (cause: FolderMergeRefused) =>
      cause.code !== "busy" &&
      cause.code !== "unpinned" &&
      cause.code !== "not_waiting" &&
      !diskIsFull(cause)

    const refusedChanges = (
      changes: ReadonlyArray<WaitingChange>,
      cause: FolderMergeRefused,
    ) =>
      Effect.forEach(changes, (change) =>
        folderName(change.version.ref.folderId).pipe(
          Effect.map(
            (folder): FolderMergeUnlanded => ({
              folderId: change.version.ref.folderId,
              folder,
              code: cause.code,
              message: cause.message,
              paths: [],
              waits: cause.code !== "not_waiting" && !refusalTold(cause),
            }),
          ),
        ),
      )

    const clashedChanges = (conflicts: ReadonlyArray<FolderMergeConflict>) =>
      Effect.forEach(conflicts, (conflict) =>
        Schema.decodeUnknownEffect(SpaceFolderIdSchema)(conflict.folderId).pipe(
          Effect.flatMap(folderName),
          Effect.orElseSucceed(() => conflict.folderId),
          Effect.map(
            (folder): FolderMergeUnlanded => ({
              folderId: conflict.folderId,
              folder,
              code: "conflict",
              message: `the changes clash with newer changes in the folder at ${conflict.paths.join(", ")} (the folder is at version ${conflict.folderVersion.ordinal}).`,
              paths: conflict.paths,
              waits: false,
            }),
          ),
        ),
      )

    const oneOutcome = (
      each: ReadonlyArray<SettledKeptMerge>,
    ): Effect.Effect<FolderMergeOutcome, FolderMergeRefused> =>
      Effect.gen(function* () {
        const outcomes = each.flatMap(({ merged }) =>
          Result.isSuccess(merged) ? [merged.success] : [],
        )
        const failures = each.flatMap(({ changes, merged }) =>
          Result.isFailure(merged) ? [{ changes, cause: merged.failure }] : [],
        )
        const merged = outcomes.filter(
          (outcome) => outcome.outcome === "merged",
        )
        const clean = outcomes.filter((outcome) => outcome.outcome === "clean")
        const conflicts = outcomes.flatMap((outcome) =>
          outcome.outcome === "conflict" ? outcome.conflicts : [],
        )
        const refusedOnes = (yield* Effect.forEach(
          failures,
          ({ changes, cause }) => refusedChanges(changes, cause),
        )).flat()
        if (merged.length > 0)
          return {
            outcome: "merged",
            versions: yield* Effect.forEach(
              merged.flatMap((outcome) => outcome.versions),
              (version) =>
                Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                  version.folderId,
                ).pipe(
                  Effect.flatMap(folderName),
                  Effect.orElseSucceed(() => version.folderId),
                  Effect.map((folder) => ({ ...version, folder })),
                ),
            ),
            refused: merged.flatMap((outcome) => outcome.refused),
            onto: merged.flatMap((outcome) => outcome.onto),
            folderWait:
              merged.find((outcome) => outcome.folderWait !== null)
                ?.folderWait ?? null,
            unlanded: [
              ...(yield* clashedChanges(conflicts)),
              ...refusedOnes,
            ].filter((unlanded) => unlanded.code !== "not_waiting"),
          } satisfies FolderMergeOutcome
        if (conflicts.length > 0)
          return { outcome: "conflict", conflicts } satisfies FolderMergeOutcome
        if (clean.length > 0)
          return {
            outcome: "clean",
            changes: clean.flatMap((outcome) => outcome.changes),
            unlanded: refusedOnes,
          } satisfies FolderMergeOutcome
        const decisive =
          failures.find(({ cause }) => refusalTold(cause)) ??
          failures.find(({ cause }) => cause.code !== "not_waiting") ??
          failures[0]!
        const messages = new Set(failures.map(({ cause }) => cause.message))
        return yield* new FolderMergeRefused({
          code: decisive.cause.code,
          message: [...messages].join(" "),
          cause: decisive.cause,
        })
      })

    const folderSpaces = (folderIds: ReadonlyArray<SpaceFolderId>) =>
      Effect.forEach(folderIds, (folderId) =>
        folders.ownerForFolder(folderId).pipe(
          Effect.flatMap((owner) => folders.get(owner, folderId)),
          Effect.map((folder): string => folder.spaceId),
        ),
      )

    const forwarded = (sent: {
      readonly task: Pick<TaskView, "taskId" | "spaceRef">
      readonly actor: OwnerPrincipalRef
      readonly merging: ReadonlyArray<CommittedChange>
      readonly refusedVersions: ReadonlyArray<SpaceFolderVersion>
      readonly input: FolderMergeRequest
      readonly holder: string
    }) =>
      Effect.gen(function* () {
        const { decision, update } = yield* forwards
          .forward({
            owner: sent.actor,
            spaceId: sent.task.spaceRef.spaceId,
            taskId: sent.task.taskId,
            holder: sent.holder,
            changes: yield* Effect.forEach(sent.merging, (change) =>
              Effect.gen(function* () {
                const [spaceId = sent.task.spaceRef.spaceId] =
                  yield* folderSpaces([change.version.ref.folderId])
                const entry = yield* folderEntryForVersion({
                  spaceId,
                  folderId: change.version.ref.folderId,
                  versionId: change.version.ref.versionId,
                }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
                if (entry === null)
                  return yield* new FolderMergeRefused({
                    code: "busy",
                    message: `Version ${change.version.ref.versionId} has no recorded entry on this computer yet.`,
                  })
                return {
                  copyId: change.copyId,
                  folderId: change.version.ref.folderId,
                  versionId: change.version.ref.versionId,
                  version: change.version,
                  parent: yield* folders.getVersion(
                    sent.actor,
                    change.version.parentVersionRef!.versionId,
                  ),
                  entry,
                  ...(change.commits === undefined ||
                  sent.input.preview === true
                    ? {}
                    : { commits: change.commits }),
                }
              }),
            ),
            preview: sent.input.preview === true,
            options: withExisting(sent.input.options, sent.merging) ?? null,
            resolutions: sent.input.resolutions ?? null,
          })
          .pipe(Effect.withSpan("folder_merge.forward"))
        if (Option.isNone(decision)) {
          const held = yield* pairedComputerWait(
            pairings,
            database,
            sent.holder,
          )
          return yield* new FolderMergeRefused({
            code: "busy",
            message:
              (held.update ?? update) !== null
                ? `The folder these changes go into is on ${held.computer}: ${held.update ?? update} The merge is decided there once it is.`
                : `The folder these changes go into is on ${held.computer}, which has not answered yet; the merge is decided there once it does.`,
          })
        }
        const answer = decision.value
        if (answer.kind === "refused")
          return yield* new FolderMergeRefused({
            code: answer.code,
            message: answer.message,
          })
        if (answer.kind === "conflict")
          return {
            outcome: "conflict",
            conflicts: answer.conflicts,
          } satisfies FolderMergeOutcome
        if (answer.kind === "clean")
          return {
            outcome: "clean",
            changes: answer.changes,
          } satisfies FolderMergeOutcome
        if (answer.settlement !== null) {
          const merged = yield* pairedComputerWait(
            pairings,
            database,
            sent.holder,
          )
          yield* folders
            .recordDecidedSettlement({
              operation: {
                ...answer.settlement.operation,
                status: "completed",
              },
              items: answer.settlement.items.map((item) => ({
                ...item,
                status: "finalized" as const,
              })),
            })
            .pipe(
              Effect.tapError(() =>
                folderSpaces(
                  sent.merging.map((change) => change.version.ref.folderId),
                ).pipe(
                  Effect.flatMap((spaceIds) =>
                    pullSpacesFirst(database, [
                      ...new Set([sent.task.spaceRef.spaceId, ...spaceIds]),
                    ]),
                  ),
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new FolderMergeRefused({
                    code: "busy",
                    message: `The changes merged on ${merged.computer}; this computer records that once the folder's new version reaches it.`,
                    cause,
                  }),
              ),
            )
        }
        const landedHere = sent.merging.filter((change) =>
          answer.versions.some(
            (version) => version.folderId === change.version.ref.folderId,
          ),
        )
        yield* markCopiesMerged({
          copyIds: landedHere.map((change) => change.copyId),
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.mapError(
            refused(
              "failed",
              "That the edit copies merged could not be recorded.",
            ),
          ),
        )
        yield* runtime.baseCopiesOnMerged({
          taskId: sent.task.taskId,
          merged: landedHere.flatMap((change) =>
            change.keepsBase === true
              ? []
              : [{ copyId: change.copyId, version: change.version.ref }],
          ),
        })
        yield* Effect.forEach(
          landedHere,
          (change) => {
            const landed = answer.versions.find(
              (version) => version.folderId === change.version.ref.folderId,
            )
            return runtime.heldLanded({
              taskId: sent.task.taskId,
              folderId: change.version.ref.folderId,
              version: change.version,
              headVersionId: landed?.versionId ?? change.version.ref.versionId,
              exact:
                landed?.ordinal ===
                (change.version.parentVersionRef?.ordinal ?? Number.NaN) + 1,
            })
          },
          { discard: true },
        )
        if (sent.refusedVersions.length > 0)
          yield* recordRefusedVersions({
            taskId: sent.task.taskId,
            versions: sent.refusedVersions,
          })
        return {
          outcome: "merged",
          versions: answer.versions.map((version) => {
            const item = answer.settlement?.items.find(
              (candidate) =>
                candidate.preparedVersion.ref.versionId === version.versionId,
            )
            return item === undefined
              ? version
              : { ...version, ...landedLine(item.preparedVersion) }
          }),
          refused: sent.refusedVersions.map((version) => ({
            folderId: version.ref.folderId,
            versionId: version.ref.versionId,
          })),
          onto: answer.onto,
          folderWait: answer.folderWait,
        } satisfies FolderMergeOutcome
      }).pipe(Effect.mapError(asRefused))

    const settlementOf = (
      taskId: string,
      matches: (settlement: RecoverableFolderSettlement) => boolean,
    ) =>
      Effect.gen(function* () {
        const keys = yield* folders.taskOperationKeys({
          taskId,
          prefix: mergeKeyPrefix(taskId),
        })
        for (const key of keys) {
          const settlement = yield* folders.getSettlementByIdempotency(
            taskId,
            key.idempotencyKey,
          )
          if (settlement !== null && matches(settlement))
            return {
              operation: settlement.operation,
              items: settlement.items,
            }
        }
        return null
      })

    const decideForwarded: FolderMergeDecide = ({ command, pairId }) =>
      commands
        .withTaskLease(
          command.taskId,
          Effect.gen(function* () {
            const actor = yield* ownerOf(command.taskId).pipe(
              Effect.catchIf(
                (cause) => cause.code === "not_authorized",
                () =>
                  pullSpacesFirst(database, [command.spaceId]).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new FolderMergeRefused({
                          code: "busy",
                          message:
                            "This Task's record has not reached the computer that holds its folder yet; the merge waits for it.",
                        }),
                      ),
                    ),
                  ),
              ),
            )
            if (!ownerPrincipalRefsEqual(actor, command.owner))
              return yield* new FolderMergeRefused({
                code: "not_authorized",
                message: `Task ${command.taskId}'s owner did not send this merge.`,
              })
            const merging = yield* Effect.forEach(command.changes, (change) =>
              Effect.gen(function* () {
                const folderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                  change.folderId,
                )
                const entry = yield* folderKeptHere(folderId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new FolderMergeRefused({
                        code: "busy",
                        message: `Folder ${folderId} is not known on this computer yet; the merge waits until it is.`,
                        cause,
                      }),
                  ),
                )
                if (!entry.here)
                  return yield* new FolderMergeRefused({
                    code: "busy",
                    message: `The folder of ${entry.folder.displayName} is not on this computer now; the merge waits until the computer that holds it answers.`,
                  })
                if (change.commits === undefined && !command.preview)
                  yield* requireCommitsSaid({
                    folderId,
                    folderName: entry.folder.displayName,
                    personId: "",
                    computer: yield* pairedComputerName(
                      pairings,
                      command.requester.computerId,
                    ),
                  }).pipe(Effect.provideService(FolderCommits, commits))
                const task = yield* folders.getTaskRecord(command.taskId)
                const namesIt = (
                  envelope: typeof change.entry,
                  admittedOn: string,
                ) =>
                  decodeJournalEntryHeader(envelope).pipe(
                    Effect.map(
                      (header) =>
                        header.group === "folder" &&
                        (header.subject === folderId ||
                          header.subject ===
                            folderLineageSubject(
                              task.rootRef.taskId,
                              folderId,
                            )) &&
                        header.admittedBy.computer.computerId === admittedOn &&
                        (header.valueRef !== undefined ||
                          folderEntryVersion(header)?.ref.versionId ===
                            change.versionId),
                    ),
                    Effect.orElseSucceed(() => false),
                  )
                const sealedHere = Effect.gen(function* () {
                  const kept = yield* folderEntryForVersion({
                    spaceId: entry.folder.spaceId,
                    folderId,
                    versionId: change.versionId,
                  })
                  if (
                    kept === null ||
                    !(yield* namesIt(kept, (yield* local.current()).computerId))
                  )
                    return false
                  const held = yield* folders.getVersion(
                    actor,
                    Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
                      change.versionId,
                    ),
                  )
                  return (
                    held.producerTaskRef?.taskId === command.taskId &&
                    held.parentVersionRef?.versionId ===
                      change.parent.ref.versionId
                  )
                }).pipe(Effect.orElseSucceed(() => false))
                const madeByTheTask =
                  (yield* namesIt(
                    change.entry,
                    command.requester.computerId,
                  )) || (yield* sealedHere)
                if (
                  !madeByTheTask ||
                  change.version.ref.versionId !== change.versionId ||
                  change.version.ref.folderId !== folderId ||
                  change.parent.ref.folderId !== folderId ||
                  change.version.parentVersionRef?.versionId !==
                    change.parent.ref.versionId ||
                  change.version.producerTaskRef?.taskId !== command.taskId
                )
                  return yield* new FolderMergeRefused({
                    code: "not_authorized",
                    message: `The forwarded version ${change.versionId} is not Task ${command.taskId}'s change to ${entry.folder.displayName}.`,
                  })
                yield* folders.recordForwardedVersions({
                  rootId: task.rootRef.taskId,
                  versions: [change.parent, change.version],
                })
                const version = yield* folders
                  .getVersion(
                    actor,
                    Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
                      change.versionId,
                    ),
                  )
                  .pipe(
                    Effect.tapError(() =>
                      pullSpacesFirst(database, [
                        ...new Set([command.spaceId, entry.folder.spaceId]),
                      ]),
                    ),
                    Effect.mapError(
                      (cause) =>
                        new FolderMergeRefused({
                          code: "busy",
                          message: `This Task's change has not reached the computer that holds ${entry.folder.displayName} yet; the merge waits for it.`,
                          cause,
                        }),
                    ),
                  )
                for (const held of [
                  version,
                  ...(version.parentVersionRef === null
                    ? []
                    : [
                        yield* folders.getVersion(
                          actor,
                          version.parentVersionRef.versionId,
                        ),
                      ]),
                ]) {
                  const manifest = manifestAddressOf(held)
                  yield* (
                    Option.isSome(manifest)
                      ? runtime.ensureManifestContent({
                          spaceId: entry.folder.spaceId,
                          folderId,
                          manifestAddress: manifest.value,
                          preferPairId: pairId,
                        })
                      : runtime.ensureVersionCustody({
                          folderId,
                          versionId: held.ref.versionId,
                          spaceId: entry.folder.spaceId,
                          preferPairId: pairId,
                        })
                  ).pipe(
                    Effect.provideService(CarriedFolderEntry, change.entry),
                  )
                }
                const arrived: Types.Mutable<CommittedChange> = {
                  version: decodeSpaceFolderVersion({
                    ...version,
                    state: "available",
                  }),
                  copyId: change.copyId,
                  computerId: command.requester.computerId,
                }
                if (change.commits !== undefined)
                  arrived.commits = change.commits
                if (onlyExistingAsked(command.options)) {
                  arrived.onlyExisting = true
                  arrived.startedElsewhere = true
                }
                return arrived
              }),
            )
            const earlier = command.preview
              ? null
              : yield* settlementOf(
                  command.taskId,
                  (settlement) =>
                    settlement.operation.status === "completed" &&
                    settlement.items.length === command.changes.length &&
                    settlement.items.every((item) => {
                      const merged = item.changeSet.providerEvidence["merged"]
                      const proposal = Predicate.isObject(merged)
                        ? merged["proposal"]
                        : undefined
                      return (
                        Predicate.isObject(proposal) &&
                        command.changes.some(
                          (change) =>
                            change.versionId === proposal["versionId"],
                        )
                      )
                    }),
                )
            if (earlier !== null)
              return {
                kind: "merged",
                versions: earlier.items.map((item) => ({
                  folderId: item.folderId,
                  versionId: item.preparedVersion.ref.versionId,
                  ordinal: item.preparedVersion.ref.ordinal,
                })),
                onto: [],
                folderWait: null,
                settlement: {
                  operation: earlier.operation,
                  items: earlier.items,
                },
              } satisfies FolderMergeResult
            const decided = yield* decide({
              taskId: command.taskId,
              actor,
              merging,
              refusedVersions: [],
              input: {
                taskId: command.taskId,
                preview: command.preview,
                options: command.options ?? undefined,
                resolutions: command.resolutions ?? undefined,
              },
              here: command.requester.computerId,
            }).pipe(
              Effect.provideService(ForwardedFolderMerge, {
                taskId: command.taskId,
                folderIds: merging.map((change) => change.version.ref.folderId),
              }),
            )
            if (decided instanceof WaitsForOwnerFolder)
              return yield* new FolderMergeRefused({
                code: "unpinned",
                message:
                  decided.question === null
                    ? `${decided.folder} takes no merges until its pinned branch or working copy is back; this Task's changes wait.`
                    : `${decided.folder} takes no merges until its person answers Task ${decided.question}; this Task's changes wait on it.`,
              })
            if (decided.outcome === "conflict")
              return {
                kind: "conflict",
                conflicts: decided.conflicts,
              } satisfies FolderMergeResult
            if (decided.outcome === "clean")
              return {
                kind: "clean",
                changes: decided.changes,
              } satisfies FolderMergeResult
            return {
              kind: "merged",
              versions: decided.versions.map(
                ({ folderId, versionId, ordinal }) => ({
                  folderId,
                  versionId,
                  ordinal,
                }),
              ),
              onto: decided.onto,
              folderWait: decided.folderWait,
              settlement:
                decided.versions.length === 0
                  ? null
                  : yield* settlementOf(command.taskId, (settlement) =>
                      settlement.items.some((item) =>
                        decided.versions.some(
                          (version) =>
                            version.versionId ===
                            item.preparedVersion.ref.versionId,
                        ),
                      ),
                    ),
            } satisfies FolderMergeResult
          }).pipe(
            Effect.withSpan("folder_merge.decide_forwarded"),
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.mapError(asRefused),
          ),
        )
        .pipe(
          Effect.catch((cause) =>
            Effect.succeed({
              kind: "refused",
              code:
                cause instanceof FolderMergeRefused &&
                cause.code !== "elsewhere"
                  ? cause.code
                  : "failed",
              message:
                cause instanceof FolderMergeRefused
                  ? cause.message
                  : "The merge could not hold its Task.",
            } satisfies FolderMergeResult),
          ),
        )

    yield* offerFolderMergeDecider(database, decideForwarded)
    const heldConflicts = (input: {
      readonly actor: OwnerPrincipalRef
      readonly taskId: string
      readonly merging: ReadonlyArray<WaitingChange>
      readonly resolutions: FolderMergeRequest["resolutions"]
    }) =>
      Effect.forEach(input.merging, (change) =>
        Effect.gen(function* () {
          const folderId = change.version.ref.folderId
          const held = yield* runtime.heldClashes({
            taskId: input.taskId,
            folderId,
            version: change.version,
          })
          const paths = held.clashes.filter(
            (path) =>
              !(input.resolutions ?? []).some(
                (resolution) => resolution.path === path,
              ),
          )
          if (paths.length === 0) return []
          const head = yield* folders.headTaskRegisteredFolder(
            input.actor,
            input.taskId,
            folderId,
          )
          const conflict: FolderMergeConflict = {
            folderId,
            folderVersion: {
              versionId: head.ref.versionId,
              ordinal: head.ref.ordinal,
            },
            paths,
          }
          return [conflict]
        }),
      ).pipe(Effect.map((found) => found.flat()))

    const merge: FolderMergeApi["merge"] = (input) =>
      commands
        .withTaskLease(
          input.taskId,
          Effect.gen(function* () {
            const found = yield* queries
              .getTask(input.taskId)
              .pipe(
                Effect.mapError(refused("failed", "The Task is unreadable.")),
                Effect.withSpan("folder_merge.read_task"),
              )
            if (Option.isNone(found))
              return yield* new FolderMergeRefused({
                code: "not_waiting",
                message: `Task ${input.taskId} was not found.`,
              })
            const task = found.value
            const pending = yield* waitingOf(task, input.copies).pipe(
              Effect.withSpan("folder_merge.waiting"),
            )
            yield* branchLanding.arrivalsFirst(
              task.taskId,
              Option.match(pending, {
                onNone: () => [],
                onSome: (waits) =>
                  waits.versions.map((change) => change.version.ref.folderId),
              }),
            )
            if (Option.isNone(pending))
              return yield* new FolderMergeRefused({
                code: "not_waiting",
                message: `Task ${task.taskId} has no changes waiting to merge.`,
              })
            const actor = yield* ownerOf(task.taskId).pipe(
              Effect.withSpan("folder_merge.read_owner"),
            )
            const refusals = yield* folders
              .landingRefusals(
                task.taskId,
                pending.value.versions.map(
                  (change) => change.version.ref.folderId,
                ),
              )
              .pipe(Effect.withSpan("folder_merge.read_refusals"))
            const refusedIds = new Set(
              refusals.flatMap((refusal) =>
                refusal.folderId === undefined ? [] : [refusal.folderId],
              ),
            )
            const merging = yield* committedChanges(
              task,
              pending.value.versions.filter(
                (change) => !refusedIds.has(change.version.ref.folderId),
              ),
              input.preview === true,
            ).pipe(
              Effect.provideService(FolderCommits, commits),
              Effect.withSpan("folder_merge.read_commits"),
            )
            const refusedVersions = pending.value.versions
              .filter((change) => refusedIds.has(change.version.ref.folderId))
              .map((change) => change.version)
            const heldClashing = yield* heldConflicts({
              actor,
              taskId: task.taskId,
              merging,
              resolutions: input.resolutions,
            })
            if (heldClashing.length > 0)
              return {
                outcome: "conflict",
                conflicts: heldClashing,
              } satisfies FolderMergeOutcome
            const landing = (
              changes: ReadonlyArray<CommittedChange>,
              options: FolderMergeRequest["options"],
            ) =>
              Effect.gen(function* () {
                const asked = { ...input, options }
                const kept = yield* whereKept(changes)
                const mergeKept = (
                  {
                    computer,
                    headElsewhere,
                    changes: keptChanges,
                  }: KeptChanges,
                  refusedHere: ReadonlyArray<SpaceFolderVersion>,
                ): Effect.Effect<
                  FolderMergeOutcome | WaitsForOwnerFolder,
                  FolderMergeRefused
                > =>
                  Effect.gen(function* () {
                    const forwardedTo = (holder: string) =>
                      forwarded({
                        task,
                        actor,
                        merging: keptChanges,
                        refusedVersions: refusedHere,
                        input: asked,
                        holder,
                      })
                    if (computer !== null) return yield* forwardedTo(computer)
                    const folder = yield* runtime
                      .taskFolder(task.taskId)
                      .pipe(Effect.withSpan("folder_merge.read_folder"))
                    return yield* decide({
                      taskId: task.taskId,
                      actor,
                      merging: keptChanges,
                      refusedVersions: refusedHere,
                      input: asked,
                      here: folder.computerId,
                    }).pipe(
                      Effect.catch((cause) =>
                        headElsewhere && typeof cause.headStaysOn === "string"
                          ? forwardedTo(cause.headStaysOn)
                          : Effect.fail(cause),
                      ),
                    )
                  }).pipe(Effect.mapError(asRefused))
                const [first, ...others] = kept
                if (others.length === 0 && first !== undefined)
                  return yield* mergeKept(first, refusedVersions)
                return new KeptMerges({
                  each: yield* Effect.forEach(kept, (one, index) =>
                    mergeKept(one, index === 0 ? refusedVersions : []).pipe(
                      Effect.result,
                      Effect.map((merged) => ({
                        changes: one.changes,
                        merged,
                      })),
                    ),
                  ),
                })
              })
            const routed = yield* branchLanding.route({
              taskId: task.taskId,
              merging,
              options: input.options,
            })
            return yield* input.preview === true
              ? branchLanding.previewStarted({
                  taskId: task.taskId,
                  routed,
                  land: landing,
                })
              : branchLanding.landStarted({
                  taskId: task.taskId,
                  routed,
                  land: landing,
                })
          }).pipe(
            Effect.withSpan("folder_merge.merge"),
            Effect.provideService(SqliteGatewayDatabase, database),
            Effect.mapError(asRefused),
          ),
        )
        .pipe(
          Effect.withSpan("folder_merge.lease"),
          Effect.mapError((cause) =>
            cause instanceof FolderMergeRefused
              ? cause
              : new FolderMergeRefused({
                  code: "failed",
                  message: "The merge could not hold its Task.",
                  cause,
                }),
          ),
          Effect.flatMap((merged) =>
            merged instanceof WaitsForOwnerFolder
              ? waitForOwnerFolder(input.taskId, merged)
              : merged instanceof KeptMerges
                ? Effect.forEach(merged.each, ({ changes, merged: one }) =>
                    (Result.isSuccess(one)
                      ? one.success instanceof WaitsForOwnerFolder
                        ? waitForOwnerFolder(input.taskId, one.success)
                        : Effect.succeed(one.success)
                      : Effect.fail(one.failure)
                    ).pipe(
                      Effect.result,
                      Effect.map((settled) => ({ changes, merged: settled })),
                    ),
                  ).pipe(Effect.flatMap(oneOutcome))
                : Effect.succeed(merged),
          ),
          Effect.tap((merged) => recordLandedLines(input.taskId, merged)),
          Effect.tap((merged) =>
            merged.outcome === "merged"
              ? runtime.sweepRetiredCopies
              : Effect.void,
          ),
          Effect.tapError((cause) =>
            cause.code === "busy"
              ? announceRefusedFolderMerge(database, { taskId: input.taskId })
              : Effect.void,
          ),
        )

    return FolderMerge.of({ holdFolderHead, waiting, merge })
  }),
)
