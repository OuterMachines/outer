import type { FolderContentStore } from "@outer/services/folder-content"
import {
  LINE_MERGE_BYTES_MAX,
  mergeLines,
} from "@outermachines/holo/line-merge"
import {
  mergeRowBytes,
  ROW_MERGE_BYTES_MAX,
} from "@outermachines/holo/row-merge"
import { Cause, Effect } from "effect"
import type { TaskCopyCombine } from "#outer/folders/copy-on-edit/task-copy-places"

const COMBINED_BYTES_MAX = Math.min(LINE_MERGE_BYTES_MAX, ROW_MERGE_BYTES_MAX)

export function combineByLine(
  content: Pick<FolderContentStore, "readChunk" | "importBytes">,
): TaskCopyCombine {
  const bytesOf = (entry: {
    readonly contentDigest: string
    readonly byteLength: number
  }) =>
    content.readChunk({
      contentDigest: entry.contentDigest,
      offset: 0,
      maxBytes: Math.max(1, entry.byteLength),
    })
  return (sides) =>
    Effect.gen(function* () {
      const { base, ours, theirs } = sides
      if (
        ours.kind !== "file" ||
        theirs.kind !== "file" ||
        (base !== undefined && base.kind !== "file")
      )
        return null
      const largest = Math.max(
        base?.byteLength ?? 0,
        ours.byteLength,
        theirs.byteLength,
      )
      if (largest > COMBINED_BYTES_MAX) return null
      const sideBytes = {
        base: base === undefined ? null : yield* bytesOf(base),
        ours: yield* bytesOf(ours),
        theirs: yield* bytesOf(theirs),
      }
      const rows = mergeRowBytes({ path: sides.path, ...sideBytes })
      if (rows.kind === "clash") return null
      const merged = rows.kind === "merged" ? rows : mergeLines(sideBytes)
      if (merged.kind !== "merged" || merged.bytes === null) return null
      const stored = yield* content.importBytes(merged.bytes)
      const mode =
        base !== undefined && base.mode !== theirs.mode
          ? theirs.mode
          : ours.mode
      return {
        kind: "file" as const,
        path: ours.path,
        mode,
        contentDigest: stored.contentDigest,
        byteLength: stored.byteLength,
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logInfo(
              "A file changed both in a place and in the Task's copy could not be combined line by line, so the Task's copy keeps its own.",
              { path: sides.path, cause },
            ).pipe(Effect.as(null)),
      ),
      Effect.withSpan("copy_on_edit.place.combine"),
    )
}
