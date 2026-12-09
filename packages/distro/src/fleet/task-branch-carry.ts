import { ACCOUNT_COPY_DIRECTORY } from "@outer/gate/contracts/account-settings"
import {
  TASK_BRANCH_MAX_ARRIVALS,
  TASK_BRANCH_MAX_MOVES,
  TASK_COPY_CARRIED_MAX_COPIES,
  type TaskBranchCarried,
  type TaskCopyCarried,
  type TaskCopyCarriedEntry,
  TaskCopyCarriedSchema,
} from "@outer/gate/contracts/harness-session-peer"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import {
  type FolderContentError,
  FolderContentService,
} from "@outer/services/folder-content"
import {
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  type Types,
} from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  carryFileOf,
  readJson,
  writeAtomically,
} from "#outer/fleet/carry-files"
import { platform } from "#outer/fleet/harness-carry-platform"
import { digestOfFile, readRange } from "#outer/task/carry/carry-stream"
import type { EditCopy } from "#outer/folders/copy-on-edit/copies"
import { arrivalsOf } from "#outer/folders/branches/arrivals"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SpaceFolderRuntimeService } from "#outer/folders/service"

const CARRIED_COPIES_FILE = "carried-copies.json"
const TAKEN_UP_FILE = "taken-up-branches.json"
const ACCOUNT_ENTRIES_MAX = 256
const VERSIONS_ARRIVE_WITHIN = Duration.seconds(12)
const VERSIONS_ARRIVE_AT_ONCE = 4

const CarriedCopiesSchema = Schema.fromJsonString(
  Schema.Struct({
    copies: Schema.Array(TaskCopyCarriedSchema),
    fromComputerId: Schema.String,
    leftBehind: Schema.optionalKey(Schema.Array(Schema.String)),
    session: Schema.optionalKey(Schema.Boolean),
  }),
)
type CarriedCopies = typeof CarriedCopiesSchema.Type

const TakenUpSchema = Schema.fromJsonString(
  Schema.Struct({
    attemptId: Schema.NullOr(Schema.String),
    branches: Schema.Array(
      Schema.Struct({
        folderId: Schema.String,
        takenUpFrom: Schema.Array(Schema.String),
      }),
    ),
  }),
)
type TakenUp = typeof TakenUpSchema.Type

export const storeAddress = (contentDigest: string) => `sha256:${contentDigest}`

type CarriedSource = TaskCopyCarriedEntry & {
  readonly read: (
    offset: number,
    length: number,
  ) => Effect.Effect<Uint8Array, PlatformError | FolderContentError>
}

type TaskBranchToCarry = {
  readonly offered: TaskCopyCarried
  readonly sources: ReadonlyArray<CarriedSource>
}

type TaskBranchesToCarry = {
  readonly carried: ReadonlyArray<TaskBranchToCarry>
  readonly staying: ReadonlyArray<{
    readonly folderId: string
    readonly why: string
  }>
}

function entriesIn(root: string, prefix: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<CarriedSource> = []
    if (!(yield* fileSystem.exists(root))) return found
    const folderPaths = [""]
    for (
      let folder = folderPaths.pop();
      folder !== undefined;
      folder = folderPaths.pop()
    )
      for (const name of (yield* fileSystem.readDirectory(
        path.join(root, folder),
      )).toSorted()) {
        const inside = folder === "" ? name : `${folder}/${name}`
        const full = path.join(root, inside)
        if (Option.isSome(yield* fileSystem.readLink(full).pipe(Effect.option)))
          continue
        const info = yield* fileSystem.stat(full)
        if (info.type === "Directory") folderPaths.push(inside)
        if (info.type !== "File") continue
        const whole = yield* digestOfFile(full)
        found.push({
          kind: "file",
          path: `${prefix}/${inside}`,
          mode: info.mode & 0o7777,
          byteLength: whole.size,
          contentDigest: whole.digest,
          read: (offset, length) =>
            readRange(full, offset, length).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
            ),
        })
        if (found.length > ACCOUNT_ENTRIES_MAX) return found
      }
    return found
  })
}

const carriedText = (entries: ReadonlyArray<CarriedSource>) =>
  entries
    .map((entry) =>
      entry.kind === "file" ? `${entry.path}\u0000${entry.contentDigest}` : "",
    )
    .toSorted()
    .join("\n")

const accountEntriesOf = (copy: EditCopy) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const folders = yield* SpaceFolderRuntimeService
    const base = yield* folders.taskAccountBase({
      taskId: copy.taskId,
      folderId: yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        copy.folderId,
      ),
    })
    const held = yield* entriesIn(
      path.join(copy.path, ACCOUNT_COPY_DIRECTORY),
      ACCOUNT_COPY_DIRECTORY,
    )
    const was = yield* entriesIn(base, ACCOUNT_COPY_DIRECTORY)
    return held.length > ACCOUNT_ENTRIES_MAX ||
      carriedText(held) === carriedText(was)
      ? []
      : held
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "What a Task changed in its copy of its person's account files could not be read for its hand-over, so it stays on this computer.",
        { taskId: copy.taskId, folderId: copy.folderId, cause },
      ).pipe(Effect.as<ReadonlyArray<CarriedSource>>([])),
    ),
  )

const waitingToBeTakenUp = (taskId: string) =>
  Effect.gen(function* () {
    const carried = yield* readJson(
      yield* carryFileOf(taskId, CARRIED_COPIES_FILE),
      CarriedCopiesSchema,
    )
    if (Option.isNone(carried)) return []
    const content = yield* Effect.serviceOption(FolderContentService)
    return carried.value.copies.flatMap((copy): Array<TaskBranchToCarry> => {
      if (copy.branch === undefined) return []
      return [
        {
          offered: copy,
          sources: Option.isNone(content)
            ? []
            : copy.entries.map((entry) => ({
                ...entry,
                read: (offset: number, length: number) =>
                  entry.kind === "file"
                    ? content.value.readChunk({
                        contentDigest: storeAddress(entry.contentDigest),
                        offset,
                        maxBytes: Math.max(1, length),
                      })
                    : Effect.succeed(new Uint8Array()),
              })),
        },
      ]
    })
  })

const takenUpOf = (taskId: string) =>
  Effect.gen(function* () {
    return Option.getOrElse(
      yield* readJson(yield* carryFileOf(taskId, TAKEN_UP_FILE), TakenUpSchema),
      (): TakenUp => ({ attemptId: null, branches: [] }),
    )
  })

export function branchesToCarry(input: { readonly taskId: string }) {
  return Effect.gen(function* () {
    const waiting = yield* waitingToBeTakenUp(input.taskId)
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    if (Option.isNone(folders)) return { carried: waiting, staying: [] }
    const taken = yield* takenUpOf(input.taskId)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const arrivedOn = (folderId: string) =>
      Option.isNone(database)
        ? Effect.succeed([])
        : arrivalsOf({ parentTaskId: input.taskId, folderId }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
            Effect.map((rows) =>
              rows.slice(0, TASK_BRANCH_MAX_ARRIVALS).map((row) => ({
                arrivalId: row.arrivalId,
                childTaskId: row.childTaskId,
                proposalVersionId: row.proposalVersionId,
                baseVersionId: row.baseVersionId,
                versionId: row.versionId,
                createdAt: row.createdAt,
              })),
            ),
            Effect.catch((cause) =>
              Effect.logWarning(
                "The work other Tasks merged into this Task's branch was not read, so it stays on this computer.",
                { taskId: input.taskId, folderId, cause },
              ).pipe(Effect.as([])),
            ),
          )
    const carried: Array<TaskBranchToCarry> = [...waiting]
    const staying: Array<TaskBranchesToCarry["staying"][number]> = []
    for (const branch of yield* folders.value.sealTaskBranches({
      taskId: input.taskId,
    })) {
      const { copy } = branch
      if (carried.some((held) => held.offered.folderId === copy.folderId))
        continue
      if (branch.kind === "unsealed") {
        staying.push({ folderId: copy.folderId, why: branch.why })
        continue
      }
      if (carried.length >= TASK_COPY_CARRIED_MAX_COPIES) {
        staying.push({
          folderId: copy.folderId,
          why: `a hand-over takes at most ${TASK_COPY_CARRIED_MAX_COPIES} copies`,
        })
        continue
      }
      const sources = branch.held
        ? []
        : yield* accountEntriesOf(copy).pipe(
            Effect.provideService(SpaceFolderRuntimeService, folders.value),
          )
      const takenUpFrom =
        taken.branches.find((held) => held.folderId === copy.folderId)
          ?.takenUpFrom ?? []
      const lines: Types.Mutable<TaskBranchCarried> = {
        kind: branch.held ? "held" : "copy",
        baseVersionId: branch.baseVersionId,
      }
      if (branch.sealedVersionId !== null)
        lines.sealedVersionId = branch.sealedVersionId
      if (takenUpFrom.length > 0) lines.takenUpFrom = takenUpFrom
      const arrivals = yield* arrivedOn(copy.folderId)
      if (arrivals.length > 0) lines.arrivals = arrivals
      const leftOut = branch.held ? [] : (copy.base.leftOut ?? [])
      carried.push({
        offered: {
          folderId: copy.folderId,
          entries: sources.map(({ read: _read, ...entry }) => entry),
          ...(leftOut.length === 0 ? {} : { leftOut }),
          branch: lines,
        },
        sources,
      })
    }
    return { carried, staying }
  })
}

export const versionsOfBranch = (branch: TaskBranchCarried) => [
  ...new Set([
    branch.baseVersionId,
    ...(branch.sealedVersionId === undefined ? [] : [branch.sealedVersionId]),
    ...(branch.arrivals ?? []).flatMap((arrival) => [
      arrival.baseVersionId,
      arrival.versionId,
    ]),
  ]),
]

export const branchVersionsArrive = (input: {
  readonly copies: ReadonlyArray<TaskCopyCarried>
  readonly pairId: string | null
}) =>
  Effect.gen(function* () {
    const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    if (Option.isNone(folders)) return new Set<string>()
    const arrived = yield* Effect.forEach(
      input.copies,
      (copy) =>
        copy.branch === undefined
          ? Effect.succeed([])
          : folders.value
              .versionsArrive({
                folderId: copy.folderId,
                versionIds: versionsOfBranch(copy.branch),
                preferPairId: input.pairId,
                within: VERSIONS_ARRIVE_WITHIN,
              })
              .pipe(Effect.map((here) => (here ? [copy.folderId] : []))),
      { concurrency: VERSIONS_ARRIVE_AT_ONCE },
    )
    return new Set(arrived.flat())
  })

export const keepCarriedCopies = (taskId: string, carried: CarriedCopies) =>
  Effect.gen(function* () {
    yield* writeAtomically(
      yield* carryFileOf(taskId, CARRIED_COPIES_FILE),
      JSON.stringify(carried),
    )
  })

export const forgetCarriedCopies = (taskId: string) =>
  Effect.gen(function* () {
    yield* (yield* FileSystem.FileSystem).remove(
      yield* carryFileOf(taskId, CARRIED_COPIES_FILE),
      { force: true },
    )
  })

export function broughtHereSinceLastTurn(taskId: string) {
  return platform(
    Effect.gen(function* () {
      return yield* (yield* FileSystem.FileSystem).exists(
        yield* carryFileOf(taskId, CARRIED_COPIES_FILE),
      )
    }),
  ).pipe(Effect.orElseSucceed(() => false))
}

export function carriedTaskCopiesOf(taskId: string) {
  return platform(
    Effect.gen(function* () {
      return yield* readJson(
        yield* carryFileOf(taskId, CARRIED_COPIES_FILE),
        CarriedCopiesSchema,
      )
    }),
  )
}

export function branchesTakenUp(taskId: string) {
  return platform(takenUpOf(taskId))
}

export function recordBranchesTakenUp(input: {
  readonly taskId: string
  readonly attemptId: string | null
  readonly branches: ReadonlyArray<{
    readonly folderId: string
    readonly branch: TaskBranchCarried
  }>
}) {
  return platform(
    Effect.gen(function* () {
      const before = yield* takenUpOf(input.taskId)
      const now = input.branches.map(({ folderId, branch }) => ({
        folderId,
        takenUpFrom: [
          ...(branch.takenUpFrom ?? []),
          branch.sealedVersionId ?? branch.baseVersionId,
        ].slice(-TASK_BRANCH_MAX_MOVES),
      }))
      yield* writeAtomically(
        yield* carryFileOf(input.taskId, TAKEN_UP_FILE),
        JSON.stringify({
          attemptId: input.attemptId ?? before.attemptId,
          branches: [
            ...before.branches.filter(
              (held) => !now.some((next) => next.folderId === held.folderId),
            ),
            ...now,
          ],
        } satisfies TakenUp),
      )
      yield* forgetCarriedCopies(input.taskId)
    }),
  )
}
