import type {
  AdapterContext,
  Change,
  FileState,
  PreparedMerge,
} from "#holo/adapter"
import { inScratch } from "#holo/adapters/custody"
import { DIRECTORY_MODE, FILE_MODE } from "#holo/adapters/on-disk"
import { hashBlob, readBlob, treeEntries, writeTreeFrom } from "#holo/git"
import { mergeLines } from "#holo/line-merge"
import { mergeRowBytes, rowRecordFormat } from "#holo/row-merge"
import { Effect } from "effect"

type MergedBytes =
  | { readonly kind: "merged"; readonly bytes: Uint8Array | null }
  | { readonly kind: "clash"; readonly reason: string }

export const mergeBytes = (input: {
  readonly path: string
  readonly base: Uint8Array | null
  readonly ours: Uint8Array | null
  readonly theirs: Uint8Array | null
}): MergedBytes => {
  const lines = mergeLines(input)
  if (lines.kind === "merged") return lines
  if (
    rowRecordFormat(input.path) !== null &&
    input.ours !== null &&
    input.theirs !== null
  ) {
    const rows = mergeRowBytes({
      path: input.path,
      base: input.base,
      ours: input.ours,
      theirs: input.theirs,
    })
    if (rows.kind === "merged") return rows
  }
  return lines
}

const blobBytes = (custody: string, state: FileState | null) =>
  state === null ? Effect.succeed(null) : readBlob(custody, state.object)

const sameState = (left: FileState | null, right: FileState | null) =>
  left === null || right === null
    ? left === right
    : left.mode === right.mode && left.object === right.object

export const statesAt = (
  custody: string,
  rev: string,
  paths: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const found = new Map<string, FileState>()
    for (let at = 0; at < paths.length; at += 400) {
      const entries = yield* treeEntries(
        custody,
        rev,
        paths.slice(at, at + 400),
        { recursive: false },
      )
      for (const entry of entries)
        found.set(entry.path, { mode: entry.mode, object: entry.object })
    }
    return found
  })

export const mergeChangesOnto = (
  context: AdapterContext,
  input: {
    readonly onto: string
    readonly changes: ReadonlyArray<Change>
    readonly resolutions: ReadonlyMap<string, "branch" | "onto">
  },
) =>
  Effect.gen(function* () {
    const custody = context.custody
    const ours = yield* statesAt(
      custody,
      input.onto,
      input.changes.map((change) => change.path),
    )
    const merged: Array<Change> = []
    const clashes: Array<{ path: string; reason: string }> = []
    for (const change of input.changes) {
      const onto = ours.get(change.path) ?? null
      if (onto?.mode === DIRECTORY_MODE) {
        clashes.push({
          path: change.path,
          reason: "it is a folder on one side and a file on the other",
        })
        continue
      }
      if (sameState(onto, change.next) || sameState(change.base, change.next))
        continue
      const resolution = input.resolutions.get(change.path)
      if (sameState(onto, change.base) || resolution === "branch") {
        merged.push({ path: change.path, base: onto, next: change.next })
        continue
      }
      if (resolution === "onto") continue
      const result = mergeBytes({
        path: change.path,
        base: yield* blobBytes(custody, change.base),
        ours: yield* blobBytes(custody, onto),
        theirs: yield* blobBytes(custody, change.next),
      })
      if (result.kind === "clash") {
        clashes.push({ path: change.path, reason: result.reason })
        continue
      }
      if (result.bytes === null) {
        merged.push({ path: change.path, base: onto, next: null })
        continue
      }
      const object = yield* hashBlob(custody, result.bytes)
      merged.push({
        path: change.path,
        base: onto,
        next: { mode: change.next?.mode ?? onto?.mode ?? FILE_MODE, object },
      })
    }
    if (clashes.length > 0)
      return { kind: "conflict", paths: clashes } satisfies PreparedMerge
    const tree = yield* inScratch(context, "merge", (folder) =>
      writeTreeFrom(custody, {
        start: input.onto,
        scratchIndex: `${folder}/index`,
        updates: merged.map((change) => ({
          path: change.path,
          mode: change.next?.mode ?? null,
          object: change.next?.object ?? null,
        })),
      }),
    ).pipe(
      Effect.map((made): string | { readonly failed: string } => made),
      Effect.catchTag("CommandFailed", (failed) =>
        Effect.succeed({ failed: failed.message }),
      ),
    )
    if (typeof tree !== "string")
      return {
        kind: "unsupported",
        reason: `the merged files could not be put together: ${tree.failed}`,
      } satisfies PreparedMerge
    return { kind: "clean", tree, merged } satisfies PreparedMerge
  })
