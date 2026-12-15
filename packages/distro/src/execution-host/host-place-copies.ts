import {
  FolderLogicalMaterializationEntrySchema,
  FolderWorkspaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  placeError,
  type PlaceCopies,
  type PlaceError,
  type PlaceCopyAt,
  type PlaceCopyEntry,
  type PlaceCopyMade,
} from "@outer/services/place"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  captureFolderTreeEntries,
  type RememberedFiles,
  folderLogicalWorkspaceFromEntries,
  writeFolderTreeEntries,
} from "@outer/services/sandbox"
import { removeTaskCopyEntry } from "@outer/services/sandbox/task-copy-entry"
import { BEFORE_CHECKOUT_SUFFIX } from "@outer/gate/contracts/space-folders"
import { layer as platformLayer } from "#outer/crypto/platform/bun-services"
import { underAny } from "#outer/folders/copy-on-edit/place-copies"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { ignoredBelow } from "#outer/folders/managed-ignored-paths"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

type HostCopy = {
  readonly root: string
  readonly record: string
  readonly at: PlaceCopyAt | undefined
  readonly logicalTarget: string
  readonly base: Map<string, PlaceCopyEntry>
  readonly remembered: RememberedFiles
  opening: Map<string, PlaceCopyEntry> | null
  readonly captures: Map<string, Map<string, PlaceCopyEntry>>
  recordLines: number
}

type Changes = {
  readonly entries: ReadonlyArray<PlaceCopyEntry>
  readonly removed: ReadonlyArray<string>
}

const READ_CHUNK_BYTES = 1_048_576
const CAPTURES_KEPT = 4

function listingSince(copy: HostCopy, since: string | null | undefined) {
  const asked = since ?? null
  return asked === null ? copy.opening : (copy.captures.get(asked) ?? null)
}

function keptCapture(
  copy: HostCopy,
  cursor: string,
  next: Map<string, PlaceCopyEntry>,
) {
  copy.opening = null
  copy.captures.set(cursor, next)
  for (const oldest of copy.captures.keys()) {
    if (copy.captures.size <= CAPTURES_KEPT) break
    copy.captures.delete(oldest)
  }
}

function latestCapture(copy: HostCopy) {
  let latest = copy.opening
  for (const listing of copy.captures.values()) latest = listing
  return latest
}

const decodeBaseRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      entries: Schema.Array(FolderLogicalMaterializationEntrySchema),
      removed: Schema.Array(Schema.String),
    }),
  ),
)

const BASE_RECORD_LINES = 256

const baseRecordLine = (changes: Changes) =>
  `${JSON.stringify({ entries: changes.entries, removed: changes.removed })}\n`

function madeAgainst(
  base: ReadonlyMap<string, PlaceCopyEntry>,
  captured: ReadonlyArray<PlaceCopyEntry>,
): PlaceCopyMade {
  const onDisk = new Map(captured.map((entry) => [entry.path, entry]))
  const entries = captured.filter(
    (entry) => !sameEntry(base.get(entry.path), entry),
  )
  const removed = [...base.keys()].filter((path) => !onDisk.has(path))
  return {
    entries,
    removed,
    was: new Map(
      [...entries.map((entry) => entry.path), ...removed].map((path) => [
        path,
        base.get(path),
      ]),
    ),
  }
}

const ASIDE_TRIES = 64

const entryKind = (entry: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (Option.isSome(yield* fileSystem.readLink(entry).pipe(Effect.option)))
      return "link" as const
    const info = yield* fileSystem.stat(entry).pipe(Effect.option)
    return Option.isNone(info)
      ? ("missing" as const)
      : info.value.type === "Directory"
        ? ("directory" as const)
        : ("file" as const)
  })

const freeAside = (entry: string) =>
  Effect.gen(function* () {
    for (let attempt = 1; attempt <= ASIDE_TRIES; attempt++) {
      const aside = `${entry}${BEFORE_CHECKOUT_SUFFIX}${attempt === 1 ? "" : `-${String(attempt)}`}`
      if ((yield* entryKind(aside)) === "missing") return Option.some(aside)
    }
    return Option.none<string>()
  })

const setAside = (entry: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const aside = yield* freeAside(entry)
    if (Option.isNone(aside))
      return yield* Effect.fail(
        new Error(
          `Too many earlier folders were set aside at ${entry}, so the Task's copy was not put there.`,
        ),
      )
    return yield* fileSystem.rename(entry, aside.value)
  })

export const placeTaskFolder = (folder: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const kind = yield* entryKind(folder)
    if (kind === "directory") return
    if (kind === "link") yield* fileSystem.remove(folder)
    else if (kind === "file") yield* setAside(folder)
    yield* fileSystem.makeDirectory(folder, { recursive: true })
  })

const heldRealRoot = (copy: Pick<HostCopy, "root" | "at">) =>
  Effect.gen(function* () {
    const at = copy.at
    if (at === undefined) return
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const real =
      (yield* entryKind(at.folder)) === "directory" &&
      (yield* entryKind(copy.root)) === "directory" &&
      (yield* fileSystem.realPath(copy.root)) ===
        path.join(yield* fileSystem.realPath(at.folder), at.name)
    if (!real)
      yield* Effect.fail(
        new Error(
          `${copy.root} is no longer the Task's copy: something replaced it, so the copy is not followed there.`,
        ),
      )
  })

const failed = (cause: unknown) =>
  placeError({
    code: "validation_failed",
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  })

function sameEntry(
  left: PlaceCopyEntry | undefined,
  right: PlaceCopyEntry | undefined,
) {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === "file" && right.kind === "file")
    return left.contentDigest === right.contentDigest
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return true
}

function withChanges(base: Map<string, PlaceCopyEntry>, changes: Changes) {
  const folders = new Set(
    changes.removed.filter((removed) => {
      const held = base.get(removed)
      return held === undefined || held.kind === "directory"
    }),
  )
  for (const removed of changes.removed) base.delete(removed)
  if (folders.size > 0)
    for (const path of base.keys())
      if (underAny(path, folders)) base.delete(path)
  for (const entry of changes.entries) base.set(entry.path, entry)
}

export const hostCopyRoot = Symbol("hostCopyRoot")

export type LocalPlaceCopies = PlaceCopies & {
  readonly [hostCopyRoot]?: (key: string) => Effect.Effect<string, PlaceError>
}

export const makeHostPlaceCopies = (input: {
  readonly folder: string
  readonly content: FolderContentStore
}): LocalPlaceCopies => {
  const held = new Map<string, HostCopy>()
  const hashedOf = (key: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const crypto = yield* Crypto.Crypto
      const named = Hex.encode(
        yield* crypto.digest(
          "SHA-256",
          new TextEncoder().encode(`${input.folder}\u0000${key}`),
        ),
      ).slice(0, 24)
      return path.join(input.folder, named)
    })
  const placesOf = (key: string, at: PlaceCopyAt | undefined) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const hashed = yield* hashedOf(key)
      return {
        root: at === undefined ? hashed : path.join(at.folder, at.name),
        record: `${hashed}.base`,
      }
    })
  const recorded = (copy: HostCopy, changes: Changes) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const record = copy.record
      if (copy.recordLines < BASE_RECORD_LINES) {
        yield* fileSystem.writeFileString(record, baseRecordLine(changes), {
          flag: "a",
        })
        copy.recordLines += 1
        return
      }
      yield* fileSystem.writeFileString(
        `${record}.next`,
        baseRecordLine({ entries: [...copy.base.values()], removed: [] }),
      )
      yield* fileSystem.rename(`${record}.next`, record)
      copy.recordLines = 1
    })
  const copyOf = (key: string) =>
    Effect.suspend(() => {
      const found = held.get(key)
      return found === undefined
        ? Effect.fail(
            new Error(
              "This place holds no copy of that folder, so it cannot take its changes.",
            ),
          )
        : heldRealRoot(found).pipe(Effect.as(found))
    })
  const onDisk = (copy: HostCopy, relative: string) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const target = path.join(copy.root, ...relative.split("/"))
      const link = yield* fileSystem.readLink(target).pipe(Effect.option)
      if (Option.isSome(link)) {
        const symlink: PlaceCopyEntry = {
          kind: "symlink",
          path: relative,
          target: link.value,
        }
        return symlink
      }
      const info = yield* fileSystem.stat(target).pipe(Effect.option)
      if (Option.isNone(info)) return undefined
      if (info.value.type === "Directory") {
        const directory: PlaceCopyEntry = {
          kind: "directory",
          path: relative,
          mode: info.value.mode & 0o777,
        }
        return directory
      }
      const stored = yield* input.content.importFile(target)
      const file: PlaceCopyEntry = {
        kind: "file",
        path: relative,
        mode: info.value.mode & 0o777,
        contentDigest: stored.contentDigest,
        byteLength: stored.byteLength,
      }
      return file
    })
  const apply = (copy: HostCopy, changes: Changes) =>
    Effect.gen(function* () {
      for (const removed of changes.removed)
        yield* removeTaskCopyEntry({ root: copy.root, relative: removed })
      yield* writeFolderTreeEntries({
        root: copy.root,
        entries: changes.entries,
        content: input.content,
      })
      withChanges(copy.base, changes)
      yield* recorded(copy, changes)
    })
  return {
    [hostCopyRoot]: (key) =>
      copyOf(key).pipe(
        Effect.map((copy) => copy.root),
        Effect.provide(platformLayer),
        Effect.mapError(failed),
      ),
    laysOutIn: () => true,
    open: (copy) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const { root, record } = yield* placesOf(copy.key, copy.at)
        if (copy.at !== undefined) {
          yield* fileSystem.makeDirectory(input.folder, { recursive: true })
          yield* placeTaskFolder(copy.at.folder)
          const there = yield* entryKind(root)
          if (
            there === "link" ||
            there === "file" ||
            (there === "directory" && !(yield* fileSystem.exists(record)))
          )
            yield* setAside(root)
        }
        const fresh = Effect.gen(function* () {
          yield* removeSealedTree(root)
          yield* fileSystem.makeDirectory(root, { recursive: true })
          yield* writeFolderTreeEntries({
            root,
            entries: copy.entries,
            content: input.content,
          })
        })
        const reused = yield* fileSystem.exists(root)
        if (reused)
          yield* writeFolderTreeEntries({
            root,
            entries: copy.entries,
            content: input.content,
          }).pipe(Effect.catch(() => fresh))
        else yield* fresh
        yield* heldRealRoot({ root, at: copy.at })
        yield* fileSystem.writeFileString(
          record,
          baseRecordLine({ entries: copy.entries, removed: [] }),
        )
        const opened: HostCopy = {
          root,
          record,
          at: copy.at,
          logicalTarget: copy.logicalTarget,
          base: new Map(copy.entries.map((entry) => [entry.path, entry])),
          remembered: { files: new Map(), stored: input.content.has },
          opening: new Map(copy.entries.map((entry) => [entry.path, entry])),
          captures: new Map(),
          recordLines: 1,
        }
        held.set(copy.key, opened)
        return { root, reused }
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    update: (key, changes) =>
      Effect.gen(function* () {
        const copy = yield* copyOf(key)
        const touched = [
          ...new Set([
            ...changes.entries.map((entry) => entry.path),
            ...changes.removed,
          ]),
        ]
        const wanted = new Map(
          changes.entries.map((entry) => [entry.path, entry]),
        )
        const clashes: Array<string> = []
        for (const relative of touched) {
          const there = yield* onDisk(copy, relative)
          if (
            !sameEntry(copy.base.get(relative), there) &&
            !sameEntry(wanted.get(relative), there)
          )
            clashes.push(relative)
        }
        if (clashes.length > 0)
          return { kind: "clash" as const, paths: clashes }
        yield* apply(copy, changes)
        return { kind: "applied" as const }
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    hold: (key, changes) =>
      Effect.gen(function* () {
        const copy = yield* copyOf(key)
        withChanges(copy.base, changes)
        yield* recorded(copy, changes)
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    capture: (key, since) =>
      Effect.gen(function* () {
        const copy = yield* copyOf(key)
        const ignored = ignoredBelow(copy.root)
        const before = listingSince(copy, since)
        const latest = latestCapture(copy)
        const next = new Map<string, PlaceCopyEntry>()
        for (const entry of yield* captureFolderTreeEntries({
          root: copy.root,
          content: input.content,
          remembered: copy.remembered,
          ignored,
        })) {
          const known = latest?.get(entry.path)
          next.set(
            entry.path,
            known !== undefined && sameEntry(known, entry) ? known : entry,
          )
        }
        const changed =
          before !== null
            ? [...next.values()].filter(
                (entry) => !sameEntry(before.get(entry.path), entry),
              )
            : [...next.values()]
        const removed =
          before === null
            ? []
            : yield* Effect.filter(
                [...before.values()].filter((known) => !next.has(known.path)),
                (gone) =>
                  ignored(gone.path, gone.kind === "directory").pipe(
                    Effect.map((leftOut) => !leftOut),
                  ),
              ).pipe(Effect.map((gone) => gone.map((entry) => entry.path)))
        const crypto = yield* Crypto.Crypto
        const cursor = `host:${Hex.encode(
          yield* crypto.digest(
            "SHA-256",
            new TextEncoder().encode(
              `${key}\u0000${String(since)}\u0000${yield* crypto.randomUUIDv4}`,
            ),
          ),
        )}`
        keptCapture(copy, cursor, next)
        return {
          workspaceId: yield* Schema.decodeUnknownEffect(
            FolderWorkspaceIdSchema,
          )(key),
          materializations: yield* folderLogicalWorkspaceFromEntries({
            logicalTarget: copy.logicalTarget,
            entries: changed,
          }),
          cursor,
          ...(before !== null
            ? { changes: { since: since ?? null, removed } }
            : {}),
        }
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    madeHere: (key) =>
      Effect.gen(function* () {
        const copy = yield* copyOf(key)
        const ignored = ignoredBelow(copy.root)
        const captured = yield* captureFolderTreeEntries({
          root: copy.root,
          content: input.content,
          remembered: copy.remembered,
          ignored,
        })
        const base = new Map<string, PlaceCopyEntry>()
        for (const [path, entry] of copy.base)
          if (!(yield* ignored(path, entry.kind === "directory")))
            base.set(path, entry)
        return madeAgainst(base, captured)
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    madeBefore: (key, at) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const placed = yield* placesOf(key, at)
        const root = placed.root
        const record = yield* fileSystem
          .readFileString(placed.record)
          .pipe(Effect.option)
        if (Option.isNone(record) || !(yield* fileSystem.exists(root)))
          return null
        if (
          at !== undefined &&
          !(yield* heldRealRoot({ root, at }).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ))
        )
          return null
        const base = new Map<string, PlaceCopyEntry>()
        const lines = record.value.split("\n").filter((line) => line.length > 0)
        for (const [index, line] of lines.entries()) {
          const decoded = yield* decodeBaseRecord(line).pipe(Effect.option)
          if (Option.isSome(decoded)) withChanges(base, decoded.value)
          else if (index === 0) return null
          else if (index < lines.length - 1)
            return yield* Effect.fail(
              new Error(
                "The record of this place's copy is damaged before its last line.",
              ),
            )
        }
        return madeAgainst(
          base,
          yield* captureFolderTreeEntries({
            root,
            content: input.content,
            remembered: { files: new Map(), stored: input.content.has },
          }),
        )
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
    read: (request) =>
      Effect.gen(function* () {
        yield* copyOf(request.key)
        return yield* input.content.readChunk({
          contentDigest: request.contentDigest,
          offset: request.offset,
          maxBytes: READ_CHUNK_BYTES,
        })
      }).pipe(Effect.provide(platformLayer), Effect.mapError(failed)),
  }
}
