import {
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  type SpaceFolderVersion,
  type SpaceFolderVersionId,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { FolderProviderOpaqueValue } from "@outer/gate/contracts/folder-kind-provider"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Duration, Effect, Exit, Option, Ref, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type EditCopy,
  heldBranchesOf,
  recordSealed,
} from "#outer/folders/copy-on-edit/copies"
import { processCopyOnEditLocks } from "#outer/folders/copy-on-edit/first-edit"
import { changedBetweenTrees } from "#outer/folders/copy-on-edit/kept-copy"
import { startWarming } from "#outer/folders/copy-on-edit/warm-copy"
import {
  applyHostFolderBase,
  type FolderBaseApplied,
  folderBaseClassOf,
  isHostFolderBaseClass,
  isPrewarmTask,
} from "#outer/folders/folder-bases"
import { mapRuntimeFailure } from "#outer/folders/service/shared"
import type { FolderRuntimeVersionsScope } from "#outer/folders/service/versions"
import type { SealedTaskCopy } from "#outer/folders/service"
import { TASK_TENANCY_OWNER_SCHEMA_VERSION } from "@outer/gate/contracts/task-tenancy-owner"
import { sqliteTaskTenancyOwnerAtomicParticipantFactory } from "#outer/roots/tenancy-owner-repository"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"

const COPY_LOCK_WITHIN = Duration.seconds(20)
const HEADS_LOOKED_BACK = 256

export type TaskBranchSealed =
  | {
      readonly kind: "sealed"
      readonly copy: EditCopy
      readonly baseVersionId: string
      readonly sealedVersionId: string | null
      readonly held: boolean
    }
  | {
      readonly kind: "unsealed"
      readonly copy: EditCopy
      readonly why: string
    }

export type TaskBranchCopy = {
  readonly path: string
  readonly baseVersion: FolderProviderOpaqueValue
  readonly base: SpaceFolderVersionRef
  readonly leftOut: ReadonlyArray<string>
  readonly copiedAt: string | null
  readonly sealedVersionId: string | null
  readonly prewarmed?: FolderBaseApplied
}

export type FolderRuntimeBranchesApi = {
  readonly sealTaskBranches: (input: {
    readonly taskId: string
  }) => Effect.Effect<ReadonlyArray<TaskBranchSealed>, SpaceFolderError>
  readonly versionsArrive: (input: {
    readonly folderId: string
    readonly versionIds: ReadonlyArray<string>
    readonly preferPairId: string | null
    readonly within: Duration.Input
  }) => Effect.Effect<boolean>
  readonly taskBranchCopy: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: string
      readonly target: string
      readonly baseVersionId: string
      readonly sealedVersionId: string | null
      readonly leftOut: ReadonlyArray<string>
      readonly place: TaskPlaceBinding | null
    },
  ) => Effect.Effect<TaskBranchCopy, SpaceFolderError>
  readonly branchVersion: (
    folderId: string,
    versionId: string,
  ) => Effect.Effect<SpaceFolderVersion, SpaceFolderError>
  readonly changedBetween: (input: {
    readonly folderId: string
    readonly before: string
    readonly after: string
  }) => Effect.Effect<ReadonlyArray<string>, SpaceFolderError>
  readonly branchMergedAs: (input: {
    readonly taskId: string
    readonly folderId: string
    readonly sealedVersionId: string
  }) => Effect.Effect<string | null, SpaceFolderError>
}

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

type VersionOfBranch = (input: {
  readonly taskId: string
  readonly folderId: SpaceFolderId
  readonly title: string
}) => Effect.Effect<SealedTaskCopy | null, SpaceFolderError>

export function makeFolderRuntimeBranches(
  scope: FolderRuntimeVersionsScope,
  versionOfBranch: VersionOfBranch,
): FolderRuntimeBranchesApi {
  const {
    repository,
    fileSystem,
    path,
    database,
    background,
    trees,
    ensureVersionHere,
    heldTaskCopies,
    sealOnDiskCopy,
    taskFolders,
    copyAccountFilesInto,
    folderVersionTree,
    versionChangedPaths,
    decodeNativeRef,
    localComputer,
    folderMergePlumbing,
  } = scope

  const asRuntimeFailure = (message: string) => (cause: unknown) =>
    mapRuntimeFailure(cause, message)

  const versionNamed = (folderId: SpaceFolderId, versionId: string) =>
    Effect.gen(function* () {
      const version = yield* repository.getVersion(
        yield* repository.ownerForFolder(folderId),
        yield* decodeVersionId(versionId),
      )
      return version.ref.folderId === folderId
        ? version
        : yield* new SpaceFolderError({
            code: "folder_missing",
            message: `Version ${versionId} belongs to another Folder.`,
            folderId,
          })
    })

  const ownerAndTitleOf = (taskId: string) =>
    Effect.gen(function* () {
      const task = yield* repository.getTaskRecord(taskId)
      const owner = yield* sqliteTaskTenancyOwnerAtomicParticipantFactory
        .forTransaction(database)
        .get({
          schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
          rootRef: task.rootRef,
        })
      return owner === null
        ? yield* new SpaceFolderError({
            code: "folder_authorization_denied",
            message: `The root Task of ${taskId} has no owner, so its copies are not sealed.`,
          })
        : {
            actor: owner.ownerPrincipal,
            title: redactCredentialTextForModel(
              task.title ?? `Sealed for ${taskId}`,
            ),
          }
    })

  const sealTaskBranches: FolderRuntimeBranchesApi["sealTaskBranches"] = (
    input,
  ) =>
    Effect.gen(function* () {
      const held = yield* heldTaskCopies({
        taskId: input.taskId,
        which: "all",
        withheld: [],
      })
      const heldBranches = (yield* heldBranchesOf(input.taskId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(
          asRuntimeFailure("The Task's branches are unreadable."),
        ),
      )).filter((branch) => branch.computerId === localComputer.computerId)
      if (held.length === 0 && heldBranches.length === 0) return []
      const { actor, title } = yield* ownerAndTitleOf(input.taskId)
      const copies = yield* Effect.forEach(held, (copy) =>
        processCopyOnEditLocks
          .oneAtATime(
            [copy.taskId, copy.folderId].join("\u0000"),
            Effect.gen(function* () {
              const now = (yield* heldTaskCopies({
                taskId: input.taskId,
                which: "all",
                withheld: [],
              })).find((each) => each.copyId === copy.copyId)
              if (now === undefined)
                return yield* new SpaceFolderError({
                  code: "workspace_generation_stale",
                  message: `The Task's copy of ${copy.folderId} was retired while it was sealed for another computer.`,
                })
              const sealed = yield* sealOnDiskCopy(
                actor,
                input.taskId,
                title,
                now,
                true,
              )
              if (sealed.sealedVersionId !== now.sealedVersionId)
                yield* recordSealed({
                  copyId: now.copyId,
                  sealedVersionId: sealed.sealedVersionId,
                  at: new Date().toISOString(),
                }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
              const answer: TaskBranchSealed = {
                kind: "sealed",
                copy: now,
                baseVersionId: now.base.version.versionId,
                sealedVersionId: sealed.sealedVersionId,
                held: false,
              }
              return answer
            }),
          )
          .pipe(
            Effect.timeoutOption(COPY_LOCK_WITHIN),
            Effect.map(
              Option.getOrElse(
                (): TaskBranchSealed => ({
                  kind: "unsealed",
                  copy,
                  why: "a change to it was still running",
                }),
              ),
            ),
            Effect.catch((cause) =>
              Effect.succeed<TaskBranchSealed>({
                kind: "unsealed",
                copy,
                why: cause.message,
              }),
            ),
          ),
      )
      const branches = [...copies]
      for (const branch of heldBranches) {
        const at = branches.findIndex(
          (sealed) => sealed.copy.folderId === branch.folderId,
        )
        const checkedOut = at === -1 ? undefined : branches[at]
        if (checkedOut?.kind === "unsealed") continue
        const made: TaskBranchSealed | null = yield* decodeFolderId(
          branch.folderId,
        ).pipe(
          Effect.flatMap((folderId) =>
            versionOfBranch({ taskId: input.taskId, folderId, title }),
          ),
          Effect.timeoutOption(COPY_LOCK_WITHIN),
          Effect.map(
            Option.match({
              onNone: (): TaskBranchSealed => ({
                kind: "unsealed",
                copy: checkedOut?.copy ?? branch,
                why: "a change to it was still running",
              }),
              onSome: (sealed): TaskBranchSealed | null =>
                sealed === null
                  ? null
                  : {
                      kind: "sealed",
                      copy: checkedOut?.copy ?? branch,
                      baseVersionId: sealed.baseVersionId,
                      sealedVersionId: sealed.sealedVersionId,
                      held: checkedOut === undefined,
                    },
            }),
          ),
          Effect.catch((cause) =>
            Effect.succeed<TaskBranchSealed>({
              kind: "unsealed",
              copy: checkedOut?.copy ?? branch,
              why: cause.message,
            }),
          ),
        )
        if (made === null) continue
        if (at === -1) branches.push(made)
        else branches[at] = made
      }
      const plumbing = yield* Ref.get(folderMergePlumbing)
      if (plumbing.taskMerges !== null)
        yield* plumbing.taskMerges.versions.recordChanged({
          taskId: input.taskId,
          kind: "hand_over",
          attemptId: null,
          sealed: branches.flatMap((branch) =>
            branch.kind === "sealed" && branch.sealedVersionId !== null
              ? [
                  {
                    copyId: branch.copy.copyId,
                    folderId: branch.copy.folderId,
                    computerId: branch.copy.computerId,
                    baseVersionId: branch.baseVersionId,
                    sealedVersionId: branch.sealedVersionId,
                  },
                ]
              : [],
          ),
        })
      return branches
    }).pipe(
      Effect.mapError(
        asRuntimeFailure("The Task's copies could not be sealed for a move."),
      ),
      Effect.withSpan("copy_on_edit.seal_branches"),
    )

  const versionsArrive: FolderRuntimeBranchesApi["versionsArrive"] = (input) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(input.folderId)
      const folder = yield* repository.get(
        yield* repository.ownerForFolder(folderId),
        folderId,
      )
      for (const versionId of input.versionIds) {
        const recorded = versionNamed(folderId, versionId)
        if (Option.isNone(yield* Effect.option(recorded))) {
          yield* retryOnAdmission({
            database,
            attempt: recorded,
            while: () => true,
            wakes: admittedInSpace(folder.spaceId),
            within: input.within,
          })
        }
        yield* ensureVersionHere({
          spaceId: folder.spaceId,
          folderId,
          versionId,
          preferPairId: input.preferPairId,
        })
      }
    }).pipe(
      Effect.timeout(input.within),
      Effect.exit,
      Effect.flatMap((outcome) => {
        if (Exit.isSuccess(outcome)) return Effect.succeed(true)
        if (Cause.hasInterruptsOnly(outcome.cause)) return Effect.interrupt
        return Effect.logInfo(
          "A version of a Task's branch has not reached this computer yet.",
          {
            folderId: input.folderId,
            versionIds: input.versionIds,
            cause: outcome.cause,
          },
        ).pipe(Effect.as(false))
      }),
      Effect.withSpan("copy_on_edit.branch_versions_arrive"),
    )

  const taskBranchCopy: FolderRuntimeBranchesApi["taskBranchCopy"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(input.folderId)
      const base = yield* versionNamed(folderId, input.baseVersionId)
      const sealed =
        input.sealedVersionId === null
          ? null
          : yield* versionNamed(folderId, input.sealedVersionId)
      if (
        sealed !== null &&
        sealed.parentVersionRef?.versionId !== base.ref.versionId
      )
        return yield* new SpaceFolderError({
          code: "folder_missing",
          message: `Version ${input.sealedVersionId} was not sealed on version ${input.baseVersionId}.`,
          folderId,
        })
      const made = yield* taskFolders.branchCopy(actor, {
        taskId: input.taskId,
        folderId,
        target: input.target,
        base: base.ref,
        sealed: sealed?.ref ?? null,
        leftOut: input.leftOut,
      })
      if (!(yield* isPrewarmTask(database, input.taskId)))
        yield* copyAccountFilesInto({
          taskId: input.taskId,
          folderId,
          copy: made.path,
        })
      const baseClass =
        input.place === null
          ? null
          : folderBaseClassOf({
              placeId: input.place.placeId,
              computerId: localComputer.computerId,
              onDisk: input.place.workspaceIsolationOwner === "folder_owned",
            })
      const prewarmed =
        baseClass !== null && isHostFolderBaseClass(baseClass)
          ? yield* applyHostFolderBase({
              key: { foldersRoot: scope.input.root, folderId, baseClass },
              copy: made.path,
              leftOut: made.leftOut,
            }).pipe(
              Effect.provideService(FileSystem, fileSystem),
              Effect.provideService(Path, path),
            )
          : Option.none<FolderBaseApplied>()
      yield* startWarming(made.path, background).pipe(
        Effect.provideService(FileSystem, fileSystem),
      )
      return {
        ...made,
        sealedVersionId: input.sealedVersionId,
        ...(Option.isSome(prewarmed) ? { prewarmed: prewarmed.value } : {}),
      }
    }).pipe(
      Effect.mapError(
        asRuntimeFailure("The Task's copy could not be made again here."),
      ),
    )

  const treeChanges = (
    actor: OwnerPrincipalRef,
    folderId: SpaceFolderId,
    before: SpaceFolderVersionId,
    after: SpaceFolderVersionId,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const [was, now] = yield* Effect.all([
          folderVersionTree(actor, { folderId, versionId: before }),
          folderVersionTree(actor, { folderId, versionId: after }),
        ])
        return yield* changedBetweenTrees(was, now)
      }),
    ).pipe(
      Effect.provideService(FileSystem, fileSystem),
      Effect.provideService(Path, path),
    )

  const changedBetween: FolderRuntimeBranchesApi["changedBetween"] = (input) =>
    Effect.gen(function* () {
      if (input.before === input.after) return []
      const folderId = yield* decodeFolderId(input.folderId)
      const [before, after] = yield* Effect.all([
        versionNamed(folderId, input.before),
        versionNamed(folderId, input.after),
      ])
      const managed = [before, after].map((version) =>
        decodeNativeRef(version.ref.providerRef),
      )
      const [was, now] = managed
      if (
        was !== undefined &&
        now !== undefined &&
        Option.isSome(was) &&
        Option.isSome(now)
      )
        return (yield* trees.diff(
          was.value.manifestAddress,
          now.value.manifestAddress,
        )).flatMap((change) =>
          [change.before, change.after].some(
            (entry) => entry !== undefined && entry.kind !== "directory",
          )
            ? [change.path]
            : [],
        )
      const listed = yield* versionChangedPaths(
        folderId,
        before.ref.versionId,
        after.ref.versionId,
      )
      return Option.isSome(listed)
        ? listed.value
        : yield* treeChanges(
            yield* repository.ownerForFolder(folderId),
            folderId,
            before.ref.versionId,
            after.ref.versionId,
          )
    }).pipe(
      Effect.mapError(
        asRuntimeFailure(
          "What changed between two versions could not be read.",
        ),
      ),
    )

  const branchMergedAs: FolderRuntimeBranchesApi["branchMergedAs"] = (input) =>
    Effect.gen(function* () {
      const folderId = yield* decodeFolderId(input.folderId)
      const actor = yield* repository.ownerForFolder(folderId)
      const sealed = yield* versionNamed(folderId, input.sealedVersionId)
      const base = sealed.parentVersionRef
      if (base === null) return null
      let cursor: SpaceFolderVersion | null = yield* repository.head(
        actor,
        folderId,
      )
      for (
        let steps = 0;
        cursor !== null &&
        cursor.ref.ordinal > base.ordinal &&
        steps < HEADS_LOOKED_BACK;
        steps += 1
      ) {
        if (
          cursor.producerTaskRef?.taskId === input.taskId &&
          cursor.createdAt >= sealed.createdAt
        )
          break
        cursor =
          cursor.parentVersionRef === null
            ? null
            : yield* repository.getVersion(
                actor,
                cursor.parentVersionRef.versionId,
              )
      }
      if (
        cursor === null ||
        cursor.producerTaskRef?.taskId !== input.taskId ||
        cursor.createdAt < sealed.createdAt
      )
        return null
      const [own, since] = yield* Effect.all([
        changedBetween({
          folderId,
          before: base.versionId,
          after: sealed.ref.versionId,
        }),
        changedBetween({
          folderId,
          before: sealed.ref.versionId,
          after: cursor.ref.versionId,
        }),
      ])
      const changedSince = new Set(since)
      return own.some((path) => changedSince.has(path))
        ? null
        : cursor.ref.versionId
    }).pipe(
      Effect.mapError(
        asRuntimeFailure("Whether a Task's changes merged could not be read."),
      ),
    )

  const branchVersion: FolderRuntimeBranchesApi["branchVersion"] = (
    folderId,
    versionId,
  ) =>
    decodeFolderId(folderId).pipe(
      Effect.flatMap((decoded) => versionNamed(decoded, versionId)),
      Effect.mapError(asRuntimeFailure("The version could not be read.")),
    )

  return {
    sealTaskBranches,
    versionsArrive,
    taskBranchCopy,
    branchVersion,
    changedBetween,
    branchMergedAs,
  }
}
