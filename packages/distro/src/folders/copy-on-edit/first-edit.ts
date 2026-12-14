import { removeFromCopy } from "@outer/services/folder-kind/copy-tree"
import {
  heldAsideOfCopy,
  type LeftBehindNews,
} from "#outer/folders/copy-on-edit/held-aside"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { FolderProviderOpaqueValue } from "@outer/gate/contracts/folder-kind-provider"
import type { SpaceFolderVersionRef } from "@outer/gate/contracts/space-folders"
import {
  Context,
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
} from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  TurnKeptForPublish,
  turnKeptUntilPublished,
} from "@outer/services/clone-tree"
import type { ExecutionCoreStoreError } from "#outer/execution-core/ports"
import { nowIso, readAttempt, readGrant } from "#outer/execution-core/rows"
import {
  type EditCopy,
  insertCopy,
  liveCopy,
  recordCopyLeftOut,
} from "#outer/folders/copy-on-edit/copies"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { HeldCheckoutPlan } from "#outer/folders/service/held"
import type { FolderBaseApplied } from "#outer/folders/folder-bases"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import type { CheckoutHolds } from "#outer/folders/copy-on-edit/place-holds"
import {
  type BranchStart,
  sameStart,
  startOf,
  startSaid,
} from "#outer/folders/branches/start"
import * as Crypto from "@outer/utils/crypto"

type FolderEditCopy = {
  readonly path: string
  readonly baseVersion: FolderProviderOpaqueValue
  readonly base: SpaceFolderVersionRef
  readonly leftOut: ReadonlyArray<string>
  readonly prewarmed?: FolderBaseApplied
}

export type CopyStart = {
  readonly startedFrom: BranchStart
  readonly version: SpaceFolderVersionRef
}

export class FolderEditCopyFailed extends Data.TaggedError(
  "FolderEditCopyFailed",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type EditCopyHolder = {
  readonly taskId: string
}

export class FolderEditCopies extends Context.Service<
  FolderEditCopies,
  {
    readonly computerId: string
    readonly holder: (
      taskId: string,
    ) => Effect.Effect<EditCopyHolder, FolderEditCopyFailed>
    readonly make: (request: {
      readonly taskId: string
      readonly folderId: string
      readonly target: string
      readonly place: TaskPlaceBinding
      readonly leftOut: ReadonlyArray<string>
      readonly version?: SpaceFolderVersionRef
      readonly startAt?: SpaceFolderVersionRef | undefined
    }) => Effect.Effect<FolderEditCopy, FolderEditCopyFailed>
    readonly heldStart: (request: {
      readonly taskId: string
      readonly folderId: string
      readonly leftOut: ReadonlyArray<string>
    }) => Effect.Effect<SpaceFolderVersionRef | null, FolderEditCopyFailed>
    readonly heldPlan: (request: {
      readonly taskId: string
      readonly folderId: string
      readonly leftOut: ReadonlyArray<string>
      readonly base: SpaceFolderVersionRef
    }) => Effect.Effect<
      HeldCheckoutPlan | null,
      FolderEditCopyFailed | CheckoutRefused
    >
    readonly heldAside: string
    readonly taskFolder: string
    readonly widen: (request: {
      readonly taskId: string
      readonly copyId: string
      readonly folderId: string
      readonly path: string
      readonly base: SpaceFolderVersionRef
      readonly baseVersion: FolderProviderOpaqueValue
      readonly folders: ReadonlyArray<string>
      readonly leftOut: ReadonlyArray<string>
    }) => Effect.Effect<void, FolderEditCopyFailed>
  }
>()("@outer/distro/FolderEditCopies") {}

export class FirstEditRefused extends Data.TaggedError("FirstEditRefused")<{
  readonly reason: "attempt_ended" | "not_granted"
  readonly attemptId: string
  readonly folderId: string
  readonly message: string
}> {}

type CheckoutLeftOut = ReadonlyArray<string> | CheckoutHolds

function leftOutFrom(
  asked: CheckoutLeftOut,
  held: ReadonlyArray<string> | null,
): Effect.Effect<ReadonlyArray<string>> {
  return typeof asked === "function" ? asked(held) : Effect.succeed(asked)
}

type FirstEditRequest = {
  readonly attemptId: string
  readonly folderId: string
  readonly target: string
  readonly place: TaskPlaceBinding
  readonly leftOut?: CheckoutLeftOut | undefined
  readonly start?: CopyStart | undefined
}

type HolderCopyRequest = {
  readonly taskId: string
  readonly folderId: string
  readonly target: string
  readonly place: TaskPlaceBinding
  readonly leftOut?: CheckoutLeftOut | undefined
  readonly start?: CopyStart | undefined
  readonly agree?: boolean
}

export class CheckoutRefused extends Data.TaggedError("CheckoutRefused")<{
  readonly folderId: string
  readonly folders: ReadonlyArray<string>
  readonly message: string
}> {}

function startKept(copy: EditCopy) {
  const start = startOf(copy)
  return `This Task already has a branch that started from ${start === null ? "the Folder" : startSaid(start)}, and a checkout cannot change where a branch started, so nothing was checked out. Throw its changes away with tools.files.task action restore to "base", or merge them, and settle; a new Task can start elsewhere.`
}

function inFolder(path: string, folderPath: string) {
  return path === folderPath || path.startsWith(`${folderPath}/`)
}

export type FirstEditAnswer = {
  readonly path: string
  readonly copyId: string
  readonly editCopy: string
  readonly baseVersion: FolderProviderOpaqueValue
  readonly made: boolean
  readonly leftOut: ReadonlyArray<string>
  readonly broughtIn: ReadonlyArray<string>
  readonly leftBehind: LeftBehindNews | null
  readonly prewarmed?: FolderBaseApplied
}

export class CopyOnEdit extends Context.Service<
  CopyOnEdit,
  {
    readonly firstEdit: (
      request: FirstEditRequest,
    ) => Effect.Effect<
      FirstEditAnswer,
      | FirstEditRefused
      | FolderEditCopyFailed
      | CheckoutRefused
      | ExecutionCoreStoreError
      | PlatformError
    >
    readonly copyFor: (
      request: HolderCopyRequest,
    ) => Effect.Effect<
      FirstEditAnswer,
      | FolderEditCopyFailed
      | CheckoutRefused
      | ExecutionCoreStoreError
      | PlatformError
    >
  }
>()("@outer/distro/CopyOnEdit") {}

export const COPY_EDIT_LOCK_WITHIN = Duration.seconds(20)

export class CopyOnEditLocks extends Context.Service<
  CopyOnEditLocks,
  {
    readonly oneAtATime: <A, E>(
      key: string,
      body: Effect.Effect<A, E>,
    ) => Effect.Effect<A, E>
    readonly oneAtATimeWithin: <A, E>(
      key: string,
      within: Duration.Input,
      body: Effect.Effect<A, E>,
    ) => Effect.Effect<Option.Option<A>, E>
  }
>()("@outer/distro/CopyOnEditLocks") {}

function newCopyOnEditLocks() {
  const held = makeKeyedPermits()
  return CopyOnEditLocks.of({
    oneAtATime: (key, body) => held.withPermit(key, body),
    oneAtATimeWithin: (key, within, body) =>
      held.withPermitWithin(key, within, body),
  })
}

export const processCopyOnEditLocks = newCopyOnEditLocks()

const COPY_ID_PREFIX = "copy:"

export const makeCopyOnEdit = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const editCopies = yield* FolderEditCopies
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const crypto = yield* Crypto.Crypto
  const { oneAtATime } = yield* CopyOnEditLocks
  const recorded = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))
  const together = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    withSqliteTransaction(recorded(effect), database)

  const laid = (plan: HeldCheckoutPlan, copyRoot: string) =>
    plan
      .lay(copyRoot)
      .pipe(
        Effect.mapError(
          (cause) =>
            new FolderEditCopyFailed({ message: cause.message, cause }),
        ),
      )

  const freshCopy = (input: {
    readonly holder: string
    readonly request: HolderCopyRequest
  }) =>
    Effect.gen(function* () {
      const copyId = `${COPY_ID_PREFIX}${yield* crypto.randomUUIDv4}`
      const target = input.request.target
      const held = { taskId: input.holder, folderId: input.request.folderId }
      const leftOut = yield* leftOutFrom(input.request.leftOut ?? [], null)
      const start = yield* editCopies.heldStart({ ...held, leftOut })
      if (start !== null)
        yield* editCopies.heldPlan({ ...held, leftOut, base: start })
      const copy = yield* editCopies
        .make({
          ...held,
          target,
          place: input.request.place,
          leftOut,
          ...(start === null ? {} : { version: start }),
          startAt: input.request.start?.version,
        })
        .pipe(
          Effect.provideService(
            TurnKeptForPublish,
            yield* turnKeptUntilPublished(target),
          ),
        )
      const plan = yield* editCopies.heldPlan({
        ...held,
        leftOut: copy.leftOut,
        base: copy.base,
      })
      if (plan !== null) yield* laid(plan, copy.path)
      const at = yield* nowIso
      yield* together(
        insertCopy({
          copyId,
          taskId: input.holder,
          folderId: input.request.folderId,
          attemptId: null,
          computerId: editCopies.computerId,
          path: copy.path,
          base:
            copy.leftOut.length === 0
              ? { version: copy.base, provider: copy.baseVersion }
              : {
                  version: copy.base,
                  provider: copy.baseVersion,
                  leftOut: copy.leftOut,
                },
          startedFrom: input.request.start?.startedFrom,
          at,
        }).pipe(Effect.andThen(plan?.letGo ?? Effect.void)),
      )
      if (plan !== null) yield* plan.cleared
      return {
        copyId,
        path: copy.path,
        baseVersion: copy.baseVersion,
        leftOut: copy.leftOut,
        broughtIn: [],
        leftBehind: null,
        prewarmed: copy.prewarmed,
      }
    })

  const widened = (given: EditCopy, request: HolderCopyRequest) =>
    Effect.gen(function* () {
      if (
        request.start !== undefined &&
        !sameStart(startOf(given), request.start.startedFrom)
      )
        return yield* new CheckoutRefused({
          folderId: request.folderId,
          folders: [],
          message: startKept(given),
        })
      const aside = yield* recorded(
        heldAsideOfCopy({ heldAside: editCopies.heldAside, copy: given }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(Crypto.Crypto, crypto),
        ),
      )
      if (aside.why !== null)
        return yield* new CheckoutRefused({
          folderId: request.folderId,
          folders: [],
          message: `${aside.why}, so nothing was checked out; check out again in a moment, and Outer tries once more.`,
        })
      const held = aside.copy
      const leftOut = held.base.leftOut ?? []
      const none: ReadonlyArray<string> = []
      const same = {
        copyId: held.copyId,
        path: held.path,
        baseVersion: held.base.provider,
        leftOut,
        broughtIn: none,
        leftBehind: aside.leftBehind,
      }
      if (request.leftOut === undefined) return same
      const wanted = yield* leftOutFrom(request.leftOut, leftOut)
      const asked =
        request.agree === true
          ? [
              ...new Set([
                ...wanted.filter((folderPath) =>
                  leftOut.some((kept) => inFolder(folderPath, kept)),
                ),
                ...leftOut.filter((kept) =>
                  wanted.some((folderPath) => inFolder(kept, folderPath)),
                ),
              ]),
            ]
          : wanted
      const narrower = asked.filter(
        (folderPath) => !leftOut.some((kept) => inFolder(folderPath, kept)),
      )
      if (narrower.length > 0)
        return yield* new CheckoutRefused({
          folderId: request.folderId,
          folders: narrower,
          message: `${narrower.join(", ")} ${narrower.length === 1 ? "is" : "are"} not left out of your working copy now, and a later checkout only brings folders in, so nothing was left out.`,
        })
      const stillOut = leftOut.filter((kept) =>
        asked.some((folderPath) => inFolder(kept, folderPath)),
      )
      const broughtIn = leftOut.filter((kept) => !stillOut.includes(kept))
      const narrowed = asked.filter((folderPath) =>
        leftOut.some(
          (kept) => inFolder(folderPath, kept) && folderPath !== kept,
        ),
      )
      if (broughtIn.length === 0 && narrowed.length === 0) return same
      const nextLeftOut = [
        ...stillOut,
        ...narrowed.filter((folderPath) => !stillOut.includes(folderPath)),
      ].sort()
      const filled = leftOut
        .filter((kept) => !nextLeftOut.includes(kept))
        .sort()
      for (const folderPath of [
        ...filled,
        ...nextLeftOut.filter((kept) => !leftOut.includes(kept)),
      ]) {
        const parts = folderPath.split("/")
        for (let depth = 1; depth <= parts.length; depth++) {
          const linked = yield* fileSystem
            .readLink(path.join(held.path, ...parts.slice(0, depth)))
            .pipe(Effect.option)
          if (Option.isSome(linked))
            return yield* new CheckoutRefused({
              folderId: request.folderId,
              folders: [folderPath],
              message: `${parts.slice(0, depth).join("/")} is a symbolic link in your working copy, so ${folderPath} was neither brought in nor left out and nothing was changed; make ${parts.slice(0, depth).join("/")} a folder again first.`,
            })
        }
      }
      const plan = yield* editCopies.heldPlan({
        taskId: held.taskId,
        folderId: held.folderId,
        leftOut: nextLeftOut,
        base: held.base.version,
      })
      yield* editCopies.widen({
        taskId: held.taskId,
        copyId: held.copyId,
        folderId: held.folderId,
        path: held.path,
        base: held.base.version,
        baseVersion: held.base.provider,
        folders: filled,
        leftOut: nextLeftOut,
      })
      const heldAside = editCopies.heldAside
      yield* Effect.forEach(
        nextLeftOut.filter((folderPath) => !leftOut.includes(folderPath)),
        (folderPath) =>
          removeFromCopy({
            heldAside,
            copyRoot: held.path,
            taskFolder: editCopies.taskFolder,
            copyId: held.copyId,
            folder: folderPath,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(Crypto.Crypto, crypto),
            Effect.catchTag("CopyTreeRefused", (cause) =>
              Effect.fail(
                new CheckoutRefused({
                  folderId: request.folderId,
                  folders: [cause.folder],
                  message: cause.message,
                }),
              ),
            ),
          ),
        { discard: true },
      )
      if (plan !== null) yield* laid(plan, held.path)
      yield* together(
        recorded(
          recordCopyLeftOut({
            copyId: held.copyId,
            base: { ...held.base, leftOut: nextLeftOut },
          }),
        ).pipe(Effect.andThen(plan?.letGo ?? Effect.void)),
      )
      if (plan !== null) yield* plan.cleared
      return { ...same, leftOut: nextLeftOut, broughtIn: filled }
    })

  const copyFor = (request: HolderCopyRequest) =>
    Effect.gen(function* () {
      const holder = yield* editCopies.holder(request.taskId)
      return yield* oneAtATime(
        [holder.taskId, request.folderId].join("\u0000"),
        Effect.gen(function* () {
          const held = yield* recorded(
            liveCopy({
              taskId: holder.taskId,
              folderId: request.folderId,
              attemptId: null,
            }),
          )
          const { copy, prewarmed } =
            held === null
              ? yield* freshCopy({ holder: holder.taskId, request }).pipe(
                  Effect.map((fresh) => ({
                    copy: fresh,
                    prewarmed: fresh.prewarmed,
                  })),
                  Effect.scoped,
                )
              : { copy: yield* widened(held, request), prewarmed: undefined }
          const answer: FirstEditAnswer = {
            path: copy.path,
            copyId: copy.copyId,
            editCopy: copy.path,
            baseVersion: copy.baseVersion,
            made: held === null,
            leftOut: copy.leftOut,
            broughtIn: copy.broughtIn,
            leftBehind: copy.leftBehind,
            ...(prewarmed === undefined ? {} : { prewarmed }),
          }
          return answer
        }),
      )
    })

  const firstEdit = (request: FirstEditRequest) =>
    Effect.gen(function* () {
      const refused = (reason: FirstEditRefused["reason"], message: string) =>
        new FirstEditRefused({
          reason,
          attemptId: request.attemptId,
          folderId: request.folderId,
          message,
        })
      const attempt = yield* recorded(readAttempt(request.attemptId))
      const grant =
        Option.isNone(attempt) || attempt.value.outcome !== null
          ? Option.none()
          : yield* recorded(readGrant(attempt.value.attemptId))
      if (Option.isNone(grant) || Option.isNone(attempt))
        return yield* refused(
          "attempt_ended",
          `Attempt ${request.attemptId} has ended, so it can edit nothing.`,
        )
      if (
        !grant.value.folders.some(
          (folder) =>
            folder.folderId === request.folderId && folder.mode === "edit",
        )
      )
        return yield* refused(
          "not_granted",
          `This Task may read Folder ${request.folderId} but not edit it.`,
        )
      return yield* copyFor({
        taskId: attempt.value.taskId,
        folderId: request.folderId,
        target: request.target,
        place: request.place,
        leftOut: request.leftOut,
        start: request.start,
      })
    }).pipe(Effect.withSpan("copy_on_edit.first_edit"))

  return CopyOnEdit.of({ firstEdit, copyFor })
})
