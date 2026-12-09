import {
  RUNTIME_PACK_GUEST_COPY_RECORD_SCHEMA_VERSION,
  type RuntimePackGuestCopyRoots,
  runtimePackGuestCopyDirectory,
  runtimePackGuestCopyRecordPath,
} from "@outer/gate/contracts/runtime-packs"
import { placeError, type PlaceGuestPackCopy } from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, Schema } from "effect"
import {
  EXEC_PROCESS_MAX_INSTALL_CHUNK_BYTES,
  installExecArtifact,
  type ExecProcessRequest,
  type ExecProcessResponse,
} from "@outermachines/visor/agent/process"
import type { ExecFenceMetadata } from "@outermachines/visor/agent/protocol"
import {
  makeExecProcess,
  type ExecProcessStart,
  type ExecReadOnlyAttach,
} from "@outermachines/visor/agent/read-only"
import type { VisorError } from "@outermachines/visor/shared/errors"
import {
  EXEC_SCRIPT_MAX_BYTES,
  runExecScript,
  type ExecScriptAttach,
  type ExecScriptRequest,
} from "@outermachines/visor/agent/script"

const EMPTY_FILE_DIGEST =
  "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
const COPY_SCRIPT_TIMEOUT_MS = 300_000
const COPY_SCRIPT_BUDGET_BYTES = EXEC_SCRIPT_MAX_BYTES - 16_384
const COPY_RECORD_DELIMITER = "OUTER_GUEST_PACK_COPY_RECORD"

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`
const hex = (digest: string) => digest.slice("sha256:".length)

export type ExecGuestPackCopyExchange<E> = (
  frame: ExecScriptRequest | ExecProcessRequest,
) => Effect.Effect<Schema.Json, E>

export type ExecGuestPackCopyTarget = {
  readonly roots: RuntimePackGuestCopyRoots
  readonly staged: ReadonlyArray<string>
  readonly into: string
  readonly lockFolders: boolean
}

const failureInto = (into: string) => (message: string, cause?: unknown) =>
  placeError({
    code: "launch_failed",
    message: `The host's runtime packs could not be copied into ${into}: ${message}`,
    ...(cause === undefined ? {} : { cause }),
  })

const workDirectory = (
  copy: PlaceGuestPackCopy,
  roots: RuntimePackGuestCopyRoots,
) => `${roots.copies}/.copy-${hex(copy.copyDigest)}`

const directoryOf = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : null

const chunks = <A>(values: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
    values.slice(index * size, index * size + size),
  )

const workHeader = (
  copy: PlaceGuestPackCopy,
  roots: RuntimePackGuestCopyRoots,
) => ["set -eu", "umask 022", `work=${quote(workDirectory(copy, roots))}`]

const placeHeader = (
  copy: PlaceGuestPackCopy,
  target: ExecGuestPackCopyTarget,
) => [
  ...workHeader(copy, target.roots),
  ...target.staged,
  'p() { if [ ! -f "$staged/$1" ]; then echo "the exec server did not keep the installed file $1 in $staged" >&2; exit 1; fi; cp -c "$staged/$1" "$work/$2" 2>/dev/null || cp "$staged/$1" "$work/$2"; }',
]

const batches = (
  header: ReadonlyArray<string>,
  lines: ReadonlyArray<string>,
) => {
  const scripts: Array<string> = []
  let current: Array<string> = []
  let bytes = 0
  for (const line of lines) {
    if (
      current.length > 0 &&
      bytes + line.length + 1 > COPY_SCRIPT_BUDGET_BYTES
    ) {
      scripts.push([...header, ...current, ""].join("\n"))
      current = []
      bytes = 0
    }
    current.push(line)
    bytes += line.length + 1
  }
  if (current.length > 0) scripts.push([...header, ...current, ""].join("\n"))
  return scripts
}

export const renderExecGuestPackCopyScripts = (
  copy: PlaceGuestPackCopy,
  target: ExecGuestPackCopyTarget,
) => {
  const { roots } = target
  const reset = [
    ...workHeader(copy, roots),
    `install -d -m 0755 ${quote(roots.copies)}`,
    'if [ -e "$work" ]; then chmod -R u+w "$work"; rm -rf "$work"; fi',
    'mkdir -m 0755 "$work"',
    "",
  ].join("\n")
  const directories = [
    ...new Set(
      copy.files.flatMap((file) => {
        const directory = directoryOf(file.path)
        return directory === null ? [] : [directory]
      }),
    ),
  ].sort()
  const place = batches(placeHeader(copy, target), [
    ...chunks(directories, 32).map(
      (group) =>
        `mkdir -p ${group.map((directory) => `"$work"/${quote(directory)}`).join(" ")}`,
    ),
    ...copy.files.map((file) =>
      file.bytes === 0
        ? `: > "$work"/${quote(file.path)}`
        : `p ${hex(file.sha256)} ${quote(file.path)}`,
    ),
    'find "$work" -type f -exec chmod 0444 {} +',
    ...chunks(
      copy.files.filter((file) => file.executable),
      32,
    ).map(
      (group) =>
        `chmod 0555 ${group.map((file) => `"$work"/${quote(file.path)}`).join(" ")}`,
    ),
  ])
  const record = canonicalJson({
    schemaVersion: RUNTIME_PACK_GUEST_COPY_RECORD_SCHEMA_VERSION,
    packId: copy.packId,
    version: copy.version,
    copyDigest: copy.copyDigest,
    entrypoints: copy.entrypoints.map((entry) => ({ ...entry })),
  })
  const destination = runtimePackGuestCopyDirectory(
    copy.copyDigest,
    roots.copies,
  )
  const recordPath = runtimePackGuestCopyRecordPath(
    copy.copyDigest,
    roots.records,
  )
  const staged = [
    ...new Set(
      copy.files
        .filter((file) => file.bytes > 0)
        .map((file) => hex(file.sha256)),
    ),
  ]
  const finish = [
    ...workHeader(copy, roots),
    `destination=${quote(destination)}`,
    ...(target.lockFolders ? ['chmod -R a-w "$work"'] : []),
    'if [ -e "$destination" ]; then chmod -R u+w "$destination"; rm -rf "$destination"; fi',
    'mv "$work" "$destination"',
    `install -d -m 0755 ${quote(roots.records)}`,
    `record="$(mktemp ${quote(`${roots.records}/.copy.XXXXXX`)})"`,
    `cat > "$record" <<'${COPY_RECORD_DELIMITER}'`,
    record,
    COPY_RECORD_DELIMITER,
    'chmod 0444 "$record"',
    `mv -f "$record" ${quote(recordPath)}`,
    "",
  ].join("\n")
  const release = batches(
    ["set -eu", ...target.staged],
    chunks(staged, 32).map(
      (group) => `rm -f ${group.map((name) => `"$staged/${name}"`).join(" ")}`,
    ),
  )
  return { reset, place, finish, release }
}

export const renderExecGuestPackPresenceScript = (
  copies: ReadonlyArray<PlaceGuestPackCopy>,
  roots: RuntimePackGuestCopyRoots,
) =>
  [
    "set -eu",
    `for name in ${copies.map((copy) => hex(copy.copyDigest)).join(" ")}; do`,
    `  if [ -f ${quote(roots.records)}/"$name".json ] && [ -d ${quote(roots.copies)}/"$name" ]; then echo "present $name"; fi`,
    "done",
    "",
  ].join("\n")

export type ExecGuestPackCopyOutcome = {
  readonly copied: ReadonlyArray<string>
  readonly present: ReadonlyArray<string>
  readonly files: number
  readonly bytes: number
  readonly milliseconds: number
}

export type ExecGuestPackScriptOutcome = {
  readonly exitCode: number
  readonly timedOut: boolean
  readonly stdout: string
  readonly stderr: string
}

export type ExecGuestPackScriptRun<E> = (
  processId: string,
  script: string,
) => Effect.Effect<ExecGuestPackScriptOutcome, E>

const outputKept = () => {
  let stdout = ""
  let stderr = ""
  const decoder = new TextDecoder()
  return {
    take: (stream: "stdout" | "stderr", bytes: Uint8Array) => {
      const text = decoder.decode(bytes)
      if (stream === "stdout") stdout = `${stdout}${text}`.slice(-65_536)
      else stderr = `${stderr}${text}`.slice(-4_096)
    },
    kept: () => ({ stdout, stderr }),
  }
}

export const execScriptGuestPackRunner =
  <E>(input: {
    readonly fence: { readonly leaseId: string; readonly epoch: number }
    readonly exchange: ExecGuestPackCopyExchange<E>
    readonly attach: ExecScriptAttach
  }) =>
  (processId: string, script: string) =>
    Effect.gen(function* () {
      const output = outputKept()
      const outcome = yield* runExecScript({
        fence: input.fence,
        processId,
        script,
        timeoutMs: COPY_SCRIPT_TIMEOUT_MS,
        exchange: (request: ExecScriptRequest) => input.exchange(request),
        attach: input.attach,
        onOutput: (stream, bytes) =>
          Effect.sync(() => output.take(stream, bytes)),
      })
      return { ...outcome, ...output.kept() }
    })

export const execProcessGuestPackRunner =
  <E = never>(input: {
    readonly fence: ExecFenceMetadata
    readonly environment?: ReadonlyArray<string> | undefined
    readonly exchange: (
      request: ExecProcessRequest,
    ) => Effect.Effect<ExecProcessResponse, VisorError | E>
    readonly attach: ExecReadOnlyAttach<E>
  }) =>
  (processId: string, script: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const output = outputKept()
        const placed = yield* makeExecProcess<ExecProcessStart, E>({
          processPrefix: processId,
          kind: "guest-pack",
          timeoutMs: COPY_SCRIPT_TIMEOUT_MS,
          environment: input.environment,
          fence: input.fence,
          exchange: input.exchange,
          attach: input.attach,
        })({ argv: ["/bin/sh", "-c", script], cwd: "/", environment: {} })
        while (true) {
          const next = yield* placed.output
          if (next.kind === "exit")
            return {
              exitCode: next.exitCode ?? -1,
              timedOut: false,
              ...output.kept(),
            }
          output.take(next.kind, next.payload)
        }
      }),
    )

export const copyExecGuestPacks = <E, R>(input: {
  readonly copies: ReadonlyArray<PlaceGuestPackCopy>
  readonly target: ExecGuestPackCopyTarget
  readonly fence: { readonly leaseId: string; readonly epoch: number }
  readonly processIdPrefix: string
  readonly exchange: ExecGuestPackCopyExchange<E>
  readonly run: ExecGuestPackScriptRun<R>
}) =>
  Effect.gen(function* () {
    const failure = failureInto(input.target.into)
    const runScript = (processId: string, script: string) =>
      Effect.gen(function* () {
        const outcome = yield* input
          .run(processId, script)
          .pipe(
            Effect.mapError((cause) =>
              failure(
                cause instanceof Error ? cause.message : String(cause),
                cause,
              ),
            ),
          )
        if (outcome.timedOut || outcome.exitCode !== 0)
          return yield* Effect.fail(
            failure(
              `a guest script ${outcome.timedOut ? "timed out" : `exited with ${String(outcome.exitCode)}`}: ${outcome.stderr.trim()}`,
            ),
          )
        return outcome.stdout
      })
    const startedAt = yield* Clock.currentTimeMillis
    const copies = [
      ...new Map(input.copies.map((copy) => [copy.copyDigest, copy])).values(),
    ]
    if (copies.length === 0)
      return {
        copied: [],
        present: [],
        files: 0,
        bytes: 0,
        milliseconds: 0,
      } satisfies ExecGuestPackCopyOutcome
    for (const copy of copies)
      for (const file of copy.files)
        if (file.bytes === 0 && file.sha256 !== EMPTY_FILE_DIGEST)
          return yield* Effect.fail(
            failure(
              `${copy.packId} declares ${file.path} as empty with a digest that is not the empty digest.`,
            ),
          )
    const presence = yield* runScript(
      `${input.processIdPrefix}:presence`,
      renderExecGuestPackPresenceScript(copies, input.target.roots),
    )
    const present = new Set(
      presence
        .split("\n")
        .filter((line) => line.startsWith("present "))
        .map((line) => line.slice("present ".length).trim()),
    )
    const missing = copies.filter((copy) => !present.has(hex(copy.copyDigest)))
    let files = 0
    let bytes = 0
    for (const [copyIndex, copy] of missing.entries()) {
      const scripts = renderExecGuestPackCopyScripts(copy, input.target)
      const prefix = `${input.processIdPrefix}:${String(copyIndex)}`
      yield* runScript(`${prefix}:reset`, scripts.reset)
      const distinct = [
        ...new Map(
          copy.files
            .filter((file) => file.bytes > 0)
            .map((file) => [file.sha256, file]),
        ).values(),
      ]
      for (const [fileIndex, file] of distinct.entries()) {
        yield* installExecArtifact({
          artifact: {
            executablePath: file.hostPath,
            sha256: file.sha256,
            byteCount: file.bytes,
          },
          fence: input.fence,
          processId: `${prefix}:file:${String(fileIndex)}`,
          chunkBytes: EXEC_PROCESS_MAX_INSTALL_CHUNK_BYTES,
          exchange: (request: ExecProcessRequest) => input.exchange(request),
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              `${copy.packId} ${file.path} did not land with its digest ${file.sha256}: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause,
            ),
          ),
        )
        files += 1
        bytes += file.bytes
      }
      for (const [index, script] of scripts.place.entries())
        yield* runScript(`${prefix}:place:${String(index)}`, script)
      yield* runScript(`${prefix}:finish`, scripts.finish)
      for (const [index, script] of scripts.release.entries())
        yield* runScript(`${prefix}:release:${String(index)}`, script)
    }
    const outcome = {
      copied: missing.map((copy) => copy.packId),
      present: copies
        .filter((copy) => present.has(hex(copy.copyDigest)))
        .map((copy) => copy.packId),
      files,
      bytes,
      milliseconds: (yield* Clock.currentTimeMillis) - startedAt,
    } satisfies ExecGuestPackCopyOutcome
    yield* Effect.logInfo(
      `Guest pack copies are in ${input.target.into}.`,
      outcome,
    )
    return outcome
  })
