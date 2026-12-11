import { latestTaskPlaceBinding } from "#outer/place/repository"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import type {
  TaskBranchCarried,
  TaskCopyCarried,
} from "@outer/gate/contracts/harness-session-peer"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
} from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { readJson, writeAtomically } from "#outer/fleet/carry-files"
import {
  folderNamesOf,
  keepTakenUpNote,
  type KindChangedPath,
} from "#outer/fleet/carry-left-behind"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  branchesTakenUp,
  carriedTaskCopiesOf,
  recordBranchesTakenUp,
  storeAddress,
  versionsOfBranch,
} from "#outer/fleet/task-branch-carry"
import {
  insertCopy,
  liveCopiesOf,
  liveCopy,
  recordSealed,
  retireCopies,
} from "#outer/folders/copy-on-edit/copies"
import { processCopyOnEditLocks } from "#outer/folders/copy-on-edit/first-edit"
import { layKeptCopy } from "#outer/folders/copy-on-edit/kept-copy"
import { TASK_TEMPORARY } from "#outer/folders/copy-on-edit/task-folder"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { heldBasesOf } from "#outer/folders/task-version-changes"
import {
  arrivalsOf,
  insertArrival,
  removeArrivals,
} from "#outer/folders/branches/arrivals"
import type { TaskBranchSealed } from "#outer/folders/service/branches"
import { holderOf } from "#outer/task/invocation/runtime/runner-folder-edit"
import { TaskQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"

const TAKE_UP_WITHIN = Duration.seconds(15)
const HELD_COPY_PREFIX = "held:"
const KEPT_COPIES = "kept-copies"

const takingUpCopies = makeKeyedPermits()

type BranchLeft = {
  readonly copy: TaskCopyCarried
  readonly branch: TaskBranchCarried
}

type BranchesLeft = {
  readonly branches: ReadonlyArray<BranchLeft>
  readonly fromComputerId: string
  readonly attemptId: string | null
  readonly leftBehind: ReadonlyArray<string>
  readonly session: boolean
}

type BranchTakenUp =
  | { readonly kind: "unbound" | "left" | "kept_as_it_was" | "taken" }
  | {
      readonly kind: "merged"
      readonly sideBySide: ReadonlyArray<string>
      readonly kindChanged: ReadonlyArray<KindChangedPath>
    }

const KeptCopySchema = Schema.fromJsonString(
  Schema.Struct({
    at: Schema.String,
    hereVersionId: Schema.String,
    originVersionId: Schema.String,
    changedHere: Schema.Array(Schema.String),
  }),
)
const encodeKeptCopy = Schema.encodeEffect(KeptCopySchema)

const LeftOutDetailsSchema = Schema.Struct({
  leftOut: Schema.Array(Schema.String),
})
const decodeLeftOutDetails = Schema.decodeUnknownOption(LeftOutDetailsSchema)

const newestSealedAttempt = (taskId: string) =>
  Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTask(taskId)
    if (Option.isNone(task)) return Option.none()
    for (const attempt of task.value.attempts.toReversed()) {
      const copies = attempt.settlement?.copies ?? []
      const [copy] = copies
      if (copy !== undefined)
        return Option.some({
          attemptId: attempt.execution.attemptRef.attemptId,
          computerId: copy.computerId,
          copies,
        })
      if (attempt.settlement?.terminalOutcome?.kind === "succeeded")
        return Option.none()
    }
    return Option.none()
  })

const pairedNow = Effect.gen(function* () {
  const pairs = yield* Effect.serviceOption(OuterComputerPairingRepository)
  return Option.isNone(pairs)
    ? []
    : yield* pairs.value.listActivePairedComputers()
})

const branchesLeftElsewhere = (taskId: string) =>
  Effect.gen(function* () {
    const none = Option.none<BranchesLeft>()
    if ((yield* pairedNow).length === 0) return none
    const holder = yield* holderOf(yield* TaskQueryService, taskId)
    if (holder.taskId !== taskId || holder.readOnly) return none
    const identity = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(identity)) return none
    const here = (yield* identity.value.current()).computerId
    const newest = yield* newestSealedAttempt(taskId)
    if (Option.isNone(newest) || newest.value.computerId === here) return none
    const taken = yield* branchesTakenUp(taskId)
    if (taken.attemptId === newest.value.attemptId) return none
    const runtime = yield* SpaceFolderRuntimeService
    const branches = yield* Effect.forEach(newest.value.copies, (copy) =>
      Effect.gen(function* () {
        const kind = copy.copyId.startsWith(HELD_COPY_PREFIX) ? "held" : "copy"
        const carried = (
          branch: TaskBranchCarried,
          leftOut: ReadonlyArray<string>,
        ): BranchLeft => ({
          copy: {
            folderId: copy.folderId,
            entries: [],
            ...(leftOut.length === 0 ? {} : { leftOut }),
            branch,
          },
          branch,
        })
        const sealedVersionId = copy.sealedVersionId
        if (sealedVersionId === null)
          return carried({ kind, baseVersionId: copy.baseVersionId }, [])
        const leftOut = yield* runtime
          .branchVersion(copy.folderId, sealedVersionId)
          .pipe(
            Effect.map((sealed) =>
              Option.match(
                decodeLeftOutDetails(sealed.ref.providerAttestation.details),
                { onNone: () => [], onSome: (details) => details.leftOut },
              ),
            ),
            Effect.orElseSucceed((): ReadonlyArray<string> => []),
          )
        const merged = yield* runtime
          .branchMergedAs({
            taskId,
            folderId: copy.folderId,
            sealedVersionId,
          })
          .pipe(Effect.orElseSucceed(() => null))
        return carried(
          merged === null
            ? { kind, baseVersionId: copy.baseVersionId, sealedVersionId }
            : { kind, baseVersionId: merged },
          kind === "held" ? [] : leftOut,
        )
      }),
    )
    return Option.some<BranchesLeft>({
      branches,
      fromComputerId: newest.value.computerId,
      attemptId: newest.value.attemptId,
      leftBehind: [],
      session: true,
    })
  })

const branchesLeft = (taskId: string) =>
  Effect.gen(function* () {
    const carried = yield* carriedTaskCopiesOf(taskId)
    if (Option.isNone(carried)) return yield* branchesLeftElsewhere(taskId)
    const newest = yield* newestSealedAttempt(taskId)
    const unread = yield* folderNamesOf(
      carried.value.copies
        .filter((copy) => copy.branch === undefined)
        .map((copy) => copy.folderId),
    )
    return Option.some<BranchesLeft>({
      branches: carried.value.copies.flatMap((copy) =>
        copy.branch === undefined ? [] : [{ copy, branch: copy.branch }],
      ),
      fromComputerId: carried.value.fromComputerId,
      attemptId: Option.match(newest, {
        onNone: () => null,
        onSome: (attempt) => attempt.attemptId,
      }),
      leftBehind: [...(carried.value.leftBehind ?? []), ...unread.values()],
      session: carried.value.session ?? false,
    })
  })

const holderFolder = (input: {
  readonly taskId: string
  readonly folderId: string
}) =>
  Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const holder = yield* holderOf(queries, input.taskId)
    if (holder.readOnly) return Option.none()
    const owner = yield* queries.getTaskOwnerBinding(holder.taskId)
    const task = yield* queries.getTask(holder.taskId)
    const binding = Option.isNone(task)
      ? undefined
      : task.value.folderBindings.bindings.find(
          (candidate) =>
            candidate.kind === "workspace" &&
            candidate.status === "active" &&
            candidate.folderId === input.folderId,
        )
    if (
      owner === null ||
      binding === undefined ||
      binding.kind !== "workspace" ||
      binding.access !== "read_write"
    )
      return Option.none()
    const folderPath = yield* (yield* SpaceFolderRuntimeService).taskFolder(
      holder.taskId,
    )
    return Option.some({
      holderTaskId: holder.taskId,
      actor: owner.ownerPrincipal,
      computerId: folderPath.computerId,
      taskFolder: folderPath.folder,
      privateFolder: folderPath.privateFolder,
      target: folderPath.link(binding.folderName),
    })
  })

type HolderFolder = Option.Option.Value<
  Effect.Success<ReturnType<typeof holderFolder>>
>

const keptSide = (input: {
  readonly holder: HolderFolder
  readonly folderId: string
  readonly branch: TaskBranchCarried
  readonly sealedHere: ReadonlyArray<TaskBranchSealed>
  readonly sealedBefore: string | null
  readonly hereLabel: string
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const runtime = yield* SpaceFolderRuntimeService
    const { holder, folderId } = input
    const aside = path.join(
      holder.privateFolder,
      KEPT_COPIES,
      encodeURIComponent(folderId),
    )
    const record = `${aside}.json`
    const kept = yield* liveCopy({
      taskId: holder.holderTaskId,
      folderId,
      attemptId: null,
    })
    const started = yield* readJson(record, KeptCopySchema)
    if (Option.isSome(started) && (yield* fileSystem.exists(aside))) {
      if (kept !== null && kept.createdAt < started.value.at)
        yield* retireCopies({
          where: { kind: "copies", copyIds: [kept.copyId] },
          at: started.value.at,
        })
      return { kind: "aside" as const, aside, record, ...started.value }
    }
    if (kept === null) return { kind: "none" as const }
    const sealed = input.sealedHere.find(
      (branch) => branch.copy.copyId === kept.copyId,
    )
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const retired = retireCopies({
      where: { kind: "copies", copyIds: [kept.copyId] },
      at,
    })
    if (sealed === undefined || sealed.kind === "unsealed") {
      const temporary = path.join(holder.taskFolder, TASK_TEMPORARY)
      const named = `${path.basename(kept.path)}.kept-${input.hereLabel}`
      let name = named
      for (
        let count = 2;
        yield* fileSystem.exists(path.join(temporary, name));
        count += 1
      )
        name = `${named}-${count}`
      yield* fileSystem.makeDirectory(temporary, { recursive: true })
      yield* fileSystem.rename(kept.path, path.join(temporary, name))
      yield* retired
      return { kind: "unsealed" as const, beside: `${TASK_TEMPORARY}/${name}` }
    }
    const base = kept.base.version.versionId
    if (
      input.branch.baseVersionId === base &&
      (input.branch.sealedVersionId ?? null) === sealed.sealedVersionId
    )
      return { kind: "same" as const }
    const hereVersionId = sealed.sealedVersionId ?? base
    const known = new Set([hereVersionId, input.sealedBefore, base])
    const originVersionId =
      (input.branch.takenUpFrom ?? [])
        .toReversed()
        .find((versionId) => known.has(versionId)) ?? base
    const changedHere = yield* runtime.changedBetween({
      folderId,
      before: originVersionId,
      after: hereVersionId,
    })
    const side = { at, hereVersionId, originVersionId, changedHere }
    yield* writeAtomically(record, yield* encodeKeptCopy(side))
    yield* fileSystem.rename(kept.path, aside)
    yield* retired
    return { kind: "aside" as const, aside, record, ...side }
  })

const copyMadeAgain = (input: {
  readonly holder: HolderFolder
  readonly left: BranchLeft
}) =>
  Effect.gen(function* () {
    const runtime = yield* SpaceFolderRuntimeService
    const { holder, left } = input
    const { folderId } = left.copy
    const current = yield* liveCopy({
      taskId: holder.holderTaskId,
      folderId,
      attemptId: null,
    })
    const noBase: ReadonlyArray<string> = []
    if (current !== null)
      return { copyId: current.copyId, path: current.path, fromBase: noBase }
    const place = yield* latestTaskPlaceBinding(holder.holderTaskId)
    const made = yield* runtime.taskBranchCopy(holder.actor, {
      taskId: holder.holderTaskId,
      folderId,
      target: holder.target,
      baseVersionId: left.branch.baseVersionId,
      sealedVersionId: left.branch.sealedVersionId ?? null,
      leftOut: left.copy.leftOut ?? [],
      place: Option.getOrNull(place),
    })
    const copyId = `copy:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
    const base = { version: made.base, provider: made.baseVersion }
    yield* insertCopy({
      copyId,
      taskId: holder.holderTaskId,
      folderId,
      attemptId: null,
      computerId: holder.computerId,
      path: made.path,
      base:
        made.leftOut.length === 0 ? base : { ...base, leftOut: made.leftOut },
      at:
        made.copiedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    return { copyId, path: made.path, fromBase: made.prewarmed?.paths ?? [] }
  })

const accountFilesBack = (input: {
  readonly holder: HolderFolder
  readonly left: BranchLeft
  readonly copyPath: string
}) =>
  Effect.gen(function* () {
    const { copy } = input.left
    if (copy.entries.length === 0) return
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const account = path.join(input.copyPath, ACCOUNT_COPY_DIRECTORY)
    const held = (yield* fileSystem.exists(account))
      ? yield* fileSystem.readDirectory(account, { recursive: true })
      : []
    const wanted = new Set(copy.entries.map((entry) => entry.path))
    const removed = yield* Effect.filter(
      held.map((name) => `${ACCOUNT_COPY_DIRECTORY}/${name}`),
      (relative) =>
        wanted.has(relative)
          ? Effect.succeed(false)
          : fileSystem
              .stat(path.join(input.copyPath, relative))
              .pipe(Effect.map((info) => info.type === "File")),
    )
    yield* (yield* SpaceFolderRuntimeService).copyBackFromPlace({
      taskId: input.holder.holderTaskId,
      folderId: copy.folderId,
      changes: {
        removed,
        changed: copy.entries.flatMap((entry) =>
          entry.kind === "file" &&
          entry.path.startsWith(`${ACCOUNT_COPY_DIRECTORY}/`)
            ? [{ ...entry, contentDigest: storeAddress(entry.contentDigest) }]
            : [],
        ),
      },
    })
  })

const heldBasesArrive = (input: {
  readonly left: BranchLeft
  readonly pairId: string | null
}) =>
  Effect.gen(function* () {
    const sealedVersionId = input.left.branch.sealedVersionId
    if (sealedVersionId === undefined) return
    const runtime = yield* SpaceFolderRuntimeService
    const { folderId } = input.left.copy
    const sealed = yield* runtime.branchVersion(folderId, sealedVersionId)
    const bases = heldBasesOf(sealed.ref)
      .map((held) => held.versionId)
      .filter((versionId) => versionId !== input.left.branch.baseVersionId)
    if (bases.length === 0) return
    const arrived = yield* runtime.versionsArrive({
      folderId,
      versionIds: [...new Set(bases)],
      preferPairId: input.pairId,
      within: TAKE_UP_WITHIN,
    })
    if (!arrived)
      yield* Effect.logInfo(
        "Versions some of a Task's changes without a checkout were based on have not reached this computer yet; its next merge brings them.",
        { folderId, bases },
      )
  })

const heldChangesTakenUp = (input: {
  readonly holder: HolderFolder
  readonly left: BranchLeft
  readonly checkedOut: { readonly leftOut: ReadonlyArray<string> } | null
}) =>
  Effect.gen(function* () {
    const sealedVersionId = input.left.branch.sealedVersionId
    if (
      sealedVersionId === undefined ||
      (input.checkedOut !== null && input.checkedOut.leftOut.length === 0)
    )
      return
    const taken = yield* (yield* SpaceFolderRuntimeService).takeUpHeldChanges({
      taskId: input.holder.holderTaskId,
      folderId: input.left.copy.folderId,
      baseVersionId: input.left.branch.baseVersionId,
      sealedVersionId,
      checkedOut: input.checkedOut,
    })
    if (taken.length > 0)
      yield* Effect.logInfo(
        "This computer took up what a Task wrote without a checkout on another computer, so its reads and merges here see it.",
        {
          taskId: input.holder.holderTaskId,
          folderId: input.left.copy.folderId,
          paths: taken.length,
        },
      )
  })

const takeUpBranch = (input: {
  readonly taskId: string
  readonly left: BranchLeft
  readonly pairId: string | null
  readonly hereLabel: string
}) =>
  Effect.gen(function* () {
    const { left } = input
    const { folderId } = left.copy
    const asked = yield* holderFolder({ taskId: input.taskId, folderId })
    if (Option.isNone(asked)) return { kind: "unbound" } satisfies BranchTakenUp
    const holder = asked.value
    const runtime = yield* SpaceFolderRuntimeService
    const before = (yield* liveCopiesOf(holder.holderTaskId)).find(
      (copy) => copy.folderId === folderId && copy.scope === "task",
    )
    const arrived = yield* runtime.versionsArrive({
      folderId,
      versionIds: versionsOfBranch(left.branch),
      preferPairId: input.pairId,
      within: TAKE_UP_WITHIN,
    })
    if (!arrived)
      return {
        kind: before === undefined ? "left" : "kept_as_it_was",
      } satisfies BranchTakenUp
    yield* heldBasesArrive({ left, pairId: input.pairId })
    const brought = new Set(
      (left.branch.arrivals ?? []).map((arrival) => arrival.arrivalId),
    )
    yield* removeArrivals(
      (yield* arrivalsOf({ parentTaskId: holder.holderTaskId, folderId }))
        .map((arrival) => arrival.arrivalId)
        .filter((arrivalId) => !brought.has(arrivalId)),
    )
    yield* Effect.forEach(
      left.branch.arrivals ?? [],
      (arrival) =>
        insertArrival({
          ...arrival,
          parentTaskId: holder.holderTaskId,
          folderId,
        }),
      { discard: true },
    )
    yield* runtime.letGoOfHeldChanges({
      taskId: holder.holderTaskId,
      folderId,
    })
    if (left.branch.kind === "held") {
      yield* heldChangesTakenUp({ holder, left, checkedOut: null })
      return { kind: "taken" } satisfies BranchTakenUp
    }
    const sealedHere =
      before === undefined
        ? []
        : yield* runtime.sealTaskBranches({ taskId: holder.holderTaskId })
    const services = yield* Effect.context<
      | SpaceFolderRuntimeService
      | SqliteGatewayDatabase
      | FileSystem.FileSystem
      | Path.Path
      | Crypto.Crypto
    >()
    return yield* processCopyOnEditLocks
      .oneAtATime(
        [holder.holderTaskId, folderId].join("\u0000"),
        Effect.scoped(
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem
            const kept = yield* keptSide({
              holder,
              folderId,
              branch: left.branch,
              sealedHere,
              sealedBefore: before?.sealedVersionId ?? null,
              hereLabel: input.hereLabel,
            })
            if (kept.kind === "same")
              return { kind: "taken" } satisfies BranchTakenUp
            const made = yield* copyMadeAgain({ holder, left })
            yield* accountFilesBack({ holder, left, copyPath: made.path })
            const asSealed = recordSealed({
              copyId: made.copyId,
              sealedVersionId: left.branch.sealedVersionId ?? null,
              at: new Date(yield* Clock.currentTimeMillis).toISOString(),
            })
            if (kept.kind === "none") {
              yield* asSealed
              return { kind: "taken" } satisfies BranchTakenUp
            }
            if (kept.kind === "unsealed")
              return {
                kind: "merged",
                sideBySide: [kept.beside],
                kindChanged: [],
              } satisfies BranchTakenUp
            const decodedFolderId =
              yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(folderId)
            const treeOf = (versionId: string) =>
              runtime.branchVersion(folderId, versionId).pipe(
                Effect.flatMap((version) =>
                  runtime.folderVersionTree(holder.actor, {
                    folderId: decodedFolderId,
                    versionId: version.ref.versionId,
                  }),
                ),
                Effect.flatMap(fileSystem.realPath),
              )
            const laid = yield* layKeptCopy({
              kept: kept.aside,
              keptTree: yield* treeOf(kept.hereVersionId),
              copy: made.path,
              origin: yield* treeOf(kept.originVersionId),
              changedHere: kept.changedHere,
              leftOut: left.copy.leftOut ?? [],
              fromBase: made.fromBase,
              hereLabel: input.hereLabel,
            })
            yield* fileSystem.remove(kept.aside, {
              recursive: true,
              force: true,
            })
            yield* fileSystem.remove(kept.record, { force: true })
            if (
              laid.taken.length === 0 &&
              laid.sideBySide.length === 0 &&
              laid.kindChanged.length === 0
            ) {
              yield* asSealed
              return { kind: "taken" } satisfies BranchTakenUp
            }
            return {
              kind: "merged",
              sideBySide: laid.sideBySide,
              kindChanged: laid.kindChanged,
            } satisfies BranchTakenUp
          }),
        ).pipe(Effect.provide(services)),
      )
      .pipe(
        Effect.tap(() =>
          heldChangesTakenUp({
            holder,
            left,
            checkedOut: { leftOut: left.copy.leftOut ?? [] },
          }),
        ),
        Effect.tap(() =>
          runtime.editCopyMade({ taskId: holder.holderTaskId, folderId }),
        ),
      )
  })

const staleHeldChangesLetGo = (input: {
  readonly taskId: string
  readonly taken: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const identity = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(identity)) return
    const here = (yield* identity.value.current()).computerId
    const runtime = yield* SpaceFolderRuntimeService
    const stale = (yield* runtime.heldFiles(input.taskId)).filter(
      (branch) =>
        branch.computerId === here && !input.taken.includes(branch.folderId),
    )
    for (const branch of stale) {
      yield* runtime.letGoOfHeldChanges({
        taskId: input.taskId,
        folderId: branch.folderId,
      })
      yield* Effect.logInfo(
        "What a Task wrote without a checkout on this computer before it moved away is let go: the branch it came back with holds its changes.",
        {
          taskId: input.taskId,
          folderId: branch.folderId,
          paths: branch.paths.length,
        },
      )
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "What a Task wrote without a checkout on this computer before it moved away could not be let go.",
        { taskId: input.taskId, cause },
      ),
    ),
  )

const hereLabelOf = Effect.gen(function* () {
  const identity = yield* Effect.serviceOption(LocalComputerIdentity)
  const name = Option.isNone(identity)
    ? undefined
    : yield* identity.value.named().pipe(
        Effect.map((named) => named.name),
        Effect.orElseSucceed(() => undefined),
      )
  return (name ?? "this-computer").replace(/[^A-Za-z0-9.-]+/gu, "-")
})

export function takeUpCarriedTaskCopies(taskId: string) {
  return takingUpCopies.withPermit(
    taskId,
    Effect.gen(function* () {
      const left = yield* branchesLeft(taskId)
      if (Option.isNone(left)) return
      const { branches, fromComputerId, leftBehind } = left.value
      const pair = (yield* pairedNow).find(
        (each) => each.peer.computerId === fromComputerId,
      )
      const fromComputer =
        pair?.peer.displayName ?? "the computer it ran on before"
      const hereLabel = yield* hereLabelOf
      const taken = yield* Effect.forEach(branches, (branch) =>
        takeUpBranch({
          taskId,
          left: branch,
          pairId: pair?.pairId ?? null,
          hereLabel,
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "A Task's branch another computer left could not be taken up here.",
              { taskId, folderId: branch.copy.folderId, cause },
            ).pipe(Effect.as<BranchTakenUp>({ kind: "left" })),
          ),
          Effect.map((outcome) => ({ branch, outcome })),
        ),
      )
      yield* staleHeldChangesLetGo({
        taskId,
        taken: branches.map((branch) => branch.copy.folderId),
      })
      const foldersWhere = (kind: BranchTakenUp["kind"]) =>
        taken.flatMap(({ branch, outcome }) =>
          outcome.kind === kind ? [branch.copy.folderId] : [],
        )
      const names = yield* folderNamesOf(
        branches.map((branch) => branch.copy.folderId),
      )
      const named = (folderIds: ReadonlyArray<string>) =>
        folderIds.map((folderId) => names.get(folderId) ?? folderId)
      const merged = taken.flatMap(({ outcome }) =>
        outcome.kind === "merged" ? [outcome] : [],
      )
      yield* keepTakenUpNote({
        taskId,
        fromComputer,
        leftBehind: [...leftBehind, ...named(foldersWhere("left"))],
        session: left.value.session,
        keptAsItWas: named(foldersWhere("kept_as_it_was")),
        merged: {
          folders: named(foldersWhere("merged")),
          sideBySide: merged.flatMap((outcome) => outcome.sideBySide),
          kindChanged: merged.flatMap((outcome) => outcome.kindChanged),
        },
      })
      yield* recordBranchesTakenUp({
        taskId,
        attemptId: left.value.attemptId,
        branches: taken.flatMap(({ branch, outcome }) =>
          outcome.kind === "taken" || outcome.kind === "merged"
            ? [{ folderId: branch.copy.folderId, branch: branch.branch }]
            : [],
        ),
      })
      yield* Effect.logInfo(
        "This computer took up the Task's branches another computer left, so the Task works here on the files it had there.",
        {
          taskId,
          from: fromComputerId,
          taken: taken.map(({ branch, outcome }) => ({
            folderId: branch.copy.folderId,
            branch: branch.branch,
            outcome: outcome.kind,
          })),
        },
      )
    }).pipe(
      Effect.provide(BunFileSystem.layer),
      Effect.provide(BunPath.layer),
      Effect.provide(NodeCrypto.layer),
      Effect.withSpan("task.branches.take_up"),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The Task's branches another computer left could not be taken up; the Task works here on the files this computer holds.",
              { taskId, cause },
            ),
      ),
    ),
  )
}
