import { spaceFolderNamesFoldOn } from "@outer/gate/contracts/space-rules"
import { lstat, rmdir } from "node:fs/promises"
import { platform } from "node:os"
import {
  Clock,
  Data,
  Effect,
  Exit,
  Option,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as Crypto from "@outer/utils/crypto"

export class CopyTreeRefused extends Data.TaggedError("CopyTreeRefused")<{
  readonly folder: string
  readonly message: string
}> {}

export const HELD_ASIDE = ".outer-held-aside"
const KEPT = "kept"
const KEPT_RECORD = "kept.json"
const KEPT_ENTRY = "entry"
const KEPT_UNREAD = "unread-"
const KEPT_HELD = "held-"
const KEPT_NEWCOMER = "new-"
const OPERATION = "op-"
const RECORD = "record.json"
const RECORD_NEXT = `${RECORD}.next`
const DELETE_PASSES = 5
const DELETE_DEPTH = 64
const PLACE_TRIES = 3
const REMOVALS_AT_ONCE = 64
const SCAN_TRIES = 3
const GIVE_UP_FAILURES = 5
const GIVE_UP_AFTER_MILLIS = 10 * 60 * 1000
export const KEPT_DAYS_AFTER_COPY = 7
const KEPT_AFTER_COPY_MILLIS = KEPT_DAYS_AFTER_COPY * 24 * 60 * 60 * 1000
const NAMES_FOLD = spaceFolderNamesFoldOn(platform())

const HeldLiftSchema = Schema.Struct({
  slot: Schema.String,
  at: Schema.String,
  kind: Schema.Literals(["lifted", "made", "removed", "replaced", "staged"]),
  failures: Schema.optionalKey(Schema.Number),
  failingSince: Schema.optionalKey(Schema.Number),
})

const HeldRecordJson = Schema.fromJsonString(
  Schema.Struct({
    copy: Schema.String,
    copyId: Schema.String,
    folder: Schema.String,
    lifts: Schema.Array(HeldLiftSchema),
    finished: Schema.optionalKey(Schema.Boolean),
  }),
)

const KeptRecordJson = Schema.fromJsonString(
  Schema.Struct({
    copy: Schema.String,
    copyId: Schema.String,
    at: Schema.String,
    told: Schema.optionalKey(Schema.Boolean),
    toldAt: Schema.optionalKey(Schema.Number),
    retiredAt: Schema.optionalKey(Schema.Number),
    leftOutRecorded: Schema.optionalKey(Schema.Boolean),
  }),
)

type KeptRecord = (typeof KeptRecordJson)["Type"]

type Kind = (typeof HeldLiftSchema.Type)["kind"]

type Lift = {
  readonly slot: string
  readonly from: string
  readonly at: string
  readonly kind: Kind
  failures: number
  failingSince: number
}

type Seen = {
  readonly device: bigint
  readonly inode: bigint
  readonly link: boolean
  readonly directory: boolean
}

type Held = {
  readonly slot: string
  readonly from: string
  readonly seen: Seen | null
  readonly entry: Lift
}

type Operation = {
  readonly name: string
  readonly dir: string
  readonly aside: string
  readonly copy: string
  readonly copyId: string
  readonly label: string
  readonly copyRoot: string
  readonly folder: string
  readonly lifts: Array<Lift>
  finished: boolean
}

type Owner = "this_process" | "ended" | "live"

export type LeftBehind = {
  readonly at: string
  readonly keptAt: string
  readonly changes: string
  readonly relative: string
  readonly leftOutRecorded: boolean
}

export type HeldFromCopy = {
  readonly held: ReadonlyArray<string>
  readonly unread: ReadonlyArray<string>
  readonly leftBehind: ReadonlyArray<LeftBehind>
}

const changesHere = new Set<string>()
type RunToken = { token: string | null }
const thisRun: RunToken = { token: null }
const sweeping = Semaphore.makeUnsafe(1)
const keptRecords = Semaphore.makeUnsafe(1)

function identity(absolute: string) {
  return Effect.tryPromise(() => lstat(absolute, { bigint: true })).pipe(
    Effect.map(
      (info): Seen => ({
        device: info.dev,
        inode: info.ino,
        link: info.isSymbolicLink(),
        directory: info.isDirectory(),
      }),
    ),
    Effect.option,
  )
}

function emptyFolderRemoved(dir: string) {
  return Effect.tryPromise(() => rmdir(dir)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  )
}

function realFolder(seen: Seen) {
  return seen.directory && !seen.link
}

function refused(folder: string, message: string) {
  return new CopyTreeRefused({ folder, message })
}

function fresh() {
  return Effect.gen(function* () {
    return (yield* (yield* Crypto.Crypto).randomUUIDv4).replaceAll("-", "")
  }).pipe(Effect.orDie)
}

function runToken() {
  return Effect.gen(function* () {
    if (thisRun.token === null) thisRun.token = yield* fresh()
    return thisRun.token
  })
}

function labelOfCopy(copy: string) {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(copy)) {
    hash ^= BigInt(byte)
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, "0")
}

function labelOfName(name: string) {
  const label = name.slice(OPERATION.length).split("-")[2] ?? ""
  return /^[0-9a-f]{16}$/u.test(label) ? label : ""
}

function operationName(label: string) {
  return Effect.gen(function* () {
    return `${OPERATION}${process.pid}-${yield* runToken()}-${label}-${yield* fresh()}`
  })
}

function processRunning(pid: number) {
  return Effect.try(() => process.kill(pid, 0)).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.succeed(String(cause.cause).includes("EPERM")),
    ),
  )
}

function ownerOf(name: string): Effect.Effect<Owner, never, Crypto.Crypto> {
  return Effect.gen(function* () {
    const [pidText, run] = name.slice(OPERATION.length).split("-")
    const pid = Number(pidText)
    if (run === (yield* runToken())) return "this_process" as const
    if (!Number.isInteger(pid) || pid <= 0) return "live" as const
    if (pid === process.pid) return "ended" as const
    return (yield* processRunning(pid)) ? ("live" as const) : ("ended" as const)
  })
}

function slotIn(dir: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    return path.join(dir, yield* fresh())
  })
}

function insideParts(relative: string) {
  const parts = relative.split("/")
  return relative !== "" &&
    !relative.includes("\\") &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
    ? parts
    : null
}

function copyParts(copy: string) {
  const parts = insideParts(copy)
  return parts !== null &&
    parts.length >= 2 &&
    parts.every((part) => !part.startsWith("."))
    ? parts
    : null
}

function folderEmptied(
  dir: string,
  into: string,
  depth: number,
): Effect.Effect<boolean, never, FileSystem | Path | Crypto.Crypto> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (let pass = 0; pass < DELETE_PASSES; pass++) {
      const names = yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      const removed = yield* Effect.forEach(
        names,
        (name) =>
          fileSystem.remove(path.join(dir, name)).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
        { concurrency: REMOVALS_AT_ONCE },
      )
      const folders = names.filter((_, index) => removed[index] !== true)
      for (const name of folders) {
        const at = path.join(dir, name)
        const seen = yield* identity(at)
        if (seen._tag === "None") continue
        if (!realFolder(seen.value)) {
          yield* fileSystem.remove(at).pipe(Effect.ignore)
          continue
        }
        if (depth >= DELETE_DEPTH) continue
        const next = yield* slotIn(into)
        const moved = yield* fileSystem.rename(at, next).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
        if (!moved) continue
        const arrived = yield* identity(next)
        if (arrived._tag === "None") continue
        if (realFolder(arrived.value))
          yield* folderEmptied(next, into, depth + 1)
        else yield* fileSystem.remove(next).pipe(Effect.ignore)
      }
      if (yield* emptyFolderRemoved(dir)) return true
    }
    return false
  })
}

function deleteSlot(at: string, into: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const seen = yield* identity(at)
    if (seen._tag === "None") return true
    if (!realFolder(seen.value))
      return yield* fileSystem.remove(at).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    const emptied = yield* folderEmptied(at, into, 0)
    if (!emptied)
      yield* Effect.logWarning(
        "A folder Outer held aside kept gaining entries, or was deeper than Outer removes in one go, so what is left of it stays held aside until the next change of a Task's copy on this computer removes it.",
        { at },
      )
    return emptied
  })
}

function writeDurably(at: string, text: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const file = yield* fileSystem.open(at, { flag: "w" })
      yield* file.writeAll(new TextEncoder().encode(text))
      yield* file.sync
    }),
  )
}

function writeRecord(op: Operation) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const text = yield* Schema.encodeEffect(HeldRecordJson)({
      copy: op.copy,
      copyId: op.copyId,
      folder: op.folder,
      lifts: op.lifts.map((lift) => ({
        slot: path.basename(lift.slot),
        at: lift.at,
        kind: lift.kind,
        ...(lift.failures > 0
          ? { failures: lift.failures, failingSince: lift.failingSince }
          : {}),
      })),
      ...(op.finished ? { finished: true } : {}),
    })
    yield* writeDurably(path.join(op.dir, RECORD_NEXT), text)
    yield* fileSystem.rename(
      path.join(op.dir, RECORD_NEXT),
      path.join(op.dir, RECORD),
    )
  })
}

function recordFirst(op: Operation, lift: Lift) {
  return Effect.gen(function* () {
    op.lifts.push(lift)
    const written = yield* writeRecord(op).pipe(Effect.result)
    if (written._tag === "Success") return
    op.lifts.splice(op.lifts.indexOf(lift), 1)
    yield* refused(
      op.folder,
      `Outer could not write down the change it was about to make to the Task's copy (${written.failure.message}), so ${op.folder} was neither brought in nor left out and nothing was changed.`,
    )
  })
}

function recordAfter(op: Operation) {
  return writeRecord(op).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "Outer could not write down how far a change to a Task's copy got; it goes on, and the record it holds still names every folder held aside.",
        { copy: op.copy, folder: op.folder, cause },
      ),
    ),
  )
}

function settled(op: Operation, lift: Lift) {
  const index = op.lifts.indexOf(lift)
  if (index >= 0) op.lifts.splice(index, 1)
  return recordAfter(op)
}

function readRecordFile(at: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    return yield* Schema.decodeUnknownEffect(HeldRecordJson)(
      yield* fileSystem.readFileString(at),
    )
  }).pipe(Effect.option)
}

function readRecord(dir: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    const next = yield* readRecordFile(path.join(dir, RECORD_NEXT))
    const record =
      next._tag === "Some"
        ? next
        : yield* readRecordFile(path.join(dir, RECORD))
    if (record._tag === "None") return Option.none()
    const putsBack = record.value.lifts.some(
      (lift) => lift.kind === "lifted" || lift.kind === "made",
    )
    if (
      record.value.copy === ""
        ? putsBack
        : copyParts(record.value.copy) === null
    )
      return Option.none()
    const lifts: Array<Lift> = []
    for (const lift of record.value.lifts) {
      if (insideParts(lift.slot)?.length !== 1) return Option.none()
      const putBack = lift.kind === "lifted" || lift.kind === "made"
      if (putBack && insideParts(lift.at) === null) return Option.none()
      lifts.push({
        slot: path.join(dir, lift.slot),
        from: "",
        at: lift.at,
        kind: lift.kind,
        failures: lift.failures ?? 0,
        failingSince: lift.failingSince ?? 0,
      })
    }
    return Option.some({ ...record.value, lifts })
  })
}

function keptRecord(input: {
  readonly keptAt: string
  readonly record: KeptRecord
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const text = yield* Schema.encodeEffect(KeptRecordJson)(input.record)
    yield* writeDurably(path.join(input.keptAt, KEPT_RECORD), text)
  })
}

function keepNewcomer(op: Operation, from: string, at: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const keptAt = path.join(
      op.aside,
      KEPT,
      `${KEPT_NEWCOMER}${op.label}-${yield* fresh()}`,
    )
    yield* fileSystem
      .makeDirectory(keptAt, { recursive: true })
      .pipe(Effect.ignore)
    yield* keptRecord({
      keptAt,
      record: { copy: op.copy, copyId: op.copyId, at },
    }).pipe(Effect.ignore)
    const moved = yield* fileSystem
      .rename(from, path.join(keptAt, KEPT_ENTRY))
      .pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
    if (moved)
      yield* Effect.logWarning(
        "The Task made a folder again in its copy while Outer was changing that part of it, so Outer put its own back, which holds the rest of the Task's files there, and kept the new one aside until the copy is gone.",
        { copy: op.copy, at, keptAt },
      )
    else
      yield* fileSystem.remove(keptAt, { recursive: true }).pipe(Effect.ignore)
  })
}

function place(op: Operation, lift: Lift, from: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    for (let attempt = 0; attempt < PLACE_TRIES; attempt++) {
      const placed = yield* fileSystem.rename(lift.slot, from).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (placed) return true
      if ((yield* identity(from))._tag === "None") continue
      yield* keepNewcomer(op, from, lift.at)
    }
    return false
  })
}

function validCopy(input: {
  readonly aside: string
  readonly copyRoot: string
  readonly taskFolder: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = path.dirname(input.aside)
    const relative = path.relative(root, input.copyRoot)
    if (
      path.isAbsolute(relative) ||
      copyParts(relative) === null ||
      path.dirname(relative) !== path.relative(root, input.taskFolder)
    )
      return null
    const realRoot = yield* fileSystem
      .realPath(root)
      .pipe(Effect.orElseSucceed(() => ""))
    const real = yield* fileSystem
      .realPath(input.copyRoot)
      .pipe(Effect.orElseSucceed(() => ""))
    return realRoot !== "" && real === path.join(realRoot, relative)
      ? { real, copy: relative }
      : null
  })
}

export function checkedCopyRoot(input: {
  readonly heldAside: string
  readonly copyRoot: string
  readonly taskFolder: string
}) {
  return validCopy({
    aside: input.heldAside,
    copyRoot: input.copyRoot,
    taskFolder: input.taskFolder,
  }).pipe(Effect.map((valid) => (valid === null ? null : valid.real)))
}

function keepUnread(aside: string, dir: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const names = yield* fileSystem
      .readDirectory(dir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    if (names.every((name) => name === RECORD || name === RECORD_NEXT)) {
      yield* fileSystem.remove(dir, { recursive: true }).pipe(Effect.ignore)
      return
    }
    yield* fileSystem
      .makeDirectory(path.join(aside, KEPT), { recursive: true })
      .pipe(Effect.ignore)
    const keptAt = path.join(
      aside,
      KEPT,
      `${KEPT_UNREAD}${labelOfName(path.basename(dir))}-${yield* fresh()}`,
    )
    yield* fileSystem.rename(dir, keptAt).pipe(Effect.ignore)
    yield* Effect.logError(
      "Outer could not read its record of a change to a Task's copy that ended part way. It kept what that change held aside as it is instead of removing it, and the copy that change was for does not seal, pull or move until a person looks there.",
      { keptAt, held: names.filter((name) => name !== RECORD) },
    )
  })
}

function giveUp(op: Operation, lift: Lift, why: string, copyGone = false) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const keptAt = path.join(
      op.aside,
      KEPT,
      `${KEPT_HELD}${op.label}-${yield* fresh()}`,
    )
    yield* fileSystem
      .makeDirectory(keptAt, { recursive: true })
      .pipe(Effect.ignore)
    const recorded = yield* keptRecord({
      keptAt,
      record: copyGone
        ? {
            copy: op.copy,
            copyId: op.copyId,
            at: lift.at,
            retiredAt: yield* Clock.currentTimeMillis,
          }
        : { copy: op.copy, copyId: op.copyId, at: lift.at },
    }).pipe(Effect.result)
    const moved =
      recorded._tag === "Success" &&
      (yield* fileSystem.rename(lift.slot, path.join(keptAt, KEPT_ENTRY)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ))
    if (!moved) {
      yield* fileSystem.remove(keptAt, { recursive: true }).pipe(Effect.ignore)
      return false
    }
    yield* settled(op, lift)
    yield* Effect.logWarning(
      `Outer could not put ${lift.at} back into a Task's copy (${why}), so it keeps it aside and the copy leaves ${lift.at} out from now on: the Space's folder keeps ${lift.at} as the copy's base had it.`,
      { copy: op.copy, at: lift.at, keptAt },
    )
    return true
  })
}

function failed(op: Operation, lift: Lift) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    if (lift.failures === 0) lift.failingSince = now
    lift.failures += 1
    if (
      lift.failures >= GIVE_UP_FAILURES &&
      now - lift.failingSince >= GIVE_UP_AFTER_MILLIS &&
      (yield* giveUp(
        op,
        lift,
        `it failed ${lift.failures} times since ${new Date(lift.failingSince).toISOString()}`,
      ))
    )
      return true
    yield* recordAfter(op)
    yield* Effect.logWarning(
      "Outer could not put a folder of a Task's copy back, so it stays held aside and the copy refuses to seal, pull or move with its seat until it is back; the next checkout or seal of that copy tries again.",
      { copy: op.copy, at: lift.at, failures: lift.failures },
    )
    return false
  })
}

function placedThroughCopy(op: Operation, lift: Lift) {
  return Effect.gen(function* () {
    const path = yield* Path
    const parts = lift.at.split("/")
    const stack: Array<Held> = []
    const done = yield* Effect.gen(function* () {
      let parent = op.copyRoot
      for (const [index, name] of parts.slice(0, -1).entries()) {
        const at = parts.slice(0, index + 1).join("/")
        const held = yield* lift_(op, parent, name, "lifted", at)
        if (held === null) return false
        stack.push(held)
        yield* intermediate(held, lift.at, at)
        parent = held.slot
      }
      return yield* place(op, lift, path.join(parent, parts.at(-1) ?? ""))
    }).pipe(
      Effect.exit,
      Effect.tap(() => putBackEach(op, stack)),
      Effect.uninterruptible,
    )
    return Exit.isSuccess(done) && done.value
  })
}

function recover(aside: string, dir: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const record = yield* readRecord(dir)
    if (record._tag === "None") {
      yield* keepUnread(aside, dir)
      return
    }
    const root = path.dirname(aside)
    const valid =
      record.value.copy === ""
        ? null
        : yield* validCopy({
            aside,
            copyRoot: path.join(root, record.value.copy),
            taskFolder: path.dirname(path.join(root, record.value.copy)),
          })
    const copyGone =
      record.value.copy !== "" &&
      valid === null &&
      (yield* identity(path.join(root, record.value.copy)))._tag === "None"
    const op: Operation = {
      name: path.basename(dir),
      dir,
      aside,
      copy: record.value.copy,
      copyId: record.value.copyId,
      label: labelOfName(path.basename(dir)),
      copyRoot: valid?.real ?? path.join(root, record.value.copy),
      folder: record.value.folder,
      lifts: [...record.value.lifts],
      finished: record.value.finished === true,
    }
    let unresolved = false
    let putBack = 0
    for (const lift of [...record.value.lifts].reverse()) {
      if (lift.kind !== "lifted" && lift.kind !== "made") continue
      if ((yield* identity(lift.slot))._tag === "None") {
        op.lifts.splice(op.lifts.indexOf(lift), 1)
        continue
      }
      if (copyGone) {
        if (!(yield* giveUp(op, lift, "its copy is gone", true)))
          unresolved = true
        continue
      }
      const parts = lift.at.split("/")
      const parentAt = parts.slice(0, -1).join("/")
      const parent = op.lifts.find(
        (each) =>
          each !== lift &&
          (each.kind === "lifted" || each.kind === "made") &&
          each.at === parentAt,
      )
      const parentHeld =
        parent !== undefined && (yield* identity(parent.slot))._tag === "Some"
      const back =
        valid !== null &&
        (parentHeld && parent !== undefined
          ? yield* place(op, lift, path.join(parent.slot, parts.at(-1) ?? ""))
          : parentAt === ""
            ? yield* place(op, lift, path.join(op.copyRoot, lift.at))
            : yield* placedThroughCopy(op, lift))
      if (back) {
        putBack += 1
        yield* settled(op, lift)
      } else if (!(yield* failed(op, lift))) unresolved = true
    }
    for (const lift of op.lifts.filter(
      (each) => each.kind === "lifted" || each.kind === "made",
    )) {
      if (!unresolved || valid === null || !lift.at.includes("/")) continue
      if ((yield* identity(lift.slot))._tag === "None") continue
      if (yield* placedThroughCopy(op, lift)) {
        putBack += 1
        yield* settled(op, lift)
      }
    }
    unresolved = op.lifts.some(
      (lift) => lift.kind === "lifted" || lift.kind === "made",
    )
    if (unresolved) {
      for (const lift of op.lifts.filter(
        (each) => each.kind !== "lifted" && each.kind !== "made",
      ))
        if (yield* deleteSlot(lift.slot, dir)) yield* settled(op, lift)
      return
    }
    for (const name of yield* fileSystem
      .readDirectory(dir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      if (name === RECORD || name === RECORD_NEXT) continue
      yield* deleteSlot(path.join(dir, name), dir)
    }
    if (
      (yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => ["?"]))).filter(
        (name) => name !== RECORD && name !== RECORD_NEXT,
      ).length > 0
    ) {
      op.lifts.length = 0
      op.finished = true
      yield* recordAfter(op)
      return
    }
    yield* fileSystem.remove(dir, { recursive: true }).pipe(Effect.ignore)
    if (putBack > 0)
      yield* Effect.logInfo(
        "Outer finished a change to a Task's copy that was left part way: the folders it had lifted are back in the copy.",
        { copy: record.value.copy, folder: record.value.folder, putBack },
      )
  })
}

function claimed<A, E, R>(
  aside: string,
  name: string,
  use: (dir: string) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const mine = yield* operationName(labelOfName(name))
    changesHere.add(mine)
    return yield* Effect.gen(function* () {
      const taken = yield* fileSystem
        .rename(path.join(aside, name), path.join(aside, mine))
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      if (!taken) return Option.none<A>()
      return Option.some(yield* use(path.join(aside, mine)))
    }).pipe(Effect.ensuring(Effect.sync(() => changesHere.delete(mine))))
  })
}

function readKept(at: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    return yield* fileSystem
      .readFileString(path.join(at, KEPT_RECORD))
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(KeptRecordJson)))
  }).pipe(Effect.option)
}

function keptLongEnough(at: string) {
  return Effect.gen(function* () {
    const record = yield* readKept(at)
    if (record._tag === "None") return false
    const { toldAt, retiredAt } = record.value
    if (retiredAt === undefined) return false
    const since = Math.max(toldAt ?? retiredAt, retiredAt)
    return (yield* Clock.currentTimeMillis) - since >= KEPT_AFTER_COPY_MILLIS
  })
}

function sweepKept(aside: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const kept = path.join(aside, KEPT)
    for (const name of yield* fileSystem
      .readDirectory(kept)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      const at = path.join(kept, name)
      if (name.startsWith(KEPT_HELD)) {
        if (yield* keptLongEnough(at)) yield* discard(aside, at)
        continue
      }
      if (!name.startsWith(KEPT_NEWCOMER)) continue
      const record = yield* readKept(at)
      if (record._tag === "None" || copyParts(record.value.copy) === null)
        continue
      if (
        record.value.retiredAt === undefined &&
        (yield* identity(path.join(path.dirname(aside), record.value.copy)))
          ._tag === "Some"
      )
        continue
      yield* discard(aside, at)
    }
  })
}

function discard(aside: string, at: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const label = labelOfCopy("")
    const name = yield* operationName(label)
    changesHere.add(name)
    const op: Operation = {
      name,
      dir: path.join(aside, name),
      aside,
      copy: "",
      copyId: "",
      label,
      copyRoot: "",
      folder: "",
      lifts: [],
      finished: false,
    }
    yield* Effect.gen(function* () {
      const started = yield* fileSystem
        .makeDirectory(op.dir)
        .pipe(Effect.andThen(writeRecord(op)), Effect.result)
      if (started._tag === "Failure") {
        yield* fileSystem
          .remove(op.dir, { recursive: true })
          .pipe(Effect.ignore)
        return
      }
      const entry: Lift = {
        slot: yield* slotIn(op.dir),
        from: "",
        at: "",
        kind: "removed",
        failures: 0,
        failingSince: 0,
      }
      const recorded = yield* recordFirst(op, entry).pipe(Effect.result)
      if (recorded._tag === "Success") {
        const moved = yield* fileSystem.rename(at, entry.slot).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
        if (!moved) yield* settled(op, entry)
      }
      yield* finish(op)
    }).pipe(Effect.ensuring(release(op)))
  })
}

function sweep(aside: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (const name of yield* fileSystem
      .readDirectory(aside)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      if (!name.startsWith(OPERATION) || changesHere.has(name)) continue
      const owner = yield* ownerOf(name)
      if (owner === "live") {
        const record = yield* readRecord(path.join(aside, name))
        if (!Option.exists(record, (held) => held.finished === true)) continue
      }
      yield* claimed(aside, name, (dir) => recover(aside, dir))
    }
    yield* sweepKept(aside)
  })
}

function heldAsideChecked(heldAside: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const root = yield* fileSystem
      .realPath(path.dirname(heldAside))
      .pipe(Effect.orElseSucceed(() => ""))
    const aside = path.join(root, HELD_ASIDE)
    if (root === "" || path.basename(heldAside) !== HELD_ASIDE)
      return yield* refused(
        "",
        `${heldAside} is not the folder Outer holds folders aside in, so nothing was changed.`,
      )
    if ((yield* identity(aside))._tag === "None")
      yield* fileSystem.makeDirectory(aside).pipe(Effect.ignore)
    const made = yield* identity(aside)
    const rootSeen = yield* identity(root)
    if (
      made._tag === "None" ||
      rootSeen._tag === "None" ||
      !realFolder(made.value) ||
      made.value.device !== rootSeen.value.device
    )
      return yield* refused(
        "",
        `The folder Outer holds folders aside in, ${aside}, is not a real folder on the volume of the Task folders, so nothing was changed.`,
      )
    return { aside, device: made.value.device }
  })
}

type CopyChange = {
  readonly heldAside: string
  readonly copyRoot: string
  readonly taskFolder: string
  readonly copyId: string
  readonly folder: string
}

function begin(input: CopyChange) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const { aside, device } = yield* heldAsideChecked(input.heldAside)
    const valid = yield* validCopy({
      aside: input.heldAside,
      copyRoot: input.copyRoot,
      taskFolder: input.taskFolder,
    })
    const rootSeen = valid === null ? null : yield* identity(valid.real)
    if (
      valid === null ||
      rootSeen === null ||
      rootSeen._tag === "None" ||
      !realFolder(rootSeen.value) ||
      rootSeen.value.device !== device
    )
      return yield* refused(
        input.folder,
        `The Task's copy is not at ${input.copyRoot} as Outer made it, or a part of that path is a link, so ${input.folder} was neither brought in nor left out and nothing was changed.`,
      )
    yield* sweeping.withPermits(1)(sweep(aside))
    const label = labelOfCopy(input.copyId)
    const name = yield* operationName(label)
    const dir = path.join(aside, name)
    changesHere.add(name)
    const op: Operation = {
      name,
      dir,
      aside,
      copy: valid.copy,
      copyId: input.copyId,
      label,
      copyRoot: valid.real,
      folder: input.folder,
      lifts: [],
      finished: false,
    }
    const started = yield* fileSystem
      .makeDirectory(dir)
      .pipe(Effect.andThen(writeRecord(op)), Effect.result)
    if (started._tag === "Failure") {
      yield* fileSystem.remove(dir, { recursive: true }).pipe(Effect.ignore)
      changesHere.delete(name)
      return yield* refused(
        input.folder,
        `Outer could not write down the change it was about to make to the Task's copy (${started.failure.message}), so ${input.folder} was neither brought in nor left out and nothing was changed.`,
      )
    }
    return op
  })
}

function release(op: Operation) {
  return Effect.sync(() => changesHere.delete(op.name))
}

function finish(op: Operation) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    for (const lift of op.lifts.filter(
      (each) => each.kind !== "lifted" && each.kind !== "made",
    ))
      if (yield* deleteSlot(lift.slot, op.dir)) yield* settled(op, lift)
    if (op.lifts.length > 0) return
    const left = yield* fileSystem
      .readDirectory(op.dir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => ["?"]))
    if (left.every((name) => name === RECORD || name === RECORD_NEXT)) {
      yield* fileSystem.remove(op.dir, { recursive: true }).pipe(Effect.ignore)
      return
    }
    op.finished = true
    yield* recordAfter(op)
  })
}

function lift_(
  op: Operation,
  parent: string,
  name: string,
  kind: Kind,
  at: string,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const from = path.join(parent, name)
    const seen = yield* identity(from)
    if (seen._tag === "None") return null
    const entry: Lift = {
      slot: yield* slotIn(op.dir),
      from,
      at,
      kind,
      failures: 0,
      failingSince: 0,
    }
    yield* recordFirst(op, entry)
    const moved = yield* fileSystem.rename(from, entry.slot).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    const arrived = moved ? yield* identity(entry.slot) : null
    if (
      arrived === null ||
      arrived._tag === "None" ||
      arrived.value.device !== seen.value.device ||
      arrived.value.inode !== seen.value.inode
    ) {
      if (moved) yield* fileSystem.rename(entry.slot, from).pipe(Effect.ignore)
      yield* settled(op, entry)
      return yield* refused(
        op.folder,
        `${op.folder} changed in the Task's copy while it was being changed, so nothing was changed; stop what is changing it and check out again.`,
      )
    }
    const held: Held = { slot: entry.slot, from, seen: arrived.value, entry }
    return held
  })
}

function putBackEach(op: Operation, stack: ReadonlyArray<Held>) {
  return Effect.gen(function* () {
    const missed: Array<Held> = []
    for (const held of [...stack].reverse()) {
      if (yield* place(op, held.entry, held.from))
        yield* settled(op, held.entry)
      else missed.push(held)
    }
    return missed
  })
}

function putBack(op: Operation, stack: ReadonlyArray<Held>) {
  return Effect.gen(function* () {
    const missed = yield* putBackEach(op, stack)
    for (const held of missed.reverse()) {
      if (!op.lifts.includes(held.entry)) continue
      if (
        held.entry.at.includes("/") &&
        (yield* placedThroughCopy(op, held.entry))
      )
        yield* settled(op, held.entry)
      else yield* failed(op, held.entry)
    }
  })
}

function intermediate(held: Held, folder: string, at: string) {
  if (held.seen === null || realFolder(held.seen)) return Effect.void
  return Effect.fail(
    refused(
      folder,
      `${at} is ${held.seen.link ? "a symbolic link" : "not a folder"} in the Task's copy, so ${folder} was neither brought in nor left out and nothing was changed; make ${at} a folder again first.`,
    ),
  )
}

function liftedThrough<E, R>(
  op: Operation,
  stack: Array<Held>,
  body: Effect.Effect<void, E, R>,
) {
  return body.pipe(
    Effect.exit,
    Effect.tap(() => putBack(op, stack)),
    Effect.uninterruptible,
  )
}

export function heldAsideIn(workspaceRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const aside = path.join(workspaceRoot, HELD_ASIDE)
    if ((yield* identity(aside))._tag === "None")
      yield* fileSystem.makeDirectory(aside).pipe(Effect.ignore)
    return aside
  })
}

function keptOf(aside: string, copyId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const label = labelOfCopy(copyId)
    const unread: Array<string> = []
    const leftBehind: Array<LeftBehind> = []
    const kept = path.join(aside, KEPT)
    for (const name of yield* fileSystem
      .readDirectory(kept)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      if (name.startsWith(`${KEPT_UNREAD}${label}-`))
        unread.push(path.join(kept, name))
      if (!name.startsWith(`${KEPT_HELD}${label}-`)) continue
      const record = yield* readKept(path.join(kept, name))
      if (
        record._tag === "Some" &&
        record.value.copyId === copyId &&
        record.value.told !== true &&
        insideParts(record.value.at) !== null
      )
        leftBehind.push({
          at: record.value.at,
          keptAt: path.join(kept, name),
          changes: path.join(kept, name, KEPT_ENTRY),
          relative: path.join(HELD_ASIDE, KEPT, name, KEPT_ENTRY),
          leftOutRecorded: record.value.leftOutRecorded === true,
        })
    }
    return { unread, leftBehind }
  })
}

export function untoldOfCopy(input: {
  readonly heldAside: string
  readonly copyId: string
}) {
  return keptOf(input.heldAside, input.copyId).pipe(
    Effect.map((found) => found.leftBehind),
  )
}

export function keptCopyRetired(input: {
  readonly heldAside: string
  readonly copyId: string
}) {
  const recovered = heldAsideChecked(input.heldAside).pipe(
    Effect.flatMap(({ aside }) => sweeping.withPermits(1)(sweep(aside))),
    Effect.ignore,
  )
  const retired = keptRecords.withPermits(1)(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const kept = path.join(input.heldAside, KEPT)
      const now = yield* Clock.currentTimeMillis
      const label = labelOfCopy(input.copyId)
      for (const name of yield* fileSystem
        .readDirectory(kept)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
        if (
          !name.startsWith(`${KEPT_HELD}${label}-`) &&
          !name.startsWith(`${KEPT_NEWCOMER}${label}-`)
        )
          continue
        const keptAt = path.join(kept, name)
        const record = yield* readKept(keptAt)
        if (
          record._tag === "None" ||
          record.value.copyId !== input.copyId ||
          record.value.retiredAt !== undefined
        )
          continue
        yield* keptRecord({
          keptAt,
          record: { ...record.value, retiredAt: now },
        }).pipe(Effect.ignore)
      }
    }),
  )
  return recovered.pipe(Effect.andThen(retired))
}

function scanOnce(aside: string, copyId: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const label = labelOfCopy(copyId)
    const held: Array<string> = []
    const unread: Array<string> = []
    let vanished = false
    for (const name of yield* fileSystem
      .readDirectory(aside)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      if (!name.startsWith(OPERATION)) continue
      const dir = path.join(aside, name)
      const record = yield* readRecord(dir)
      if (record._tag === "None") {
        if ((yield* identity(dir))._tag === "None") vanished = true
        else if (labelOfName(name) === label) unread.push(dir)
        continue
      }
      if (record.value.copyId !== copyId) continue
      for (const lift of record.value.lifts)
        if (lift.kind === "lifted" || lift.kind === "made")
          if ((yield* identity(lift.slot))._tag === "Some")
            held.push(record.value.folder)
          else if ((yield* identity(dir))._tag === "None") vanished = true
    }
    const found = yield* keptOf(aside, copyId)
    return {
      held,
      unread: [...unread, ...found.unread],
      leftBehind: found.leftBehind,
      vanished,
    }
  })
}

export function heldFromCopy(input: {
  readonly heldAside: string
  readonly copyId: string
}) {
  return Effect.gen(function* () {
    const none: HeldFromCopy = { held: [], unread: [], leftBehind: [] }
    const checked = yield* heldAsideChecked(input.heldAside).pipe(Effect.option)
    if (checked._tag === "None" || input.copyId === "") return none
    const { aside } = checked.value
    return yield* sweeping.withPermits(1)(
      Effect.gen(function* () {
        yield* sweep(aside)
        for (let attempt = 0; attempt < SCAN_TRIES; attempt++) {
          const found = yield* scanOnce(aside, input.copyId)
          if (!found.vanished)
            return {
              held: [...new Set(found.held)],
              unread: found.unread,
              leftBehind: found.leftBehind,
            } satisfies HeldFromCopy
        }
        return {
          held: ["a change that kept moving while Outer looked"],
          unread: [],
          leftBehind: [],
        } satisfies HeldFromCopy
      }),
    )
  })
}

function rewriteKept(
  leftBehind: ReadonlyArray<LeftBehind>,
  change: (record: KeptRecord) => KeptRecord | null,
) {
  return keptRecords.withPermits(1)(
    Effect.gen(function* () {
      const changed: Array<LeftBehind> = []
      for (const each of leftBehind) {
        const record = yield* readKept(each.keptAt)
        if (record._tag === "None") continue
        const next = change(record.value)
        if (next === null) continue
        const written = yield* keptRecord({
          keptAt: each.keptAt,
          record: next,
        }).pipe(Effect.result)
        if (written._tag === "Success") changed.push(each)
      }
      return changed
    }),
  )
}

export function leftBehindTold(leftBehind: ReadonlyArray<LeftBehind>) {
  return Effect.gen(function* () {
    const toldAt = yield* Clock.currentTimeMillis
    const claimed = yield* rewriteKept(leftBehind, (record) =>
      record.told === true ? null : { ...record, told: true, toldAt },
    )
    const release = rewriteKept(claimed, (record) => {
      if (record.toldAt !== toldAt) return null
      const untold: Types.Mutable<KeptRecord> = {
        copy: record.copy,
        copyId: record.copyId,
        at: record.at,
      }
      if (record.retiredAt !== undefined) untold.retiredAt = record.retiredAt
      if (record.leftOutRecorded === true) untold.leftOutRecorded = true
      return untold
    }).pipe(Effect.asVoid, Effect.ignore)
    return { claimed, release }
  })
}

export function leftOutRecordedOn(leftBehind: ReadonlyArray<LeftBehind>) {
  return rewriteKept(leftBehind, (record) =>
    record.leftOutRecorded === true
      ? null
      : { ...record, leftOutRecorded: true },
  ).pipe(Effect.asVoid, Effect.ignore)
}

export function removeFromCopy(input: CopyChange) {
  return Effect.gen(function* () {
    const op = yield* begin(input)
    yield* Effect.gen(function* () {
      const parts = input.folder.split("/")
      const stack: Array<Held> = []
      const done = yield* liftedThrough(
        op,
        stack,
        Effect.gen(function* () {
          let parent = op.copyRoot
          for (const [index, name] of parts.entries()) {
            const last = index === parts.length - 1
            const at = parts.slice(0, index + 1).join("/")
            const held = yield* lift_(
              op,
              parent,
              name,
              last ? "removed" : "lifted",
              at,
            )
            if (held === null || last) return
            stack.push(held)
            yield* intermediate(held, input.folder, at)
            parent = held.slot
          }
        }),
      )
      yield* finish(op)
      if (Exit.isFailure(done)) yield* done
    }).pipe(Effect.ensuring(release(op)))
  })
}

export function bringIntoCopy<E, R>(
  input: CopyChange & {
    readonly fill: (staged: string) => Effect.Effect<void, E, R>
  },
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const op = yield* begin(input)
    yield* Effect.gen(function* () {
      const staged: Lift = {
        slot: yield* slotIn(op.dir),
        from: "",
        at: input.folder,
        kind: "staged",
        failures: 0,
        failingSince: 0,
      }
      yield* recordFirst(op, staged)
      const filled = yield* input.fill(staged.slot).pipe(Effect.exit)
      if (Exit.isFailure(filled)) {
        yield* finish(op)
        yield* filled
        return
      }
      if ((yield* identity(staged.slot))._tag === "None") {
        yield* finish(op)
        return
      }
      const parts = input.folder.split("/")
      const stack: Array<Held> = []
      const placed = yield* liftedThrough(
        op,
        stack,
        Effect.gen(function* () {
          let parent = op.copyRoot
          for (const [index, name] of parts.slice(0, -1).entries()) {
            const at = parts.slice(0, index + 1).join("/")
            const held = yield* lift_(op, parent, name, "lifted", at)
            if (held === null) {
              const made: Lift = {
                slot: yield* slotIn(op.dir),
                from: path.join(parent, name),
                at,
                kind: "made",
                failures: 0,
                failingSince: 0,
              }
              yield* recordFirst(op, made)
              yield* fileSystem
                .makeDirectory(made.slot)
                .pipe(
                  Effect.mapError((cause) =>
                    refused(
                      input.folder,
                      `${input.folder} could not be brought into the Task's copy (${cause.message}), so nothing was changed.`,
                    ),
                  ),
                )
              stack.push({
                slot: made.slot,
                from: made.from,
                seen: null,
                entry: made,
              })
              parent = made.slot
              continue
            }
            stack.push(held)
            yield* intermediate(held, input.folder, at)
            parent = held.slot
          }
          const into = path.join(parent, parts.at(-1) ?? "")
          const replaced = yield* lift_(
            op,
            parent,
            parts.at(-1) ?? "",
            "replaced",
            input.folder,
          )
          if (yield* place(op, staged, into)) {
            yield* settled(op, staged)
            return
          }
          if (replaced !== null && (yield* place(op, replaced.entry, into)))
            yield* settled(op, replaced.entry)
          yield* refused(
            input.folder,
            `${input.folder} could not be put into the Task's copy, so it was not brought in; check out again.`,
          )
        }),
      )
      yield* finish(op)
      if (Exit.isFailure(placed)) yield* placed
    }).pipe(Effect.ensuring(release(op)))
  })
}

function folded(name: string) {
  return name.normalize("NFC").toUpperCase().toLowerCase()
}

export function leftOutMismatch(root: string, folders: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    for (const folder of folders) {
      const parts = folder.split("/")
      let walked = root
      for (const [index, part] of parts.entries()) {
        const shown = parts.slice(0, index + 1).join("/")
        const names = yield* fileSystem
          .readDirectory(walked)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        if (!names.includes(part)) {
          const held = NAMES_FOLD
            ? names.find((name) => folded(name) === folded(part))
            : undefined
          if (held !== undefined)
            return `${shown} is not the folder's name here: the Space's folder has ${[...parts.slice(0, index), held].join("/")}, which differs in letter case or Unicode form`
          break
        }
        walked = path.join(walked, part)
        const seen = yield* identity(walked)
        if (seen._tag === "Some" && seen.value.link)
          return `${shown} is a symbolic link in the Space's folder here`
      }
    }
    return null
  })
}
