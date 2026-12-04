import type { PlaceOperation } from "@outer/gate/contracts/place-call"
import { PLACE_INSIDE_NAMES_FUNCTION } from "@outer/invocation-runtime-protocol/workspace-file"
import { Data } from "effect"

export class PlaceFileOutsideRealRoots extends Data.TaggedError(
  "PlaceFileOutsideRealRoots",
)<{ readonly located: string; readonly hardLinked?: boolean }> {}

export const PLACE_OUTSIDE_REAL_ROOTS = 86
export const PLACE_HARD_LINKED = 87

type PlaceRootsHolder = {
  readonly folder: string
  readonly taskFolder?: string | undefined
  readonly realFolders?: ReadonlySet<string> | undefined
}

type PlaceFileOperation = Extract<
  PlaceOperation,
  {
    readonly kind:
      | "file.read"
      | "file.stat"
      | "file.realpath"
      | "file.mkdir"
      | "file.list"
      | "file.write"
      | "file.remove"
  }
>

const READ_KINDS: ReadonlySet<PlaceOperation["kind"]> = new Set([
  "file.read",
  "file.stat",
  "file.realpath",
  "file.list",
])

const FILE_KINDS: ReadonlySet<PlaceOperation["kind"]> = new Set([
  ...READ_KINDS,
  "file.mkdir",
  "file.write",
  "file.remove",
])

function isFileOperation(
  operation: PlaceOperation,
): operation is PlaceFileOperation {
  return FILE_KINDS.has(operation.kind)
}

function placeRealRoots(
  holder: PlaceRootsHolder,
  reading: boolean,
): ReadonlyArray<string> {
  return [
    holder.folder,
    ...(holder.realFolders ?? []),
    ...(reading && holder.taskFolder !== undefined ? [holder.taskFolder] : []),
  ]
}

export function keptInRealRoots(
  holder: PlaceRootsHolder,
  operation: PlaceOperation,
  judgedInside: boolean,
): PlaceOperation {
  if (!judgedInside || !isFileOperation(operation)) return operation
  return {
    ...operation,
    realRoots: placeRealRoots(holder, READ_KINDS.has(operation.kind)),
  }
}

export function realRootsCheckOf(
  holder: PlaceRootsHolder,
  operation: PlaceOperation,
  judgedInside: boolean,
): PlaceOperation | undefined {
  if (
    !judgedInside ||
    operation.kind !== "mcp.call" ||
    operation.judge === undefined ||
    operation.judge.permission === "bash"
  )
    return undefined
  return {
    kind: "file.realpath",
    path: operation.judge.path,
    realRoots: placeRealRoots(holder, operation.judge.permission === "read"),
  }
}

export function hardLinkedMessage(path: string, placeName: string) {
  return `In ${placeName}, ${path} is a file that also has a name outside this Task's folder (a hard link), so it was not used. A path outside the folder is judged by its own path.`
}

export function outsideRealRootsMessage(
  path: string,
  placeName: string,
  located: string,
) {
  return `In ${placeName}, ${path} leads through a link out of this Task's folder to ${located}, so it was not used. A path outside the folder is judged by its own path.`
}

const REAL_PATH_FUNCTIONS = [
  'outer_real() { realpath -- "$1" 2>/dev/null || readlink -f -- "$1" 2>/dev/null; }',
  'outer_near() { if [ -e "$1" ] || [ -L "$1" ]; then outer_real "$1"; return; fi; case "$1" in /) printf /; return ;; esac; outer_d=$(outer_near "$(dirname -- "$1")") || return 1; printf "%s/%s" "${outer_d%/}" "$(basename -- "$1")"; }',
  'outer_kept() { outer_x=$1; shift; for outer_r in "$@"; do outer_r=$(outer_real "$outer_r") || continue; case "$outer_x" in "$outer_r"|"${outer_r%/}"/*) return 0 ;; esac; done; return 1; }',
  'outer_ino() { stat -c %i -- "$1" 2>/dev/null || stat -f %i -- "$1" 2>/dev/null; }',
  "outer_opened() { if [ -e /dev/fd/3 ]; then outer_fd=/dev/fd/3; else outer_fd=/proc/self/fd/3; fi; }",
  'outer_opened_ino() { stat -L -c %i -- "$outer_fd" 2>/dev/null || stat -L -f %i -- "$outer_fd" 2>/dev/null; }',
  'outer_size() { stat -L -c %s -- "$outer_fd" 2>/dev/null || stat -L -f %z -- "$outer_fd" 2>/dev/null; }',
  'outer_same() { [ ! -L "$1" ] && outer_i=$(outer_ino "$1") && [ -n "$outer_i" ] && [ "$outer_i" = "$(outer_opened_ino)" ]; }',
  'outer_links() { stat -L -c %h -- "$outer_fd" 2>/dev/null || stat -L -f %l -- "$outer_fd" 2>/dev/null; }',
  'outer_opened_dev() { stat -c %d -- "./$outer_b" 2>/dev/null || stat -f %d -- "./$outer_b" 2>/dev/null; }',
  PLACE_INSIDE_NAMES_FUNCTION,
  'outer_one_name() { outer_k=$(outer_links); [ "${outer_k:-1}" -le 1 ] && return 0; [ "$(outer_inside_names "$(outer_opened_ino)" "$(outer_opened_dev)" "$@")" -ge "$outer_k" ] && [ "$(outer_links)" = "$outer_k" ]; }',
]

export const PLACE_WRITE_TRUNCATE =
  "{ dd of=\"$outer_fd\" bs=1 count=0 2>/dev/null || perl -e 'truncate(STDIN, 0) or exit 1' <&3; }"

type RealRootsOpening = "file" | "folder" | "write" | "entry" | "folders"

const refusedWith = (located: string, exit: string) =>
  `{ printf "%s" "${located}" >&2; exit ${exit}; }`

const madeInRoots = (folder: string, exit: string) => [
  `outer_d=${folder}; outer_rest=""`,
  'while [ ! -e "$outer_d" ] && [ ! -L "$outer_d" ]; do outer_rest="$(basename -- "$outer_d")${outer_rest:+/$outer_rest}"; outer_d=$(dirname -- "$outer_d"); done',
  'cd -P -- "$outer_d" 2>/dev/null || exit 1',
  "outer_h=$(pwd -P)",
  `outer_kept "$outer_h" "$@" || ${refusedWith("$outer_h", exit)}`,
  "set -f; outer_ifs=$IFS; IFS=/",
  "for outer_c in $outer_rest; do",
  'IFS=$outer_ifs; mkdir -- "./$outer_c" 2>/dev/null; cd -P -- "./$outer_c" 2>/dev/null || exit 1; outer_h=$(pwd -P)',
  `outer_kept "$outer_h" "$@" || ${refusedWith("$outer_h", exit)}`,
  "IFS=/",
  "done",
  "IFS=$outer_ifs; set +f",
]

const OPENED_IN_ROOTS = {
  entry: (exit) => [
    'cd -P -- "$(dirname -- "$outer_a1")" 2>/dev/null || exit 1',
    'outer_h=$(pwd -P); outer_b=$(basename -- "$outer_a1"); outer_f="${outer_h%/}/$outer_b"',
    `outer_kept "$outer_f" "$@" || ${refusedWith("$outer_f", exit)}`,
    'outer_a1="./$outer_b"',
  ],
  folders: (exit) => [...madeInRoots("$outer_a1", exit), "outer_a1=."],
  folder: (exit) => [
    'cd -P -- "$outer_a1" 2>/dev/null || exit 1',
    "outer_h=$(pwd -P)",
    `outer_kept "$outer_h" "$@" || ${refusedWith("$outer_h", exit)}`,
    "outer_a1=.",
  ],
  file: (exit) => [
    'cd -P -- "$(dirname -- "$outer_a1")" 2>/dev/null || exit 1',
    'outer_h=$(pwd -P); outer_b=$(basename -- "$outer_a1"); outer_f="${outer_h%/}/$outer_b"',
    `outer_kept "$outer_h" "$@" || ${refusedWith("$outer_f", exit)}`,
    'exec 3< "./$outer_b" || exit 1',
    "outer_opened",
    `outer_same "./$outer_b" || ${refusedWith("$outer_f", exit)}`,
    `outer_one_name "$@" || ${refusedWith("$outer_f", String(PLACE_HARD_LINKED))}`,
    "outer_a1=$outer_f",
  ],
  write: (exit) => [
    ...madeInRoots('"$(dirname -- "$outer_a1")"', exit),
    'outer_b=$(basename -- "$outer_a1"); outer_f="${outer_h%/}/$outer_b"',
    '(set -C; : > "./$outer_b") 2>/dev/null',
    'exec 3<> "./$outer_b" || exit 1',
    "outer_opened",
    `outer_same "./$outer_b" || ${refusedWith("$outer_f", exit)}`,
    `outer_one_name "$@" || ${refusedWith("$outer_f", String(PLACE_HARD_LINKED))}`,
    "outer_a1=$outer_f",
  ],
} satisfies Record<RealRootsOpening, (exit: string) => ReadonlyArray<string>>

const OPENED_ANYWHERE = {
  entry: [],
  folders: [],
  folder: [],
  file: ['exec 3< "$outer_a1" || exit 1', "outer_opened"],
  write: [
    'mkdir -p -- "$(dirname -- "$outer_a1")" || exit 1',
    'exec 3<> "$outer_a1" || exit 1',
    "outer_opened",
  ],
} satisfies Record<RealRootsOpening, ReadonlyArray<string>>

export function realRootsScript(
  body: string,
  input: {
    readonly argumentCount: number
    readonly held: boolean
    readonly exitCode: number
    readonly opening?: RealRootsOpening | undefined
  },
) {
  const kept = Array.from(
    { length: input.argumentCount },
    (_, index) => `outer_a${String(index + 1)}=$${String(index + 1)}`,
  )
  const given = Array.from(
    { length: input.argumentCount },
    (_, index) => `"$outer_a${String(index + 1)}"`,
  )
  const exit = String(input.exitCode)
  const anywhere =
    input.opening === undefined ? [] : OPENED_ANYWHERE[input.opening]
  return [
    ...REAL_PATH_FUNCTIONS,
    ...kept,
    `shift ${String(input.argumentCount)}`,
    'if [ "$#" -gt 0 ]; then',
    input.held
      ? `outer_l=$(outer_near "$(dirname -- "$outer_a1")") || exit ${exit}; outer_l="\${outer_l%/}/$(basename -- "$outer_a1")"`
      : `outer_l=$(outer_near "$outer_a1") || exit ${exit}`,
    `outer_kept "$outer_l" "$@" || ${refusedWith("$outer_l", exit)}`,
    "outer_a1=$outer_l",
    ...(input.opening === undefined
      ? []
      : OPENED_IN_ROOTS[input.opening](exit)),
    ...(anywhere.length === 0 ? [] : ["else", ...anywhere]),
    "fi",
    `set -- ${given.join(" ")}`,
    body,
  ].join("\n")
}

function openingOf(operation: PlaceOperation): RealRootsOpening | undefined {
  if (operation.kind === "file.read") return "file"
  if (operation.kind === "file.list") return "folder"
  if (operation.kind === "file.stat" || operation.kind === "file.remove")
    return "entry"
  if (operation.kind === "file.mkdir") return "folders"
  if (operation.kind === "file.write" && operation.offset === undefined)
    return "write"
  return undefined
}

export function realRootsFileScript(
  operation: PlaceOperation,
  body: string,
  path: string,
  extra: ReadonlyArray<string> = [],
): readonly [string, string, ReadonlyArray<string>] {
  const roots = "realRoots" in operation ? (operation.realRoots ?? []) : []
  return [
    realRootsScript(body, {
      argumentCount: 1 + extra.length,
      held: operation.kind === "file.stat" || operation.kind === "file.remove",
      exitCode: PLACE_OUTSIDE_REAL_ROOTS,
      opening: openingOf(operation),
    }),
    path,
    [...extra, ...roots],
  ]
}
