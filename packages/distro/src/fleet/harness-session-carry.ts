import {
  carryFolderOf,
  carryFoldersRoot,
  readJson,
  writeAtomically,
} from "#outer/fleet/carry-files"
import {
  branchVersionsArrive,
  keepCarriedCopies,
} from "#outer/fleet/task-branch-carry"
import {
  HARNESS_SESSION_MAX_BYTES,
  HARNESS_SESSION_MAX_FILES,
  HARNESS_SESSION_MAX_VALUES,
  type HarnessSessionHeld as HarnessSessionCarried,
  HarnessSessionHeldSchema,
  type TaskCopyCarried,
} from "@outer/gate/contracts/harness-session-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { count, eq, sql } from "drizzle-orm"
import {
  Clock,
  Effect,
  Exit,
  FileSystem,
  Option,
  Path,
  Schema,
  Semaphore,
} from "effect"
import { platform } from "#outer/fleet/harness-carry-platform"
import {
  attemptInHarnessSession,
  type HarnessSessionHeld,
} from "#outer/execution-core/harness-context"
import { attemptsOfTask } from "#outer/execution-core/rows"
import { executionStoredValues } from "#outer/execution-core/schema"
import { makeStoredValues } from "#outer/execution-core/stored-values"
import { streamPieces } from "#outer/task/carry/carry-stream"

const HeldSchema = Schema.fromJsonString(
  Schema.Struct({
    executorId: Schema.String,
    attempts: Schema.Array(Schema.String),
    excluded: Schema.Array(Schema.String),
  }),
)
const CarriedSchema = Schema.fromJsonString(
  Schema.Struct({
    session: HarnessSessionHeldSchema,
    fromComputerId: Schema.String,
  }),
)
const BROUGHT_FROM_FILE = "copies-brought-from.json"
const BroughtFromSchema = Schema.fromJsonString(
  Schema.Struct({
    from: Schema.Array(
      Schema.Struct({
        computerId: Schema.String,
        attempts: Schema.Array(
          Schema.Struct({
            attemptId: Schema.String,
            carried: Schema.Array(Schema.String),
          }),
        ),
        heldBack: Schema.Array(Schema.String),
      }),
    ),
  }),
)

export function copiesBroughtFrom(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const brought = yield* readJson(
        path.join(yield* carryFolderOf(taskId), BROUGHT_FROM_FILE),
        BroughtFromSchema,
      )
      return Option.match(brought, {
        onNone: () => [],
        onSome: (value) => value.from,
      })
    }),
  ).pipe(Effect.orElseSucceed(() => []))
}

const CarriedCheckoutsSchema = Schema.fromJsonString(
  Schema.Struct({
    checkouts: Schema.Array(Schema.String),
    fromComputerId: Schema.String,
  }),
)

const known = new Map<string, string>()

export function recordHarnessSessionFolder(input: {
  readonly taskId: string
  readonly executorId: string
  readonly processorDir: string
}) {
  const text = JSON.stringify({
    executorId: input.executorId,
    processorDir: input.processorDir,
  })
  if (known.get(input.taskId) === text) return Effect.void
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      yield* writeAtomically(
        path.join(yield* carryFolderOf(input.taskId), "where.json"),
        text,
      )
      known.set(input.taskId, text)
    }),
  )
}

const heldIn = (folderPath: string, executorId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const held = yield* readJson(path.join(folderPath, "held.json"), HeldSchema)
    return Option.isSome(held) && held.value.executorId === executorId
      ? ({
          attempts: new Set(held.value.attempts),
          excluded: new Set(held.value.excluded),
        } satisfies HarnessSessionHeld)
      : undefined
  })

const attemptsHeld = (input: {
  readonly taskId: string
  readonly executorId: string
  readonly computerId: string
  readonly session: HarnessSessionHeld | undefined
}) =>
  attemptsOfTask(input.taskId).pipe(
    Effect.map((attempts) =>
      attempts.flatMap((attempt) =>
        attemptInHarnessSession({
          attempt,
          executorId: input.executorId,
          computerId: input.computerId,
          session: input.session,
        })
          ? [attempt.attemptId]
          : [],
      ),
    ),
  )

const newerHere = (input: {
  readonly taskId: string
  readonly executorId: string
  readonly computerId: string
  readonly session: HarnessSessionHeld | undefined
  readonly offered: ReadonlyArray<string>
}) =>
  attemptsOfTask(input.taskId).pipe(
    Effect.map((attempts) => {
      const order = new Map(
        attempts.map((attempt, index) => [attempt.attemptId, index]),
      )
      const newest = (ids: ReadonlyArray<string>) =>
        Math.max(-1, ...ids.map((id) => order.get(id) ?? -1))
      const ranHere = attempts.flatMap((attempt) =>
        attempt.outcome !== null &&
        attempt.outcome !== "could-not-start" &&
        attemptInHarnessSession({
          attempt,
          executorId: input.executorId,
          computerId: input.computerId,
          session: input.session,
        })
          ? [attempt.attemptId]
          : [],
      )
      return newest(input.offered) < newest(ranHere)
    }),
  )

export function heldSessionIsNewer(input: {
  readonly taskId: string
  readonly executorId: string
  readonly computerId: string
  readonly offered: ReadonlyArray<string>
}) {
  return platform(
    Effect.gen(function* () {
      return yield* newerHere({
        ...input,
        session: yield* heldIn(
          yield* carryFolderOf(input.taskId),
          input.executorId,
        ),
      })
    }),
  ).pipe(Effect.orElseSucceed(() => false))
}

const insideFolder = (relative: string) => {
  if (
    relative.length === 0 ||
    relative.startsWith("/") ||
    relative.includes("\\") ||
    relative.includes("\0")
  )
    return false
  const parts = relative.split("/")
  return (
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    !LEFT_OUT.has(parts[0] ?? "")
  )
}

export const sessionsText = (relative: string) =>
  relative.startsWith("sessions/")

export function sessionHoldsAttempt(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly computerId: string
}) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const folderPath = yield* carryFolderOf(input.taskId)
      const carried = yield* readJson(
        path.join(folderPath, "carried.json"),
        CarriedSchema,
      )
      if (Option.isSome(carried))
        return carried.value.session.attempts.includes(input.attemptId)
      const row = (yield* attemptsOfTask(input.taskId)).find(
        (attempt) => attempt.attemptId === input.attemptId,
      )
      if (row === undefined || row.executorId === null) return false
      return attemptInHarnessSession({
        attempt: row,
        executorId: row.executorId,
        computerId: input.computerId,
        session: yield* heldIn(folderPath, row.executorId),
      })
    }),
  ).pipe(Effect.orElseSucceed(() => false))
}

export function adoptCarriedHarnessSession(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly executorId: string
  readonly processorDir: string
  readonly computerId: string
}) {
  return withCarryLock(
    input.taskId,
    platform(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folderPath = yield* carryFolderOf(input.taskId)
        const carriedFile = path.join(folderPath, "carried.json")
        const carried = yield* readJson(carriedFile, CarriedSchema)
        const held = yield* heldIn(folderPath, input.executorId)
        if (Option.isNone(carried)) return held
        const offer = carried.value.session
        const drop = fileSystem.remove(carriedFile, { force: true }).pipe(
          Effect.andThen(
            fileSystem.remove(path.join(folderPath, "blobs"), {
              recursive: true,
              force: true,
            }),
          ),
        )
        if (offer.executorId !== input.executorId) {
          yield* drop
          return held
        }
        if (
          yield* newerHere({
            taskId: input.taskId,
            executorId: input.executorId,
            computerId: input.computerId,
            session: held,
            offered: offer.attempts,
          })
        ) {
          yield* drop
          yield* Effect.logInfo(
            "A harness session handed to this computer is older than the one it holds for the Task, so it keeps its own.",
            { taskId: input.taskId, executorId: input.executorId },
          )
          return held
        }
        const processorRoot = yield* fileSystem
          .realPath(input.processorDir)
          .pipe(Effect.orElseSucceed(() => path.resolve(input.processorDir)))
        const insideRealRoot = (candidate: string) =>
          candidate === processorRoot ||
          candidate.startsWith(`${processorRoot}${path.sep}`)
        for (const file of offer.files) {
          if (!insideFolder(file.path)) continue
          const target = path.join(input.processorDir, file.path)
          const parentDir = path.dirname(target)
          yield* fileSystem.makeDirectory(parentDir, { recursive: true })
          const realParent = yield* fileSystem
            .realPath(parentDir)
            .pipe(Effect.orElseSucceed(() => ""))
          if (!insideRealRoot(realParent)) continue
          const targetLink = yield* fileSystem
            .readLink(target)
            .pipe(Effect.option)
          if (Option.isSome(targetLink)) continue
          const staged = `${target}.carried-tmp`
          let moved = false
          yield* Effect.gen(function* () {
            yield* Effect.scoped(
              Effect.gen(function* () {
                const out = yield* fileSystem.open(staged, { flag: "w" })
                yield* streamPieces({
                  file: path.join(folderPath, "blobs", file.contentDigest),
                  swap: sessionsText(file.path)
                    ? Option.some({
                        from: offer.folder,
                        to: input.processorDir,
                      })
                    : Option.none(),
                  onPiece: (bytes) => out.writeAll(bytes),
                })
              }),
            )
            yield* fileSystem.rename(staged, target)
            moved = true
          }).pipe(
            Effect.onExit((exit) =>
              !moved || Exit.isFailure(exit)
                ? fileSystem.remove(staged, { force: true }).pipe(Effect.ignore)
                : Effect.void,
            ),
          )
        }
        const carriedAttempts = new Set(offer.attempts)
        const attempts = yield* attemptsOfTask(input.taskId)
        const adopted: HarnessSessionHeld = {
          attempts: carriedAttempts,
          excluded: new Set(
            attempts.flatMap((attempt) =>
              attempt.executorId === input.executorId &&
              attempt.computerId === input.computerId &&
              attempt.attemptId !== input.attemptId &&
              !carriedAttempts.has(attempt.attemptId)
                ? [attempt.attemptId]
                : [],
            ),
          ),
        }
        yield* writeAtomically(
          path.join(folderPath, "held.json"),
          JSON.stringify({
            executorId: input.executorId,
            attempts: [...adopted.attempts],
            excluded: [...adopted.excluded],
          }),
        )
        yield* drop
        yield* Effect.logInfo(
          "This computer took up the harness session another computer handed it with the Task, so the Task's next turn continues the same conversation.",
          {
            taskId: input.taskId,
            executorId: input.executorId,
            from: carried.value.fromComputerId,
            attempts: offer.attempts.length,
            files: offer.files.length,
          },
        )
        return adopted
      }),
    ),
  )
}

const LEFT_OUT = new Set([
  "tmp",
  "copy-requests",
  "command-environment",
  "skills",
  "hosts",
])

const WhereSchema = Schema.fromJsonString(
  Schema.Struct({
    executorId: Schema.String,
    processorDir: Schema.String,
  }),
)

type SessionFileToCarry = {
  readonly path: string
  readonly full: string
  readonly byteLength: number
}

const filesOf = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<SessionFileToCarry> = []
    let total = 0
    const folderPaths: Array<{
      readonly folder: string
      readonly relative: string
    }> = [{ folder: root, relative: "" }]
    for (
      let next = folderPaths.pop();
      next !== undefined;
      next = folderPaths.pop()
    ) {
      for (const name of (yield* fileSystem.readDirectory(
        next.folder,
      )).toSorted()) {
        if (next.relative === "" && LEFT_OUT.has(name)) continue
        if (name.endsWith("-tmp")) continue
        const full = path.join(next.folder, name)
        if (Option.isSome(yield* fileSystem.readLink(full).pipe(Effect.option)))
          continue
        const inside = next.relative === "" ? name : `${next.relative}/${name}`
        const info = yield* fileSystem.stat(full)
        if (info.type === "Directory") {
          folderPaths.push({ folder: full, relative: inside })
          continue
        }
        if (info.type !== "File") continue
        const size = Number(info.size)
        total += size
        if (
          total > HARNESS_SESSION_MAX_BYTES ||
          found.length >= HARNESS_SESSION_MAX_FILES
        )
          return Option.none<typeof found>()
        found.push({ path: inside, full, byteLength: size })
      }
    }
    return Option.some(found)
  })

type SessionToCarry =
  | { readonly kind: "none" }
  | { readonly kind: "too_large" }
  | {
      readonly kind: "held"
      readonly executorId: string
      readonly attempts: ReadonlyArray<string>
      readonly folder: string
      readonly files: ReadonlyArray<SessionFileToCarry>
    }

function sessionToCarry(input: {
  readonly taskId: string
  readonly computerId: string
}) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fileSystem = yield* FileSystem.FileSystem
      const folderPath = yield* carryFolderOf(input.taskId)
      const where = yield* readJson(
        path.join(folderPath, "where.json"),
        WhereSchema,
      )
      if (
        Option.isNone(where) ||
        !(yield* fileSystem.exists(where.value.processorDir))
      )
        return { kind: "none" } satisfies SessionToCarry
      const executorId = where.value.executorId
      const attempts = yield* attemptsHeld({
        taskId: input.taskId,
        executorId,
        computerId: input.computerId,
        session: yield* heldIn(folderPath, executorId),
      })
      if (attempts.length === 0)
        return { kind: "none" } satisfies SessionToCarry
      const files = yield* filesOf(where.value.processorDir)
      if (Option.isNone(files))
        return { kind: "too_large" } satisfies SessionToCarry
      return {
        kind: "held",
        executorId,
        attempts,
        folder: where.value.processorDir,
        files: files.value,
      } satisfies SessionToCarry
    }),
  )
}

type SessionForCarry =
  | SessionToCarry
  | {
      readonly kind: "pending"
      readonly session: HarnessSessionCarried
      readonly blobs: string
    }

export function sessionForCarry(input: {
  readonly taskId: string
  readonly computerId: string
}) {
  return withCarryLock(
    input.taskId,
    platform(
      Effect.gen(function* () {
        const path = yield* Path.Path
        const folderPath = yield* carryFolderOf(input.taskId)
        const local = yield* sessionToCarry(input)
        const pending = yield* readJson(
          path.join(folderPath, "carried.json"),
          CarriedSchema,
        )
        if (Option.isNone(pending)) return local
        const offer = pending.value.session
        if (local.kind === "held" && local.executorId === offer.executorId) {
          const order = new Map(
            (yield* attemptsOfTask(input.taskId)).map((attempt, index) => [
              attempt.attemptId,
              index,
            ]),
          )
          const newest = (ids: ReadonlyArray<string>) =>
            Math.max(-1, ...ids.map((id) => order.get(id) ?? -1))
          if (newest(offer.attempts) < newest(local.attempts)) return local
        }
        return {
          kind: "pending",
          session: offer,
          blobs: path.join(folderPath, "blobs"),
        } satisfies SessionForCarry
      }),
    ),
  )
}

export function sessionFolderHere(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fileSystem = yield* FileSystem.FileSystem
      const where = yield* readJson(
        path.join(yield* carryFolderOf(taskId), "where.json"),
        WhereSchema,
      )
      if (
        Option.isNone(where) ||
        !(yield* fileSystem.exists(where.value.processorDir))
      )
        return Option.none<string>()
      return Option.some(where.value.processorDir)
    }),
  )
}

export const storedValueRows = (taskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const size = yield* database.db
      .select({
        count: count(),
        bytes: sql<
          number | null
        >`sum(length(${executionStoredValues.valueJson}))`,
      })
      .from(executionStoredValues)
      .where(eq(executionStoredValues.taskId, taskId))
      .get()
    if (
      (size?.count ?? 0) > HARNESS_SESSION_MAX_VALUES ||
      (size?.bytes ?? 0) > HARNESS_SESSION_MAX_BYTES
    )
      return Option.none<
        Effect.Success<ReturnType<ReturnType<typeof makeStoredValues>["rows"]>>
      >()
    return Option.some(yield* makeStoredValues(database).rows(taskId))
  })

const takenHere = (copy: TaskCopyCarried) => copy.branch !== undefined

export function keepCarriedHere(input: {
  readonly taskId: string
  readonly fromComputer: string
  readonly session: HarnessSessionCarried | undefined
  readonly sessionNewerHere: boolean
  readonly values: ReadonlyArray<{
    readonly key: string
    readonly attemptId: string
    readonly storedAt: string
    readonly valueJson: string
  }>
  readonly copies: ReadonlyArray<TaskCopyCarried>
  readonly leftBehind: ReadonlyArray<string>
  readonly checkouts: ReadonlyArray<string>
}) {
  return withCarryLock(
    input.taskId,
    platform(
      Effect.gen(function* () {
        const path = yield* Path.Path
        const folderPath = yield* carryFolderOf(input.taskId)
        const checkoutsFile = path.join(folderPath, "carried-checkouts.json")
        if (input.checkouts.length > 0)
          yield* writeAtomically(
            checkoutsFile,
            JSON.stringify({
              checkouts: input.checkouts,
              fromComputerId: input.fromComputer,
            }),
          )
        else
          yield* (yield* FileSystem.FileSystem).remove(checkoutsFile, {
            force: true,
          })
        if (input.values.length > 0)
          yield* makeStoredValues(yield* SqliteGatewayDatabase).takeUp({
            taskId: input.taskId,
            rows: input.values,
          })
        const session = input.session
        if (session !== undefined)
          yield* writeAtomically(
            path.join(folderPath, "carried.json"),
            JSON.stringify({ session, fromComputerId: input.fromComputer }),
          )
        const branches = input.copies.filter(takenHere)
        const arrived = yield* branchVersionsArrive({
          copies: branches,
          pairId: null,
        })
        const leftBehind = [...input.leftBehind]
        yield* keepCarriedCopies(input.taskId, {
          copies: branches,
          fromComputerId: input.fromComputer,
          leftBehind,
          session: session === undefined && !input.sessionNewerHere,
        })
        yield* Effect.gen(function* () {
          const ranThere = (yield* attemptsOfTask(input.taskId)).flatMap(
            (attempt) =>
              attempt.computerId === input.fromComputer
                ? [attempt.attemptId]
                : [],
          )
          const broughtFile = path.join(folderPath, BROUGHT_FROM_FILE)
          const earlier = Option.match(
            yield* readJson(broughtFile, BroughtFromSchema),
            { onNone: () => [], onSome: (value) => value.from },
          )
          const before = earlier.find(
            (entry) => entry.computerId === input.fromComputer,
          )
          const covered = new Set(
            (before?.attempts ?? []).map((attempt) => attempt.attemptId),
          )
          const carried = [...arrived]
          yield* writeAtomically(
            broughtFile,
            JSON.stringify({
              from: [
                ...earlier.filter(
                  (entry) => entry.computerId !== input.fromComputer,
                ),
                {
                  computerId: input.fromComputer,
                  attempts: [
                    ...(before?.attempts ?? []),
                    ...[...new Set([...(session?.attempts ?? []), ...ranThere])]
                      .filter((attemptId) => !covered.has(attemptId))
                      .map((attemptId) => ({ attemptId, carried })),
                  ],
                  heldBack: [
                    ...new Set([...(before?.heldBack ?? []), ...leftBehind]),
                  ],
                },
              ],
            }),
          )
        }).pipe(Effect.ignore)
        return { arrived }
      }),
    ),
  )
}

export const carryBlobsFolderOf = (taskId: string) =>
  platform(
    Effect.gen(function* () {
      return (yield* Path.Path).join(yield* carryFolderOf(taskId), "blobs")
    }),
  )

export function takeCarriedCheckouts(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const file = path.join(
        yield* carryFolderOf(taskId),
        "carried-checkouts.json",
      )
      const carried = yield* readJson(file, CarriedCheckoutsSchema)
      if (Option.isSome(carried))
        yield* (yield* FileSystem.FileSystem).remove(file, { force: true })
      return Option.match(carried, {
        onNone: () => [],
        onSome: (value) => value.checkouts,
      })
    }),
  )
}

export function readCarriedCheckouts(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const carried = yield* readJson(
        path.join(yield* carryFolderOf(taskId), "carried-checkouts.json"),
        CarriedCheckoutsSchema,
      )
      return Option.match(carried, {
        onNone: (): ReadonlyArray<string> => [],
        onSome: (value) => value.checkouts,
      })
    }),
  )
}

const CHECKED_OUT_FILE = "checked-out-places.json"
const CheckedOutMarksSchema = Schema.fromJsonString(
  Schema.Struct({ taskId: Schema.String, marks: Schema.Array(Schema.String) }),
)

export function keepCheckedOutMarks(
  holderTaskId: string,
  marks: ReadonlyArray<string>,
) {
  return withCarryLock(
    holderTaskId,
    platform(
      Effect.gen(function* () {
        const path = yield* Path.Path
        yield* writeAtomically(
          path.join(yield* carryFolderOf(holderTaskId), CHECKED_OUT_FILE),
          JSON.stringify({ taskId: holderTaskId, marks }),
        )
        yield* placeStateKept(holderTaskId)
      }),
    ),
  )
}

export function readCheckedOutMarks(holderTaskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      return Option.map(
        yield* readJson(
          path.join(yield* carryFolderOf(holderTaskId), CHECKED_OUT_FILE),
          CheckedOutMarksSchema,
        ),
        (kept) => kept.marks,
      )
    }),
  )
}

const carryLocks = new Map<
  string,
  { readonly lock: Semaphore.Semaphore; users: number }
>()

const withCarryLock = <A, E, R>(
  taskId: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const held = carryLocks.get(taskId) ?? {
        lock: Semaphore.makeUnsafe(1),
        users: 0,
      }
      held.users += 1
      carryLocks.set(taskId, held)
      return held
    }),
    (held) => Semaphore.withPermit(held.lock, effect),
    (held) =>
      Effect.sync(() => {
        held.users -= 1
        if (held.users === 0 && carryLocks.get(taskId) === held)
          carryLocks.delete(taskId)
      }),
  )

const placeStateTasks = new Set<string>()
const arrivals = new Map<string, number>()
let placeStateRead = false

const placeStateKept = (taskId: string) =>
  Effect.sync(() => {
    placeStateTasks.add(taskId)
  })

const nextStamp = (previous: number) =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => Math.max(previous + 1, now)))

const CARRIED_BUSY_FILE = "carried-busy.json"
const CarriedBusySchema = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.optional(Schema.String),
    places: Schema.Array(Schema.String),
    unknownOn: Schema.optional(Schema.Array(Schema.String)),
    generation: Schema.optional(Schema.Number),
    fromComputerId: Schema.String,
  }),
)

type CarriedBusy = {
  readonly places: ReadonlyArray<string>
  readonly unknownOn: ReadonlyArray<string>
  readonly generation: number
}

const NOTHING_CARRIED: CarriedBusy = {
  places: [],
  unknownOn: [],
  generation: 0,
}

const computerOfPlace = (key: string) => key.slice(key.lastIndexOf("@") + 1)

const carriedBusyFile = (taskId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(yield* carryFolderOf(taskId), CARRIED_BUSY_FILE)
  })

const prunePlaceStateIfEmpty = (taskId: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* carryFolderOf(taskId)
    let left = false
    for (const name of [CARRIED_BUSY_FILE, CHECKED_OUT_FILE, MOVED_OFF_FILE])
      left = left || (yield* fileSystem.exists(path.join(folder, name)))
    if (!left) placeStateTasks.delete(taskId)
  })

const writeCarriedBusy = (input: {
  readonly file: string
  readonly taskId: string
  readonly fromComputerId: string
  readonly busy: CarriedBusy
}) =>
  Effect.gen(function* () {
    if (input.busy.places.length === 0 && input.busy.unknownOn.length === 0) {
      yield* (yield* FileSystem.FileSystem).remove(input.file, { force: true })
      yield* prunePlaceStateIfEmpty(input.taskId)
      return
    }
    yield* writeAtomically(
      input.file,
      JSON.stringify({
        taskId: input.taskId,
        places: input.busy.places,
        unknownOn: input.busy.unknownOn,
        generation: input.busy.generation,
        fromComputerId: input.fromComputerId,
      }),
    )
    yield* placeStateKept(input.taskId)
  })

export function keepCarriedBusy(input: {
  readonly taskId: string
  readonly fromComputerId: string
  readonly hereComputerId: string
  readonly places: ReadonlyArray<string> | undefined
  readonly unknownOn: ReadonlyArray<string>
}) {
  return withCarryLock(
    input.taskId,
    platform(
      Effect.gen(function* () {
        const file = yield* carriedBusyFile(input.taskId)
        const before = yield* readJson(file, CarriedBusySchema)
        const unknownOn = [
          ...new Set([
            ...input.unknownOn,
            ...(input.places === undefined ? [input.fromComputerId] : []),
          ]),
        ].filter((computerId) => computerId !== input.hereComputerId)
        const stamp = yield* nextStamp(
          Math.max(
            Option.match(before, {
              onNone: () => 0,
              onSome: (value) => value.generation ?? 0,
            }),
            arrivals.get(input.taskId) ?? 0,
          ),
        )
        arrivals.set(input.taskId, stamp)
        yield* writeCarriedBusy({
          file,
          taskId: input.taskId,
          fromComputerId: input.fromComputerId,
          busy: {
            places: (input.places ?? []).filter(
              (key) => computerOfPlace(key) !== input.hereComputerId,
            ),
            unknownOn,
            generation: stamp,
          },
        })
      }),
    ),
  )
}

export function readCarriedBusy(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const carried = yield* readJson(
        yield* carriedBusyFile(taskId),
        CarriedBusySchema,
      )
      return Option.match(carried, {
        onNone: (): CarriedBusy => NOTHING_CARRIED,
        onSome: (value): CarriedBusy => ({
          places: value.places,
          unknownOn: value.unknownOn ?? [],
          generation: value.generation ?? 0,
        }),
      })
    }),
  )
}

export function learnCarriedBusy(input: {
  readonly taskId: string
  readonly computerId: string
  readonly asked: ReadonlyArray<string>
  readonly busy: ReadonlyArray<string>
  readonly whole: boolean
  readonly generation: number | undefined
}) {
  return withCarryLock(
    input.taskId,
    platform(
      Effect.gen(function* () {
        const file = yield* carriedBusyFile(input.taskId)
        const carried = yield* readJson(file, CarriedBusySchema)
        if (Option.isNone(carried)) return false
        if (
          input.generation !== undefined &&
          (carried.value.generation ?? 0) !== input.generation
        )
          return false
        const wasUnknown = (carried.value.unknownOn ?? []).includes(
          input.computerId,
        )
        yield* writeCarriedBusy({
          file,
          taskId: input.taskId,
          fromComputerId: carried.value.fromComputerId,
          busy: {
            places: [
              ...carried.value.places.filter(
                (key) =>
                  !input.asked.includes(key) &&
                  !(input.whole && computerOfPlace(key) === input.computerId),
              ),
              ...input.busy,
            ],
            unknownOn: (carried.value.unknownOn ?? []).filter(
              (computerId) => !input.whole || computerId !== input.computerId,
            ),
            generation: yield* nextStamp(carried.value.generation ?? 0),
          },
        })
        return wasUnknown && input.whole
      }),
    ),
  )
}

export function tasksUnknownOn(computerId: string) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* carryFoldersRoot
      if (!(yield* fileSystem.exists(root))) return []
      const found: Array<string> = []
      for (const folder of yield* fileSystem.readDirectory(root)) {
        const carried = yield* readJson(
          path.join(root, folder, CARRIED_BUSY_FILE),
          CarriedBusySchema,
        ).pipe(Effect.orElseSucceed(() => Option.none()))
        if (
          Option.isSome(carried) &&
          carried.value.taskId !== undefined &&
          (carried.value.unknownOn ?? []).includes(computerId)
        )
          found.push(carried.value.taskId)
      }
      return found
    }),
  )
}

const TaskIdOnlySchema = Schema.fromJsonString(
  Schema.Struct({ taskId: Schema.optional(Schema.String) }),
)

export function tasksWithCarriedPlaceState() {
  return platform(
    Effect.gen(function* () {
      if (placeStateRead) return new Set(placeStateTasks)
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* carryFoldersRoot
      if (yield* fileSystem.exists(root))
        for (const folder of yield* fileSystem.readDirectory(root))
          for (const name of [
            CARRIED_BUSY_FILE,
            CHECKED_OUT_FILE,
            MOVED_OFF_FILE,
          ]) {
            const kept = yield* readJson(
              path.join(root, folder, name),
              TaskIdOnlySchema,
            ).pipe(Effect.orElseSucceed(() => Option.none()))
            if (Option.isSome(kept) && kept.value.taskId !== undefined)
              placeStateTasks.add(kept.value.taskId)
          }
      placeStateRead = true
      return new Set(placeStateTasks)
    }),
  )
}

export function forgetCarriedPlaceState(taskId: string) {
  return withCarryLock(
    taskId,
    platform(
      Effect.gen(function* () {
        arrivals.delete(taskId)
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folder = yield* carryFolderOf(taskId)
        for (const name of [
          CARRIED_BUSY_FILE,
          CHECKED_OUT_FILE,
          MOVED_OFF_FILE,
        ])
          yield* fileSystem.remove(path.join(folder, name), { force: true })
        yield* prunePlaceStateIfEmpty(taskId)
      }),
    ),
  )
}

const MOVED_OFF_FILE = "moved-off.json"
const MovedOffSchema = Schema.fromJsonString(
  Schema.Struct({
    taskId: Schema.optional(Schema.String),
    from: Schema.String,
    to: Schema.String,
    attemptId: Schema.optional(Schema.String),
    stayTold: Schema.optional(Schema.Boolean),
  }),
)

export type KeptMove = Schema.Schema.Type<typeof MovedOffSchema>

export function keepMovedOff(taskId: string, move: KeptMove | undefined) {
  return withCarryLock(taskId, keepMovedOffNow(taskId, move))
}

export function updateMovedOff(taskId: string, move: KeptMove) {
  return withCarryLock(
    taskId,
    Effect.gen(function* () {
      const kept = yield* readMovedOff(taskId)
      if (kept === undefined || kept.from !== move.from || kept.to !== move.to)
        return
      yield* keepMovedOffNow(taskId, move)
    }),
  )
}

function keepMovedOffNow(taskId: string, move: KeptMove | undefined) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const file = path.join(yield* carryFolderOf(taskId), MOVED_OFF_FILE)
      if (move === undefined) {
        yield* (yield* FileSystem.FileSystem).remove(file, { force: true })
        yield* prunePlaceStateIfEmpty(taskId)
        return
      }
      yield* writeAtomically(file, JSON.stringify({ ...move, taskId }))
      yield* placeStateKept(taskId)
    }),
  )
}

export function readMovedOff(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const path = yield* Path.Path
      return Option.getOrUndefined(
        yield* readJson(
          path.join(yield* carryFolderOf(taskId), MOVED_OFF_FILE),
          MovedOffSchema,
        ),
      )
    }),
  )
}
