import { Schema } from "effect"

export const RUNNER_FILE_CHUNK_BYTES = 262_144
const Offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const plainSegments = (path: string) =>
  path
    .split("/")
    .every(
      (segment) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        !segment.includes("\\") &&
        !segment.includes("\0"),
    )
const FilePath = Schema.NonEmptyString.check(
  Schema.makeFilter((path) =>
    plainSegments(path)
      ? undefined
      : "A file path stays beneath the Task's folder.",
  ),
)
const ReadPath = Schema.NonEmptyString.check(
  Schema.makeFilter((path) =>
    plainSegments(path.startsWith("/") ? path.slice(1) : path)
      ? undefined
      : "A file path names a file beneath the Task's folder, from it or from the root.",
  ),
)
const Sha256 = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/))
const Chunk = Schema.String.check(
  Schema.isMaxLength(4 * Math.ceil(RUNNER_FILE_CHUNK_BYTES / 3)),
)

export const RunnerWorkspaceFileOperationSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("read"),
    path: ReadPath,
    offset: Offset,
  }),
  Schema.Struct({
    action: Schema.Literal("write"),
    path: FilePath,
    transferId: Schema.NonEmptyString,
    offset: Offset,
    sizeBytes: Offset,
    sha256: Schema.optional(Sha256),
    data: Chunk,
  }),
  Schema.Struct({
    action: Schema.Literal("start_turn"),
  }),
  Schema.Struct({
    action: Schema.Literal("read_only_command"),
    command: Schema.NonEmptyString,
    cwd: Schema.NonEmptyString,
  }),
])
export type RunnerWorkspaceFileOperation = Schema.Schema.Type<
  typeof RunnerWorkspaceFileOperationSchema
>

export const RUNNER_FILE_ABSENT =
  "The named file is not in this Task's folder copy."
export const RUNNER_FILE_NOT_ORDINARY =
  "The named file is not an ordinary file in this Task's folder copy."
export const RUNNER_ATTACHED_FILES_DIRECTORY = ".outer/attached"

export const RunnerWorkspaceFileResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("read"),
    byteLength: Offset.check(
      Schema.isLessThanOrEqualTo(RUNNER_FILE_CHUNK_BYTES),
    ),
    offset: Offset,
    sizeBytes: Offset,
    revision: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("written"),
    nextOffset: Offset,
    complete: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("started"),
  }),
  Schema.Struct({
    kind: Schema.Literal("ran"),
    stdout: Schema.String,
    stderr: Schema.String,
    exitCode: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: Schema.NonEmptyString,
  }),
])
export type RunnerWorkspaceFileResult = Schema.Schema.Type<
  typeof RunnerWorkspaceFileResultSchema
>

export type RunnerReadOnlyCommandResult = Extract<
  RunnerWorkspaceFileResult,
  { readonly kind: "ran" | "refused" }
>

export type RunnerWorkspaceFilePage = Extract<
  RunnerWorkspaceFileResult,
  { readonly kind: "read" }
> & { readonly bytes: Uint8Array }

export type RunnerWorkspaceFileAnswer =
  | Exclude<RunnerWorkspaceFileResult, { readonly kind: "read" }>
  | RunnerWorkspaceFilePage

export const RUNNER_FRAME_ATTACHMENT_SEPARATOR = 0

export function runnerFramePayload(
  encoded: Uint8Array,
  attachment: Uint8Array | undefined,
) {
  if (attachment === undefined) return encoded
  const payload = new Uint8Array(encoded.byteLength + 1 + attachment.byteLength)
  payload.set(encoded)
  payload[encoded.byteLength] = RUNNER_FRAME_ATTACHMENT_SEPARATOR
  payload.set(attachment, encoded.byteLength + 1)
  return payload
}

export function splitRunnerFramePayload(payload: Uint8Array) {
  const separator = payload.indexOf(RUNNER_FRAME_ATTACHMENT_SEPARATOR)
  return separator === -1
    ? { encoded: payload, attachment: undefined }
    : {
        encoded: payload.subarray(0, separator),
        attachment: payload.subarray(separator + 1),
      }
}

export const RunnerMessageFileSchema = Schema.Struct({
  path: FilePath,
  mediaType: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
})

export const PLACE_INSIDE_NAMES_FUNCTION = [
  "outer_inside_names() {",
  "outer_ni=$1; outer_nd=$2; shift 2",
  "if stat -c %i . >/dev/null 2>&1; then outer_ns=-c; outer_nf='%d %i %z %n'; else outer_ns=-f; outer_nf='%d %i %Fc %N'; fi",
  "outer_nl='",
  "'; outer_nseen=$outer_nl; outer_nt=0",
  'for outer_nr in "$@"; do',
  'outer_nr=$(cd -P -- "$outer_nr" 2>/dev/null && pwd -P) || continue',
  'case "$outer_nseen" in *"$outer_nl$outer_nr$outer_nl"*) continue ;; esac',
  "outer_nseen=$outer_nseen$outer_nr$outer_nl; outer_nskip=",
  'for outer_no in "$@"; do outer_no=$(cd -P -- "$outer_no" 2>/dev/null && pwd -P) || continue; case "$outer_nr" in "${outer_no%/}"/*) outer_nskip=1 ;; esac; done',
  '[ -z "$outer_nskip" ] || continue',
  'outer_nc=$(cd -P -- "$outer_nr" 2>/dev/null || { echo 0; exit 0; }',
  '[ "$(stat $outer_ns %d . 2>/dev/null)" = "$outer_nd" ] || { echo 0; exit 0; }',
  "for outer_ny in 1 2 3; do",
  'outer_nb=$(find . -xdev -type d -exec stat $outer_ns "$outer_nf" {} + 2>&1)',
  "outer_nn=$(find . -xdev -type f -inum \"$outer_ni\" -print0 2>/dev/null | tr -dc '\\000' | wc -c)",
  'outer_na=$(find . -xdev -type d -exec stat $outer_ns "$outer_nf" {} + 2>&1)',
  '[ "$outer_nb" = "$outer_na" ] && { echo $outer_nn; exit 0; }',
  "done",
  "echo 0)",
  "outer_nt=$((outer_nt + outer_nc))",
  "done",
  'echo "$outer_nt"',
  "}",
].join("\n")
