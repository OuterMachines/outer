import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { inArray } from "drizzle-orm"
import { Clock, Effect, FileSystem, Path, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { platform } from "#outer/fleet/harness-carry-platform"
import { resolveOuterRuntimeRoots } from "#outer/runtime/storage-roots"

const LEFT_BEHIND_FILE = "left-behind.json"

const LeftBehindSchema = Schema.fromJsonString(
  Schema.Struct({ note: Schema.String, at: Schema.String }),
)

const noteFileOf = (taskId: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const roots = yield* resolveOuterRuntimeRoots
    return path.join(
      roots.dataRoot,
      "harness-sessions",
      yield* sha256Hex([taskId]),
      LEFT_BEHIND_FILE,
    )
  })

export function folderNamesOf(folderIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (folderIds.length === 0) return new Map<string, string>()
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select({
        folderId: outerSpaceFolders.folderId,
        displayName: outerSpaceFolders.displayName,
      })
      .from(outerSpaceFolders)
      .where(inArray(outerSpaceFolders.folderId, [...folderIds]))
      .all()
    return new Map(rows.map((row) => [row.folderId, row.displayName]))
  }).pipe(Effect.orElseSucceed(() => new Map<string, string>()))
}

function namedFolders(names: ReadonlyArray<string>) {
  return names.length === 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`
}

function leftBehindNote(input: {
  readonly fromComputer: string
  readonly folders: ReadonlyArray<string>
  readonly session: boolean
}) {
  const what = input.session
    ? `without its harness session or its copy of ${namedFolders(input.folders)}`
    : `without its copy of ${namedFolders(input.folders)}`
  return `This Task came to this computer from ${input.fromComputer} ${what}: what it wrote in that copy there stayed on ${input.fromComputer} and is not here, so those files here are the Space folder's version.`
}

export type KindChangedPath = {
  readonly path: string
  readonly beside: string | null
}

const listed = (paths: ReadonlyArray<string>) =>
  `${paths.slice(0, 8).join(", ")}${paths.length > 8 ? ` and ${paths.length - 8} more` : ""}`

function notTakenUpNote(input: {
  readonly fromComputer: string
  readonly folders: ReadonlyArray<string>
  readonly sideBySide: ReadonlyArray<string>
  readonly kindChanged: ReadonlyArray<KindChangedPath>
}) {
  const both =
    input.sideBySide.length === 0
      ? ""
      : ` Files both computers changed take the version the Task brought back, with this computer's kept beside it: ${listed(input.sideBySide)}.`
  const keptBeside = input.kindChanged.flatMap((changed) =>
    changed.beside === null ? [] : [`${changed.path} as ${changed.beside}`],
  )
  const replaced = input.kindChanged.flatMap((changed) =>
    changed.beside === null ? [changed.path] : [],
  )
  const kinds =
    input.kindChanged.length === 0
      ? ""
      : ` Where one computer has a folder and the other a file at the same path, the version the Task brought back is in place${keptBeside.length === 0 ? "" : `, with what this computer changed there kept beside it: ${listed(keptBeside)}`}${replaced.length === 0 ? "" : `${keptBeside.length === 0 ? "" : ";"} this computer had not changed ${listed(replaced)}`}.`
  return `The copy of ${namedFolders(input.folders)} this Task brought back from ${input.fromComputer} was merged into this computer's copy, which kept the edits it made here before the Task went there, so both computers' edits are in the copy here.${both}${kinds}`
}

function keptAsItWasNote(input: {
  readonly fromComputer: string
  readonly folders: ReadonlyArray<string>
}) {
  return `What this Task did in its copy of ${namedFolders(input.folders)} on ${input.fromComputer} has not reached this computer, so that copy here is as this Task left it here.`
}

export function keepTakenUpNote(input: {
  readonly taskId: string
  readonly fromComputer: string
  readonly leftBehind: ReadonlyArray<string>
  readonly session: boolean
  readonly keptAsItWas: ReadonlyArray<string>
  readonly merged: {
    readonly folders: ReadonlyArray<string>
    readonly sideBySide: ReadonlyArray<string>
    readonly kindChanged: ReadonlyArray<KindChangedPath>
  }
}) {
  const { fromComputer } = input
  const notes = [
    ...(input.leftBehind.length === 0
      ? []
      : [
          leftBehindNote({
            fromComputer,
            folders: input.leftBehind,
            session: input.session,
          }),
        ]),
    ...(input.keptAsItWas.length === 0
      ? []
      : [keptAsItWasNote({ fromComputer, folders: input.keptAsItWas })]),
    ...(input.merged.folders.length === 0
      ? []
      : [notTakenUpNote({ fromComputer, ...input.merged })]),
  ]
  if (notes.length === 0) return Effect.void
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = yield* noteFileOf(input.taskId)
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
      yield* fileSystem.writeFileString(
        file,
        JSON.stringify({
          note: notes.join(" "),
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        }),
      )
    }),
  ).pipe(Effect.ignore)
}

type OlderState = {
  readonly computer: string
  readonly why: string
  readonly goesOnFrom: string
}

function olderNote(older: OlderState) {
  return `What this Task did on ${older.computer} after it last left its state for another computer did not come with it (${older.why}), so it goes on from what ${older.goesOnFrom} held for it; anything it did on ${older.computer} since stayed there.`
}

function stayedNote(input: {
  readonly fromComputer: string
  readonly session: boolean
  readonly values: boolean
  readonly checkouts: boolean
  readonly folders: ReadonlyArray<string>
  readonly older: OlderState | null
}) {
  const older = input.older === null ? [] : [olderNote(input.older)]
  if (
    !input.session &&
    !input.values &&
    !input.checkouts &&
    input.folders.length === 0
  )
    return older.join(" ")
  const without = [
    ...(input.session
      ? [
          "its harness session, so it goes on here from Outer's record of its conversation",
        ]
      : []),
    ...(input.values
      ? ["the values it stored, so its programs run here without them"]
      : []),
    ...(input.checkouts
      ? [
          "the places it had checked its copies out in, so it checks them out again here",
        ]
      : []),
    ...(input.folders.length === 0
      ? []
      : [
          `its copy of ${namedFolders(input.folders)}: what it wrote in that copy stayed on ${input.fromComputer} and is not here, so those files here are the Space folder's version`,
        ]),
  ]
  return [
    `This Task came to this computer from ${input.fromComputer} without ${without.join("; and without ")}.`,
    ...older,
  ].join(" ")
}

export function keepStayedNote(input: {
  readonly taskId: string
  readonly fromComputer: string
  readonly session: boolean
  readonly values: boolean
  readonly checkouts: boolean
  readonly folders: ReadonlyArray<string>
  readonly older: OlderState | null
}) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = yield* noteFileOf(input.taskId)
      if (
        !input.session &&
        !input.values &&
        !input.checkouts &&
        input.folders.length === 0 &&
        input.older === null
      ) {
        yield* fileSystem.remove(file, { force: true })
        return
      }
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
      yield* fileSystem.writeFileString(
        file,
        JSON.stringify({
          note: stayedNote(input),
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        }),
      )
    }),
  ).pipe(Effect.ignore)
}

export function keepCarryPendingNote(input: {
  readonly taskId: string
  readonly fromComputer: string
  readonly why: "feed" | "fetch"
}) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = yield* noteFileOf(input.taskId)
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
      const late =
        input.why === "feed"
          ? "this computer's copy of the feed had not yet reached the moment it took the Task"
          : "it was still on its way from the lead when this turn started"
      yield* fileSystem.writeFileString(
        file,
        JSON.stringify({
          note: `This Task came to this computer from ${input.fromComputer} before what it did there arrived: ${late}. So this turn goes on from Outer's record of its conversation, without the harness session it had there; the values it stored and its copies of Folders follow once they arrive.`,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        }),
      )
    }),
  ).pipe(Effect.ignore)
}

export function carryLeftBehind(taskId: string) {
  return platform(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const file = yield* noteFileOf(taskId)
      const text = yield* fileSystem.readFileString(file)
      return yield* Schema.decodeUnknownEffect(LeftBehindSchema)(text)
    }),
  ).pipe(Effect.orElseSucceed(() => undefined))
}
