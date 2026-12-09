import { mergeLines } from "@outermachines/holo/line-merge"
import { mergeRowBytes } from "@outermachines/holo/row-merge"
import { Effect, Option } from "effect"
import type { FileSystem } from "effect/FileSystem"
import type { Path } from "effect/Path"

export type SeenEntry =
  | { readonly kind: "absent" | "directory" }
  | { readonly kind: "symlink"; readonly target: string }
  | {
      readonly kind: "file"
      readonly bytes: Uint8Array
      readonly executable: boolean
    }

type VersionApplied =
  | { readonly kind: "same" }
  | { readonly kind: "clash" }
  | { readonly kind: "take"; readonly entry: SeenEntry }

const ABSENT: SeenEntry = { kind: "absent" }

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return (
    left.byteLength === right.byteLength &&
    left.every((byte, index) => byte === right[index])
  )
}

function sameEntry(left: SeenEntry, right: SeenEntry) {
  if (left.kind === "file" && right.kind === "file")
    return (
      left.executable === right.executable && sameBytes(left.bytes, right.bytes)
    )
  if (left.kind === "symlink" && right.kind === "symlink")
    return left.target === right.target
  return left.kind === right.kind
}

export function makeEntryReader(fileSystem: FileSystem, path: Path) {
  return (root: string, relative: string): Effect.Effect<SeenEntry> =>
    Effect.gen(function* () {
      const at = path.join(root, relative)
      const link = yield* fileSystem.readLink(at).pipe(Effect.option)
      if (Option.isSome(link))
        return { kind: "symlink", target: link.value } satisfies SeenEntry
      const info = yield* fileSystem.stat(at).pipe(Effect.option)
      if (Option.isNone(info)) return ABSENT
      if (info.value.type === "Directory")
        return { kind: "directory" } satisfies SeenEntry
      if (info.value.type !== "File") return ABSENT
      return {
        kind: "file",
        bytes: yield* fileSystem.readFile(at),
        executable: (info.value.mode & 0o111) !== 0,
      } satisfies SeenEntry
    }).pipe(Effect.orElseSucceed(() => ABSENT))
}

export function changeOntoBase(input: {
  readonly path: string
  readonly madeOn: SeenEntry
  readonly made: SeenEntry
  readonly now: SeenEntry
}): VersionApplied {
  const { made, madeOn, now } = input
  if (sameEntry(made, now)) return { kind: "same" }
  if (sameEntry(madeOn, now)) return { kind: "take", entry: made }
  if (sameEntry(madeOn, made)) return { kind: "take", entry: now }
  if (made.kind !== "file" || now.kind !== "file") return { kind: "clash" }
  const base = madeOn.kind === "file" ? madeOn.bytes : null
  const rows = mergeRowBytes({
    path: input.path,
    base,
    ours: made.bytes,
    theirs: now.bytes,
  })
  const merged =
    rows.kind === "merged"
      ? rows
      : mergeLines({ base, ours: made.bytes, theirs: now.bytes })
  if (merged.kind !== "merged" || merged.bytes === null)
    return { kind: "clash" }
  const executable =
    madeOn.kind === "file" && madeOn.executable !== now.executable
      ? now.executable
      : made.executable
  return {
    kind: "take",
    entry: { kind: "file", bytes: merged.bytes, executable },
  }
}
