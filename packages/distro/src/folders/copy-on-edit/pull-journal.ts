import {
  copyOutOfTaskCopy,
  holdTaskCopyDirectory,
  holdTaskCopyFile,
  linkInTaskCopy,
  makeTaskCopyDirectory,
  moveIntoTaskCopy,
  removeEmptyTaskCopyDirectory,
  removeTaskCopyEntry,
  taskCopyContent,
  type TaskCopyContent,
} from "@outer/services/sandbox/task-copy-entry"
import { Cause, Data, Effect, Exit, FileSystem, Path, Schema } from "effect"
import {
  decodeEditCopyBase,
  type EditCopy,
  type EditCopyBase,
  encodeEditCopyBase,
  recordPulled,
} from "#outer/folders/copy-on-edit/copies"

const TASK_PULLS = "task-pulls"

const JOURNAL = "journal.json"

const JournalEntrySchema = Schema.Struct({
  path: Schema.String,
  was: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("absent") }),
    Schema.Struct({ kind: Schema.Literal("held"), at: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("moved"), at: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("symlink"), target: Schema.String }),
  ]),
  put: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("directory") }),
      Schema.Struct({ kind: Schema.Literal("symlink"), target: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("file"), at: Schema.String }),
    ]),
  ),
})

const JournalSchema = Schema.Struct({
  copyId: Schema.String,
  root: Schema.String,
  entries: Schema.Array(JournalEntrySchema),
  made: Schema.Array(Schema.String),
  data: Schema.Array(Schema.String),
  pulled: Schema.NullOr(Schema.Struct({ base: Schema.NullOr(Schema.String) })),
})

type Journal = typeof JournalSchema.Type

const encodeJournal = Schema.encodeEffect(Schema.fromJsonString(JournalSchema))
const decodeJournal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(JournalSchema),
)

const unsettledJournals = new Set<string>()

export class PullNotApplied extends Data.TaggedError("PullNotApplied")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type PulledContent =
  | { readonly kind: "absent" }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly content:
        | { readonly from: string }
        | { readonly bytes: Uint8Array }
      readonly executable: boolean
    }

export type PullChange = {
  readonly path: string
  readonly was: TaskCopyContent
  readonly becomes: PulledContent
  readonly dropEmptied: ReadonlyArray<string>
}

export function pullsFolderOf(path: Path.Path, heldAside: string) {
  return path.join(path.dirname(path.dirname(heldAside)), TASK_PULLS)
}

function journalFolder(path: Path.Path, pulls: string, copyId: string) {
  return path.join(pulls, encodeURIComponent(copyId))
}

function writeJournal(folder: string, journal: Journal) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const written = path.join(folder, `${JOURNAL}.writing`)
    yield* fileSystem.writeFileString(written, yield* encodeJournal(journal))
    yield* fileSystem.rename(written, path.join(folder, JOURNAL))
  })
}

function heldAt(path: Path.Path, folder: string, name: string) {
  return path.join(folder, "before", name)
}

function stagedAt(path: Path.Path, folder: string, name: string) {
  return path.join(folder, "after", name)
}

const DATA_WAS_ABSENT = "absent"
const DATA_WAS_THERE = "there"

function takenOut(
  folder: string,
  root: string,
  entry: Journal["entries"][number],
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const relative = entry.path
    const { put } = entry
    if (put === null) return
    if (put.kind === "directory") {
      yield* removeEmptyTaskCopyDirectory({ root, relative })
      return
    }
    const now = yield* taskCopyContent({ root, relative })
    const ours =
      put.kind === "symlink"
        ? now.kind === "symlink" && now.target === put.target
        : now.kind === "file" &&
          !(yield* fileSystem.exists(stagedAt(path, folder, put.at)))
    if (ours) yield* removeTaskCopyEntry({ root, relative })
  })
}

function dataAt(path: Path.Path, folder: string, index: number) {
  return path.join(folder, "data", String(index))
}

function putBack(folder: string, journal: Journal) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = journal.root
    for (const entry of journal.entries.toReversed())
      if (entry.was.kind === "absent") yield* takenOut(folder, root, entry)
    for (const entry of journal.entries.toReversed()) {
      const relative = entry.path
      const { was } = entry
      if (was.kind === "absent") continue
      if (was.kind === "symlink") {
        const now = yield* taskCopyContent({ root, relative })
        if (now.kind !== "symlink" || now.target !== was.target)
          yield* linkInTaskCopy({ root, relative, target: was.target })
      } else {
        const from = heldAt(path, folder, was.at)
        if (yield* fileSystem.exists(from))
          yield* moveIntoTaskCopy({ root, relative, from })
      }
    }
    for (const made of journal.made.toReversed())
      yield* removeEmptyTaskCopyDirectory({ root, relative: made })
    for (const [index, relative] of journal.data.entries()) {
      const marker = `${dataAt(path, folder, index)}.saved`
      if (!(yield* fileSystem.exists(marker))) continue
      const from = dataAt(path, folder, index)
      if ((yield* fileSystem.readFileString(marker)) === DATA_WAS_ABSENT)
        yield* removeTaskCopyEntry({ root, relative })
      else if (yield* fileSystem.exists(from))
        yield* moveIntoTaskCopy({ root, relative, from })
    }
  })
}

function recordedPull(copyId: string, base: string | null) {
  return Effect.gen(function* () {
    yield* recordPulled({
      copyId,
      base: base === null ? null : yield* decodeEditCopyBase(base),
    })
  })
}

function settleJournal(folder: string) {
  return settledJournal(folder).pipe(
    Effect.onExit((exit) =>
      Effect.sync(() => {
        if (Exit.isSuccess(exit)) unsettledJournals.delete(folder)
        else unsettledJournals.add(folder)
      }),
    ),
  )
}

function settledJournal(folder: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(folder, JOURNAL)
    if (!(yield* fileSystem.exists(file))) {
      yield* fileSystem.remove(folder, { recursive: true, force: true })
      return "nothing" as const
    }
    const journal = yield* decodeJournal(yield* fileSystem.readFileString(file))
    if (journal.pulled !== null)
      yield* recordedPull(journal.copyId, journal.pulled.base)
    else if (yield* fileSystem.exists(journal.root)) {
      yield* putBack(folder, journal)
      yield* writeJournal(folder, {
        ...journal,
        entries: [],
        made: [],
        data: [],
      })
    }
    yield* fileSystem.remove(folder, { recursive: true, force: true })
    return "settled" as const
  })
}

function unfinishedPullOf(input: {
  readonly pulls: string
  readonly copyId: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = journalFolder(path, input.pulls, input.copyId)
    if (!(yield* fileSystem.exists(folder))) return "nothing" as const
    const settled = yield* settleJournal(folder)
    yield* saidSettled(folder, settled)
    return settled
  })
}

function saidSettled(folder: string, settled: "nothing" | "settled") {
  return settled === "nothing"
    ? Effect.void
    : Effect.logWarning(
        "A pull into a Task's copy had stopped part way; the copy is as it was before that pull, or has the whole of it.",
        { journal: folder },
      )
}

function settleEach(folders: ReadonlyArray<string>) {
  return Effect.forEach(
    folders,
    (folder) =>
      settleJournal(folder).pipe(
        Effect.flatMap((settled) => saidSettled(folder, settled)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "A Task's copy could not be put back after a pull that stopped part way; Outer tries again when the copy is next opened.",
                { journal: folder, cause },
              ),
        ),
      ),
    { discard: true },
  )
}

export function settlePullsAtStart(pulls: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const held = yield* fileSystem
      .readDirectory(pulls)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    yield* settleEach(held.map((name) => path.join(pulls, name)))
  })
}

export const settlePullsLeftUndone = Effect.suspend(() =>
  settleEach([...unsettledJournals]),
)

function stage(folder: string, changes: ReadonlyArray<PullChange>) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Effect.forEach(
      changes,
      (change, index) => {
        const becomes = change.becomes
        if (becomes.kind !== "file") return Effect.void
        const at = stagedAt(path, folder, String(index))
        const mode = becomes.executable ? 0o755 : 0o644
        return (
          "from" in becomes.content
            ? fileSystem.copyFile(becomes.content.from, at)
            : fileSystem.writeFile(at, becomes.content.bytes)
        ).pipe(Effect.andThen(fileSystem.chmod(at, mode)))
      },
      { concurrency: 8, discard: true },
    )
  })
}

function madeFolders(root: string, changes: ReadonlyArray<PullChange>) {
  return Effect.gen(function* () {
    const known = new Map<string, boolean>()
    for (const change of changes) {
      if (change.becomes.kind === "absent") continue
      const parts = change.path.split("/")
      const depths =
        change.becomes.kind === "directory" ? parts.length : parts.length - 1
      for (let depth = 1; depth <= depths; depth += 1) {
        const folder = parts.slice(0, depth).join("/")
        if (known.has(folder)) continue
        const there = yield* taskCopyContent({ root, relative: folder })
        known.set(folder, there.kind !== "directory")
      }
    }
    return [...known].flatMap(([folder, made]) => (made ? [folder] : [])).sort()
  })
}

function setAside(
  folder: string,
  root: string,
  changes: ReadonlyArray<PullChange>,
) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const replaced = new Set(
      changes.flatMap((change) =>
        change.becomes.kind === "absent" ? [change.path.toLowerCase()] : [],
      ),
    )
    for (const [index, change] of changes.entries()) {
      const to = heldAt(path, folder, String(index))
      if (change.was.kind === "file")
        yield* holdTaskCopyFile({
          root,
          relative: change.path,
          stamp: change.was.stamp,
          to,
        })
      else if (change.was.kind === "directory")
        yield* holdTaskCopyDirectory({ root, relative: change.path, to })
      else {
        const now = yield* taskCopyContent({ root, relative: change.path })
        const same =
          change.was.kind === "symlink"
            ? now.kind === "symlink" && now.target === change.was.target
            : now.kind === "absent" ||
              now.kind === "blocked" ||
              replaced.has(change.path.toLowerCase())
        if (!same)
          return yield* new PullNotApplied({
            message: `${change.path} changed while it was pulled.`,
          })
      }
    }
    return yield* Effect.void
  })
}

function apply(
  folder: string,
  root: string,
  changes: ReadonlyArray<PullChange>,
) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    for (const change of changes)
      if (change.becomes.kind === "absent")
        yield* removeTaskCopyEntry({ root, relative: change.path })
    for (const change of changes)
      for (const relative of change.dropEmptied)
        if (!(yield* removeEmptyTaskCopyDirectory({ root, relative }))) break
    for (const [index, change] of changes.entries()) {
      const relative = change.path
      const { becomes } = change
      if (becomes.kind === "directory") {
        yield* removeTaskCopyEntry({ root, relative })
        yield* makeTaskCopyDirectory({ root, relative })
      } else if (becomes.kind === "symlink")
        yield* linkInTaskCopy({ root, relative, target: becomes.target })
      else if (becomes.kind === "file")
        yield* moveIntoTaskCopy({
          root,
          relative,
          from: stagedAt(path, folder, String(index)),
        })
    }
  })
}

export function pulledAllOrNothing<E, R>(input: {
  readonly pulls: string
  readonly copy: Pick<EditCopy, "copyId" | "path">
  readonly changes: ReadonlyArray<PullChange>
  readonly data: ReadonlyArray<string>
  readonly moveBase: Effect.Effect<EditCopyBase | null, E, R>
}) {
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { changes, copy } = input
      const root = copy.path
      const folder = journalFolder(path, input.pulls, copy.copyId)
      yield* fileSystem.remove(folder, { recursive: true, force: true })
      for (const part of ["before", "after", "data"])
        yield* fileSystem.makeDirectory(path.join(folder, part), {
          recursive: true,
        })
      const journal: Journal = {
        copyId: copy.copyId,
        root,
        entries: changes.map((change, index) => ({
          path: change.path,
          was:
            change.was.kind === "file"
              ? { kind: "held" as const, at: String(index) }
              : change.was.kind === "directory"
                ? { kind: "moved" as const, at: String(index) }
                : change.was.kind === "symlink"
                  ? { kind: "symlink" as const, target: change.was.target }
                  : { kind: "absent" as const },
          put:
            change.becomes.kind === "absent"
              ? null
              : change.becomes.kind === "file"
                ? { kind: "file" as const, at: String(index) }
                : change.becomes,
        })),
        made: yield* madeFolders(root, changes),
        data: [...input.data],
        pulled: null,
      }
      const work = Effect.gen(function* () {
        yield* stage(folder, changes)
        yield* writeJournal(folder, journal)
        for (const [index, relative] of journal.data.entries()) {
          const to = dataAt(path, folder, index)
          yield* copyOutOfTaskCopy({ root, relative, to })
          yield* fileSystem.writeFileString(
            `${to}.saved`,
            (yield* fileSystem.exists(to)) ? DATA_WAS_THERE : DATA_WAS_ABSENT,
          )
        }
        yield* setAside(folder, root, changes)
        yield* apply(folder, root, changes)
        const moved = yield* input.moveBase
        const base = moved === null ? null : yield* encodeEditCopyBase(moved)
        yield* writeJournal(folder, { ...journal, pulled: { base } })
        return base
      })
      const base = yield* work.pipe(
        Effect.catchCause((cause) =>
          settleAfterFailure(folder, copy.copyId).pipe(
            Effect.andThen(Effect.failCause(cause)),
          ),
        ),
      )
      yield* recordedPull(copy.copyId, base)
      yield* fileSystem
        .remove(folder, { recursive: true, force: true })
        .pipe(Effect.ignore)
    }),
  )
}

function settleAfterFailure(folder: string, copyId: string) {
  return settleJournal(folder).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A pull into a Task's copy failed and the copy could not be put back yet; Outer tries again when the copy is next opened.",
        { copyId, cause },
      ),
    ),
  )
}

export function withUnfinishedPullSettled(input: {
  readonly heldAside: string
  readonly copyId: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* unfinishedPullOf({
      pulls: pullsFolderOf(path, input.heldAside),
      copyId: input.copyId,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Task's copy could not be put back after a pull that stopped part way; Outer tries again when the copy is next opened.",
            { copyId: input.copyId, cause },
          ).pipe(Effect.as("undone" as const)),
    ),
  )
}
