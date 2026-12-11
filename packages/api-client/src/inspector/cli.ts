import * as NodeCrypto from "@outer/utils/node-crypto"
import {
  Cause,
  Clock,
  Effect,
  FileSystem,
  Option,
  Path,
  Queue,
  Schema,
  Stdio,
  Stream,
} from "effect"
import { FetchHttpClient } from "effect/http"
import { verifyApiGateway } from "#api-client/authentication"
import { ApiBrokerTransport } from "#api-client/transport"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  TASK_INSPECTION_MAX_BYTES,
  TaskInspectionSchema,
  TaskInspectionHistorySchema,
  TaskInspectionEntrySchema,
  TaskInspectionArtifactSchema,
  type TaskInspection,
  type TaskInspectionFrame,
} from "@outer/gate/contracts/task-inspection"
import {
  canonicalGatewayOrigin,
  loadApiConnection,
  loadApiBrokerTransport,
  loadResidentApiContext,
  loadApiCredential,
} from "#api-client/configuration"
import { ApiClientError, apiClientError } from "#api-client/errors"
import { clientConfigFile } from "#api-client/profiles"
import {
  boundedInspectionLines,
  inspectionEvents,
  inspectionJson,
  type InspectorConnection,
} from "#api-client/inspector/transport"
import {
  captureTime,
  InspectionCaptureSchema,
  InspectionRecordingSchema,
  makeInspectionRecorder,
  openInspectionOutput,
  portableSnapshot,
  INSPECTOR_CAPTURE_SCHEMA_VERSION,
} from "#api-client/inspector/capture"
import * as BunServices from "@outer/utils/bun-services"

const switches = new Set(["--help", "--json", "--watch", "--history"])
const valued = new Set([
  "--task",
  "--attempt",
  "--entry",
  "--artifact",
  "--limit",
  "--cursor",
  "--save",
  "--record",
  "--read",
  "--max-record-bytes",
  "--connection",
  "--gateway",
])
const help = `bun run inspect:backend --task <id> [--attempt <id>] [--json]
  --history [--limit 1..500] [--cursor <cursor>]  Retained Journal metadata
  --entry <id>                                Authorized, redacted detail
  --artifact <sha256:...>                      Verify retained artifact bytes
  --watch [--record <file.jsonl>]              Attach to existing Task events
  --save <file.json>                          Save the selected bounded read
  --read <file.json|file.jsonl>                Read a capture offline
  --max-record-bytes <bytes>                  Finite limit; default 268435456
  --connection <absolute file>               Existing owner or Attempt connection
  --gateway <origin>                         Local env-token fallback
Output files must be new files outside runtime storage. Watch refreshes on Task
events; model-call-only changes require a fresh snapshot. Source events may drop.
Uses OUTER_PROFILE, OUTER_CLIENT_CONFIG or ~/.config/outer/client.json. For local development,
--gateway accepts OUTER_GATEWAY_INTERNAL_TOKEN or OUTER_GATEWAY_RUNTIME_TOKEN.
`

export function parseInspectorArguments(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const options = new Map<string, string>()
    for (let index = 0; index < argv.length; index++) {
      const name = argv[index]!
      if (options.has(name) || (!switches.has(name) && !valued.has(name)))
        return yield* apiClientError(
          "invalid_arguments",
          "Unknown or repeated inspector option; use --help.",
        )
      const value = switches.has(name) ? "true" : argv[++index]
      if (!value || value.startsWith("--"))
        return yield* apiClientError(
          "invalid_arguments",
          "Missing inspector option value.",
        )
      options.set(name, value)
    }
    const limit = Number(options.get("--limit") ?? 100)
    const maxBytes = Number(options.get("--max-record-bytes") ?? 268435456)
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 500 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 4096
    )
      return yield* apiClientError(
        "invalid_arguments",
        "Limit must be 1..500 and recording bytes must be a finite integer of at least 4096.",
      )
    const modes = [
      "--watch",
      "--history",
      "--entry",
      "--artifact",
      "--read",
    ].filter((key) => options.has(key))
    if (
      modes.length > 1 ||
      (options.has("--record") && !options.has("--watch")) ||
      (options.has("--save") &&
        (options.has("--watch") || options.has("--read"))) ||
      (options.has("--history") && options.has("--attempt"))
    )
      return yield* apiClientError(
        "invalid_arguments",
        "Select one mode; recording requires watch, and history covers the whole Task.",
      )
    if (
      !options.has("--task") &&
      !options.has("--read") &&
      !options.has("--help")
    )
      return yield* apiClientError(
        "invalid_arguments",
        "Select --task <id> or --read <capture>.",
      )
    return { options, limit, maxBytes }
  })
}

const output = (text: string, error = false) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    yield* Stream.make(`${text}\n`).pipe(
      Stream.run(error ? stdio.stderr() : stdio.stdout()),
    )
  })

export function renderInspection(snapshot: TaskInspection) {
  const attempt = snapshot.attempt
  const waiting =
    snapshot.placement.status === "available"
      ? (snapshot.placement.waiting?.reason ?? "none recorded")
      : snapshot.placement.reason
  return [
    `Task ${snapshot.task.taskId} · ${snapshot.task.lifecycle}${snapshot.task.outcome ? ` · ${snapshot.task.outcome}` : ""}`,
    `Observed ${snapshot.observedAt} · independent reads`,
    attempt
      ? `Attempt ${attempt.attemptId} (#${attempt.number}) · ${attempt.outcome ?? "open"} · ${attempt.executorId}`
      : "Attempt: not observed",
    `Placement wait: ${waiting}`,
    `Dependencies: ${snapshot.dependencies.taskIds.join(", ") || "none visible"}${snapshot.dependencies.truncated ? " (partial)" : ""}`,
    snapshot.modelCalls.status === "available"
      ? `Model calls: ${snapshot.modelCalls.calls.map((call) => `${call.callId} ${call.providerId}/${call.routeId} ${call.settled ? "settled" : "open"} (${call.completedProviderAttempts}/${call.issuedProviderAttempts} provider attempts completed)`).join("; ") || "none observed"}${snapshot.modelCalls.truncated ? " (partial)" : ""}`
      : `Model calls: ${snapshot.modelCalls.reason}`,
    `Stored places: ${snapshot.place.instances.length}; process liveness: not observed`,
    "Timing: not observed · Exact model request: not retained · History: --history; detail: --entry <id>",
  ].join("\n")
}

function inspectorConnection(
  options: ReadonlyMap<string, string>,
  environment: Readonly<Record<string, string | undefined>>,
  userId: number | undefined,
) {
  return Effect.gen(function* () {
    const resident = environment.OUTER_API_PROCESS_CONTEXT
      ? yield* loadResidentApiContext({
          file: environment.OUTER_API_PROCESS_CONTEXT,
          userId,
        })
      : undefined
    if (resident && options.has("--connection"))
      return yield* apiClientError(
        "invalid_configuration",
        "The conversation process uses its active Attempt connection.",
      )
    const file =
      resident?.connectionFile ??
      (yield* clientConfigFile({
        explicit: options.get("--connection"),
        environment,
      }))
    const fs = yield* FileSystem.FileSystem
    const gateway = options.get("--gateway")
    if (
      gateway &&
      !resident &&
      !options.has("--connection") &&
      !environment.OUTER_CLIENT_CONFIG &&
      !(yield* fs.exists(file))
    ) {
      const selected = yield* canonicalGatewayOrigin(gateway)
      const token =
        environment.OUTER_GATEWAY_INTERNAL_TOKEN ??
        environment.OUTER_GATEWAY_RUNTIME_TOKEN
      if (!selected.local || !token)
        return yield* apiClientError(
          "invalid_configuration",
          "The environment-token fallback requires an explicit local Gateway and an existing token.",
        )
      return { origin: selected.origin, token }
    }
    const connection = yield* loadApiConnection({
      file,
      gatewayOverride: gateway,
      userId,
    })
    const credential = yield* loadApiCredential(connection, userId)
    const credentialOrigin = yield* canonicalGatewayOrigin(
      credential.gatewayUrl,
    ).pipe(
      Effect.mapError(() =>
        apiClientError(
          "credential_unavailable",
          "Inspection credentials belong to an invalid Gateway.",
        ),
      ),
    )
    if (
      credentialOrigin.origin !== connection.gatewayUrl ||
      canonicalJson(credential.gatewayContext) !==
        canonicalJson(connection.gatewayContext) ||
      canonicalJson(credential.entryComputer) !==
        canonicalJson(connection.entryComputer)
    )
      return yield* apiClientError(
        "credential_unavailable",
        "Inspection credentials belong to a different Gateway.",
      )
    if (
      resident !== undefined &&
      (credential.kind !== "managed_workload_handle" ||
        credential.taskId !== resident.taskId)
    )
      return yield* apiClientError(
        "credential_unavailable",
        "The protected inspection route belongs to another Task.",
      )
    if (credential.kind === "managed_workload_handle") {
      const broker = yield* loadApiBrokerTransport(connection)
      if (
        !broker ||
        broker.endpoint !== connection.gatewayUrl ||
        broker.attemptId !== credential.attemptId ||
        broker.grantDigest !== credential.grantDigest
      )
        return yield* apiClientError(
          "credential_unavailable",
          "The protected inspection route is unavailable.",
        )
      yield* verifyApiGateway(
        connection,
        `inspect:${globalThis.crypto.randomUUID()}`,
      ).pipe(Effect.provideService(ApiBrokerTransport, broker))
      return {
        origin: connection.gatewayUrl,
        token: `outer-attempt-api:${credential.grantDigest}`,
        broker,
        delegated: credential,
      }
    }
    if (
      resident ||
      credential.kind !== "computer_local_owner_session" ||
      connection.broker
    )
      return yield* apiClientError(
        "credential_unavailable",
        "Inspection requires an existing owner credential or protected Attempt handle.",
      )
    if (
      credential.expiresAt !== null &&
      Date.parse(credential.expiresAt) <= (yield* Clock.currentTimeMillis)
    )
      return yield* apiClientError(
        "credential_unavailable",
        "The saved owner inspection session has expired. Sign in again.",
      )
    yield* verifyApiGateway(
      connection,
      `inspect:${globalThis.crypto.randomUUID()}`,
    )
    return { origin: connection.gatewayUrl, token: credential.token }
  })
}

const MAX_CAPTURE_FILE_BYTES = 268_435_456

function readCapture(file: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const isLink = yield* fs.readLink(file).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (isLink)
        return yield* apiClientError(
          "invalid_input",
          "Offline captures cannot be symbolic links.",
        )
      const handle = yield* fs.open(file, { flag: "r" })
      const info = yield* handle.stat
      if (info.type !== "File" || info.size > BigInt(MAX_CAPTURE_FILE_BYTES))
        return yield* apiClientError(
          "invalid_input",
          "Offline captures must be regular files of at most 256 MiB.",
        )
      let totalBytes = 0
      const handleStream = Stream.unfold(undefined, () =>
        handle.readAlloc(65_536).pipe(
          Effect.flatMap((next) => {
            if (Option.isNone(next) || next.value.byteLength === 0)
              return Effect.succeed(undefined)
            totalBytes += next.value.byteLength
            if (totalBytes > MAX_CAPTURE_FILE_BYTES)
              return Effect.fail(
                apiClientError(
                  "invalid_input",
                  "Offline captures must be regular files of at most 256 MiB.",
                ),
              )
            return Effect.succeed([next.value, undefined] as const)
          }),
        ),
      )
      let count = 0
      let footer = false
      let saved = false
      yield* boundedInspectionLines(handleStream).pipe(
        Stream.runForEach((line) =>
          Effect.gen(function* () {
            if (footer || saved)
              return yield* apiClientError(
                "invalid_input",
                "Unexpected data after the capture ended.",
              )
            if (count === 0) {
              const capture = Schema.decodeUnknownOption(
                Schema.fromJsonString(InspectionCaptureSchema),
              )(line)
              if (capture._tag === "Some") {
                saved = true
                yield* output(JSON.stringify(capture.value))
                return undefined
              }
            }
            const item = yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(InspectionRecordingSchema),
            )(line)
            if ((count === 0) !== (item.kind === "header"))
              return yield* apiClientError(
                "invalid_input",
                "The recording must begin with exactly one header.",
              )
            count++
            footer = item.kind === "footer"
            yield* output(JSON.stringify(item))
            return undefined
          }),
        ),
      )
      if (!saved && !footer)
        yield* output(
          "Recording has no footer; capture completion is unconfirmed.",
          true,
        )
      return undefined
    }),
  )
}

function watchInspection(input: {
  readonly connection: InspectorConnection
  readonly path: string
  readonly snapshot: TaskInspection
  readonly destination?: string
  readonly maxBytes: number
  readonly json: boolean
  readonly exclusions: ReadonlyArray<string>
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const queue = yield* Queue.dropping<TaskInspectionFrame, Cause.Done>(8)
      yield* Effect.addFinalizer(() => Queue.shutdown(queue))
      let dropped = 0
      const recorder = input.destination
        ? yield* makeInspectionRecorder({
            destination: input.destination,
            exclusions: input.exclusions,
            taskId: input.snapshot.task.taskId,
            maxBytes: input.maxBytes,
          })
        : undefined
      let recordingFailed = false
      const emit = (frame: TaskInspectionFrame) =>
        Effect.gen(function* () {
          const portable: TaskInspectionFrame =
            frame.kind === "snapshot"
              ? { kind: "snapshot", snapshot: portableSnapshot(frame.snapshot) }
              : frame
          if (recorder && !recordingFailed) {
            const result = yield* recorder
              .append(portable)
              .pipe(Effect.catch(() => Effect.succeed("failed" as const)))
            if (result === "size_limit" || result === "failed") {
              recordingFailed = true
              yield* output(
                `Recording stopped: ${result}. Watching continues.`,
                true,
              )
            }
          }
          yield* output(
            input.json || portable.kind !== "snapshot"
              ? JSON.stringify(portable)
              : renderInspection(portable.snapshot),
          )
        })
      const watchPath = input.path.replace("/inspection", "/inspection/watch")
      yield* inspectionEvents(input.connection, watchPath).pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            if (!Queue.offerUnsafe(queue, frame)) dropped++
          }),
        ),
        Effect.onExit(() => Queue.end(queue)),
        Effect.catch(() => Effect.void),
        Effect.forkScoped,
      )
      yield* Stream.fromQueue(queue).pipe(
        Stream.runForEach((frame) =>
          Effect.gen(function* () {
            if (dropped > 0) {
              const count = dropped
              dropped = 0
              yield* emit({
                kind: "gap",
                observedAt: yield* captureTime,
                reason: `client_buffer_overflow:${count}`,
              })
              yield* emit({
                kind: "snapshot",
                snapshot: yield* inspectionJson(
                  input.connection,
                  input.path,
                  TaskInspectionSchema,
                ),
              })
            }
            if (frame.kind === "changed")
              yield* emit({
                kind: "snapshot",
                snapshot: yield* inspectionJson(
                  input.connection,
                  input.path,
                  TaskInspectionSchema,
                ),
              })
            else yield* emit(frame)
          }),
        ),
      )
      yield* emit({
        kind: "gap",
        observedAt: yield* captureTime,
        reason: "disconnected; reattach for a fresh snapshot",
      })
      return yield* apiClientError(
        "transport_unavailable",
        "Watch disconnected. Re-run the command to attach again; transient events are not replayed.",
      )
    }),
  )
}

export function executeInspectorCli(input: {
  readonly argv: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly userId: number | undefined
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const { options, limit, maxBytes } = yield* parseInspectorArguments(
        input.argv,
      )
      if (options.has("--help")) return yield* output(help)
      const offline = options.get("--read")
      if (offline) return yield* readCapture(offline)
      const validSegment = (flag: string, value: string | undefined) => {
        if (value === undefined) return Effect.succeed(undefined)
        const trimmed = value.trim()
        if (
          value !== trimmed ||
          trimmed.length === 0 ||
          trimmed === "." ||
          trimmed === ".."
        )
          return Effect.fail(
            apiClientError(
              "invalid_input",
              `${flag} must be a non-empty identifier without dot segments.`,
            ),
          )
        return Effect.succeed(trimmed)
      }
      const taskId = yield* validSegment("--task", options.get("--task"))
      if (taskId === undefined)
        return yield* apiClientError("invalid_input", "--task is required.")
      const entryId = yield* validSegment("--entry", options.get("--entry"))
      const artifact = yield* validSegment(
        "--artifact",
        options.get("--artifact"),
      )
      const connection = yield* inspectorConnection(
        options,
        input.environment,
        input.userId,
      )
      const base = `/gateway/v1/internal/tasks/${encodeURIComponent(taskId)}/inspection`
      const attempt = options.get("--attempt")
      const snapshotPath = `${base}${attempt ? `?attemptId=${encodeURIComponent(attempt)}` : ""}`
      const snapshot = yield* inspectionJson(
        connection,
        snapshotPath,
        TaskInspectionSchema,
      )
      const path = yield* Path.Path
      const exclusions = [
        ...(snapshot.recordingExclusions ?? []),
        path.resolve(".outer"),
        ...[
          "OUTER_RUNTIME_ROOT",
          "OUTER_GATEWAY_SQLITE_PATH",
          "OUTER_SHARED_DATA_DIR",
          "OUTER_SHARED_STORE_DIR",
          "OUTER_SHARED_WORKSPACES_DIR",
        ].flatMap((key) =>
          input.environment[key] ? [input.environment[key]] : [],
        ),
      ]
      if (
        (options.has("--save") || options.has("--record")) &&
        !snapshot.recordingExclusions?.length
      )
        return yield* apiClientError(
          "invalid_configuration",
          "This Gateway cannot identify its runtime storage for safe recording.",
        )
      if (options.has("--watch"))
        return yield* watchInspection({
          connection,
          path: snapshotPath,
          snapshot,
          destination: options.get("--record"),
          maxBytes,
          json: options.has("--json"),
          exclusions,
        })
      const selected = options.has("--history")
        ? yield* inspectionJson(
            connection,
            `${base}/history?limit=${limit}${options.has("--cursor") ? `&cursor=${encodeURIComponent(options.get("--cursor")!)}` : ""}`,
            TaskInspectionHistorySchema,
          )
        : entryId
          ? yield* inspectionJson(
              connection,
              `${base}/entries/${encodeURIComponent(entryId)}`,
              TaskInspectionEntrySchema,
            )
          : artifact
            ? yield* inspectionJson(
                connection,
                `${base}/artifacts/${encodeURIComponent(artifact)}`,
                TaskInspectionArtifactSchema,
              )
            : portableSnapshot(snapshot)
      const destination = options.get("--save")
      if (destination) {
        const bytes = new TextEncoder().encode(
          `${JSON.stringify({ schemaVersion: INSPECTOR_CAPTURE_SCHEMA_VERSION, kind: "save", capturedAt: yield* captureTime, snapshot: portableSnapshot(snapshot), selected })}\n`,
        )
        if (bytes.byteLength > TASK_INSPECTION_MAX_BYTES)
          return yield* apiClientError(
            "response_too_large",
            "The combined capture exceeds one MiB; select a smaller history page.",
          )
        const file = yield* openInspectionOutput(destination, exclusions)
        yield* file.writeAll(bytes)
      }
      yield* output(
        options.has("--json") || options.has("--history") || entryId || artifact
          ? JSON.stringify(selected)
          : renderInspection(snapshot),
      )
      return undefined
    }),
  )
}

export function runInspectorCli(argv: ReadonlyArray<string>) {
  return executeInspectorCli({
    argv,
    environment: process.env,
    userId: process.getuid?.(),
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : output(
            Cause.findErrorOption(cause).pipe((error) =>
              error._tag === "Some" && error.value instanceof ApiClientError
                ? error.value.message
                : "Inspection could not complete.",
            ),
            true,
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                process.exitCode = 1
              }),
            ),
          ),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(BunServices.layer),
    Effect.provide(NodeCrypto.layer),
  )
}
