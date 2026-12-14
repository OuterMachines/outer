import {
  followHeldExecProcess,
  heldExecJobsRunning,
  type HeldExecExit,
  type HeldExecProcess,
  parkHeldExecProcess,
  stopHeldExecProcess,
} from "@outermachines/visor/agent/held-process"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  PlaceExit,
  PlaceOutputOffsets,
  PlaceOutputPiece,
} from "@outer/gate/contracts/place-call"
import {
  localPlacesStopSilently,
  type LocalPlaceInstance,
} from "@outer/services/host-process"
import type { PlaceError } from "@outer/services/place"
import { eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Schema,
  type Scope,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  taskRows,
  type TaskRowStatus,
} from "#outer/execution-core/task-row-schema"
import type { PlaceJobNotices } from "#outer/execution-host/place-job-notices"
import {
  claimPlaceProcessDelivery,
  commandsOfPlacedAttempt,
  heldPlaceProcesses,
  keptCommandOf,
  keptJobsOf,
  latestKeptCommandOf,
  type PlaceProcessRecord,
  runningKeptCommandsOf,
  runningPlaceProcesses,
  settlePlaceProcess,
} from "#outer/local-places/repository"
import {
  openPlaceSpool,
  placeOutputFolder,
  readPlaceSpool,
  readPlaceSpoolFrom,
  readPlaceSpoolStreams,
  type SpooledOutput,
} from "#outer/local-places/spool"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"

const ENDED_TASK_ROW_STATUSES: ReadonlySet<TaskRowStatus> = new Set([
  "succeeded",
  "failed",
  "canceled",
])
const TASK_CHECK_EVERY = Duration.seconds(2)
const KEPT_OUTPUT_SHOWN_BYTES = 262_144
const KEPT_CALL_CHECK_EVERY = Duration.millis(250)
const KEPT_READ_POLL = Duration.millis(200)
const FOLDER_TRAILERS = /\u001eouter-place-folder:[^\u001e]*\u001e\n?/gu

export const LocalPlacesKeptNotices = Context.Reference<
  Deferred.Deferred<PlaceJobNotices>
>("@outer/distro/LocalPlacesKeptNotices", {
  defaultValue: () => Deferred.makeUnsafe<PlaceJobNotices>(),
})

type FollowedCommands = Map<string, HeldExecProcess<PlaceError>>

const LocalPlacesFollowedKept = Context.Reference<FollowedCommands>(
  "@outer/distro/LocalPlacesFollowedKept",
  { defaultValue: () => new Map() },
)

const followedKey = (record: PlaceProcessRecord) =>
  `${record.instanceId}\u0000${record.processRef}`

const KEPT_STREAM_LOST = "Outer no longer read its output"

const ExitSchema = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  exitSignal: Schema.optional(Schema.String),
})

const decodeExit = Schema.decodeUnknownOption(Schema.fromJsonString(ExitSchema))

const endedHow = (exitJson: string | null) => {
  const exit = exitJson === null ? Option.none() : decodeExit(exitJson)
  if (Option.isNone(exit)) return "ended"
  if (exit.value.exitSignal !== undefined)
    return `ended on signal ${exit.value.exitSignal}`
  return exit.value.exitCode === null
    ? "ended"
    : `ended with exit code ${String(exit.value.exitCode)}`
}

const outputText = (output: SpooledOutput) =>
  [
    ...(output.lost > 0
      ? [
          `(${String(output.lost)} bytes of its output were lost before Outer kept them.)`,
        ]
      : []),
    ...(output.leftOut > 0
      ? [
          `(The first ${String(output.leftOut)} bytes of its ${String(output.bytes)} bytes of output are left out here.)`,
        ]
      : []),
    ...(output.notKept > 0
      ? [
          `(Its last ${String(output.notKept)} bytes of output went past what Outer keeps of one command and were not kept.)`,
        ]
      : []),
    output.text.length === 0
      ? "(It wrote no output.)"
      : output.text.replaceAll(FOLDER_TRAILERS, ""),
  ].join("\n")

export const taskEnded = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  database.db
    .select({ status: taskRows.status })
    .from(taskRows)
    .where(eq(taskRows.taskId, taskId))
    .get()
    .pipe(
      Effect.map(
        (row) => row === undefined || ENDED_TASK_ROW_STATUSES.has(row.status),
      ),
      Effect.orElseSucceed(() => false),
    )

const spoolFolderOf = (record: PlaceProcessRecord) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return placeOutputFolder(
      path,
      outerRuntimeRoots(path).root,
      record.instanceId,
    )
  })

const keptOutput = (record: PlaceProcessRecord) =>
  Effect.gen(function* () {
    return yield* readPlaceSpool({
      folder: yield* spoolFolderOf(record),
      processRef: record.processRef,
      maximumBytes: KEPT_OUTPUT_SHOWN_BYTES,
    })
  })

const recoveryGuidance = (
  record: PlaceProcessRecord,
  exitJson: string | null,
) => {
  if (record.toolCallId === null || !/:bridge:[0-9]+$/u.test(record.toolCallId))
    return ""
  const exit = exitJson === null ? Option.none() : decodeExit(exitJson)
  return Option.isSome(exit) &&
    (exit.value.exitCode !== null || exit.value.exitSignal !== undefined)
    ? "The command's exit is now confirmed. Do not repeat it. If the program failed, use a fresh program_run for any remaining work. "
    : "The command's outcome is unconfirmed. Check its effects before retrying. "
}

const placeName = (record: PlaceProcessRecord) =>
  record.placeId ?? "this computer's place"

const commandOf = (record: PlaceProcessRecord) =>
  `${record.command ?? record.processRef}${record.toolCallId === null ? "" : ` (${record.toolCallId})`}`

const tellKept = (
  database: SqliteGatewayDatabaseService,
  record: PlaceProcessRecord,
  from: ReadonlyArray<"promised" | null>,
  text: (output: SpooledOutput) => string,
) =>
  Effect.gen(function* () {
    if (record.taskId === null) return
    if (yield* taskEnded(database, record.taskId)) return
    if (
      !(yield* claimPlaceProcessDelivery(database, {
        instanceId: record.instanceId,
        processRef: record.processRef,
        from,
        to: "message",
      }))
    )
      return
    const notices = yield* Deferred.await(yield* LocalPlacesKeptNotices).pipe(
      Effect.timeoutOption(Duration.seconds(30)),
    )
    if (Option.isNone(notices)) return
    yield* notices.value({
      taskId: record.taskId,
      key: `kept:${record.instanceId}:${record.processRef}`,
      text: text(yield* keptOutput(record)),
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A kept command ended, and its Task could not be told its output.",
        { processRef: record.processRef, cause: Cause.pretty(cause) },
      ),
    ),
  )

export const keptCallEnded = (
  database: SqliteGatewayDatabaseService,
  call: { readonly taskId: string; readonly toolCallId: string },
  ending:
    | {
        readonly exit: {
          readonly exitCode: number | null
          readonly exitSignal?: string | undefined
        }
      }
    | { readonly lost: string },
) =>
  Effect.gen(function* () {
    const record = yield* keptCommandOf(database, call)
    if (record === undefined || record.delivery !== "promised") return
    if ("lost" in ending)
      yield* settlePlaceProcess(database, {
        instanceId: record.instanceId,
        processRef: record.processRef,
        state: "ended",
        exitJson: null,
        endedReason: ending.lost,
      })
    yield* tellKept(database, record, ["promised"], (output) =>
      "lost" in ending
        ? `The command ${commandOf(record)}, which went on running in ${placeName(record)} after its turn was cut off, could not be kept to its end: ${ending.lost}. The output Outer kept of it follows:\n${outputText(output)}\n(end of its output)`
        : `The command ${commandOf(record)} went on running in ${placeName(record)} after its turn was cut off, and it ${endedHow(
            JSON.stringify({
              exitCode: ending.exit.exitCode,
              ...(ending.exit.exitSignal === undefined
                ? {}
                : { exitSignal: ending.exit.exitSignal }),
            }),
          )}. ${recoveryGuidance(record, JSON.stringify(ending.exit))}Its whole output follows:\n${outputText(output)}\n(end of its output)`,
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "A command Outer promised to a Task ended, and its Task could not be told.",
        {
          taskId: call.taskId,
          toolCallId: call.toolCallId,
          cause: Cause.pretty(cause),
        },
      ),
    ),
  )

export const keptCallsRunning = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  runningKeptCommandsOf(database, taskId).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orElseSucceed(() => false),
  )

export const keptCallsEnded = (
  database: SqliteGatewayDatabaseService,
  taskId: string,
) =>
  Effect.gen(function* () {
    while (yield* keptCallsRunning(database, taskId))
      yield* Effect.sleep(KEPT_CALL_CHECK_EVERY)
  })

export type KeptRun = {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly folder?: string
}

const FOLDER_TRAILER = /\u001eouter-place-folder:([^\u001e]*)\u001e/gu

export const keptRunResult = (
  database: SqliteGatewayDatabaseService,
  call: {
    readonly taskId: string
    readonly toolCallIds: ReadonlyArray<string>
  },
) =>
  Effect.gen(function* () {
    if (call.toolCallIds.length === 0) return Option.none<KeptRun>()
    const followed = yield* LocalPlacesFollowedKept
    let record = yield* latestKeptCommandOf(database, call)
    while (record?.state === "running" && followed.has(followedKey(record))) {
      yield* Effect.sleep(KEPT_CALL_CHECK_EVERY)
      record = yield* latestKeptCommandOf(database, call)
    }
    if (record?.state !== "exited") return Option.none<KeptRun>()
    const exit =
      record.exitJson === null ? Option.none() : decodeExit(record.exitJson)
    if (Option.isNone(exit)) return Option.none<KeptRun>()
    const streams = yield* readPlaceSpoolStreams({
      folder: yield* spoolFolderOf(record),
      processRef: record.processRef,
    })
    if (!streams.whole) return Option.none<KeptRun>()
    yield* claimPlaceProcessDelivery(database, {
      instanceId: record.instanceId,
      processRef: record.processRef,
      from: [null, "promised"],
      to: "note",
    })
    const folder = [
      ...`${streams.stdout}${streams.stderr}`.matchAll(FOLDER_TRAILER),
    ].at(-1)?.[1]
    const kept: KeptRun = {
      stdout: streams.stdout.replaceAll(FOLDER_TRAILERS, ""),
      stderr: streams.stderr.replaceAll(FOLDER_TRAILERS, ""),
      exitCode:
        exit.value.exitSignal === undefined ? exit.value.exitCode : null,
      ...(folder === undefined ? {} : { folder }),
    }
    return Option.some(kept)
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logInfo(
            "A command a program's cut-off run had started could not be read back, so it is refused as possibly run.",
            { taskId: call.taskId, cause: Cause.pretty(cause) },
          ).pipe(Effect.as(Option.none<KeptRun>())),
    ),
  )

const settledCallSaid = (
  database: SqliteGatewayDatabaseService,
  record: PlaceProcessRecord,
) =>
  Effect.gen(function* () {
    const where = placeName(record)
    if (record.state === "exited") {
      if (
        yield* claimPlaceProcessDelivery(database, {
          instanceId: record.instanceId,
          processRef: record.processRef,
          from: [null, "promised"],
          to: "note",
        })
      )
        return Option.some(
          `it was still running when its turn was cut off; it went on in ${where} and ${endedHow(record.exitJson)}. ${recoveryGuidance(record, record.exitJson)}Its whole output follows:\n${outputText(yield* keptOutput(record))}\n(end of its output)`,
        )
      return record.delivery === "message"
        ? Option.some(
            `it was still running when its turn was cut off; it went on in ${where} and ${endedHow(record.exitJson)}, and its whole output was sent to this Task as a message`,
          )
        : Option.none<string>()
    }
    if (record.state === "ended") {
      if (
        yield* claimPlaceProcessDelivery(database, {
          instanceId: record.instanceId,
          processRef: record.processRef,
          from: [null, "promised"],
          to: "note",
        })
      )
        return Option.some(
          `it ended in ${where} before it finished, because ${record.endedReason ?? "its place ended"}; it is not run again`,
        )
      return record.delivery === "message"
        ? Option.some(
            `it ended in ${where} before it finished, because ${record.endedReason ?? "its place ended"}; the output Outer kept of it was sent to this Task as a message, and it is not run again`,
          )
        : Option.none<string>()
    }
    return Option.none<string>()
  })

export const keptCallSaid = (
  database: SqliteGatewayDatabaseService,
  call: { readonly taskId: string; readonly toolCallId: string },
  held: Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const record = yield* keptCommandOf(database, call)
    if (record === undefined) return Option.none<string>()
    if (record.state !== "running")
      return yield* settledCallSaid(database, record)
    const followed = (yield* LocalPlacesFollowedKept).has(followedKey(record))
    if (!followed && !(yield* held)) {
      yield* settlePlaceProcess(database, {
        instanceId: record.instanceId,
        processRef: record.processRef,
        state: "ended",
        exitJson: null,
        endedReason: KEPT_STREAM_LOST,
      })
      return yield* settledCallSaid(
        database,
        (yield* keptCommandOf(database, call)) ?? record,
      )
    }
    if (
      record.delivery !== "promised" &&
      !(yield* claimPlaceProcessDelivery(database, {
        instanceId: record.instanceId,
        processRef: record.processRef,
        from: [null],
        to: "promised",
      }))
    )
      return Option.none<string>()
    const now = (yield* keptCommandOf(database, call)) ?? record
    if (now.state !== "running") return yield* settledCallSaid(database, now)
    return Option.some(
      `it was still running when its turn was cut off, and it goes on running in ${placeName(record)}; when it ends, Outer sends its whole output to this Task as a message, so do not run it again`,
    )
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

export type KeptCommandRead =
  | {
      readonly kind: "output"
      readonly output: ReadonlyArray<PlaceOutputPiece>
      readonly exit: PlaceExit | null
    }
  | { readonly kind: "ended"; readonly reason: string }

const placeExitOf = (exitJson: string | null): PlaceExit => {
  const exit = exitJson === null ? Option.none() : decodeExit(exitJson)
  return Option.isNone(exit)
    ? { exitCode: null, signal: null }
    : {
        exitCode:
          exit.value.exitCode === null ? null : Math.trunc(exit.value.exitCode),
        signal: exit.value.exitSignal ?? null,
      }
}

export const keptCommandRead = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly exact?: PlaceProcessRecord
    readonly taskId: string
    readonly toolCallId: string
    readonly placeId: string
    readonly from: PlaceOutputOffsets
    readonly maximumBytes: number
    readonly waitMs: number
  },
) =>
  Effect.gen(function* () {
    const first = yield* keptCommandOf(database, input)
    if (first === undefined || first.placeId !== input.placeId)
      return Option.none<KeptCommandRead>()
    const folder = yield* spoolFolderOf(first)
    const deadline = (yield* Clock.currentTimeMillis) + input.waitMs
    while (true) {
      const record = (yield* keptCommandOf(database, input)) ?? first
      const read = yield* readPlaceSpoolFrom({
        folder,
        processRef: record.processRef,
        from: input.from,
        maximumBytes: input.maximumBytes,
      })
      const whole =
        read.reached.stdout >= read.ends.stdout &&
        read.reached.stderr >= read.ends.stderr
      const settled = record.state !== "running"
      if (
        read.pieces.length > 0 ||
        settled ||
        (yield* Clock.currentTimeMillis) >= deadline
      ) {
        if (settled && whole && record.state === "ended")
          return Option.some<KeptCommandRead>({
            kind: "ended",
            reason: `${record.command ?? record.processRef} went on in ${placeName(record)} after its computer's Gateway restarted, and then ${record.endedReason ?? "it ended"}.`,
          })
        const exit = settled && whole ? placeExitOf(record.exitJson) : null
        if (exit !== null)
          yield* claimPlaceProcessDelivery(database, {
            instanceId: record.instanceId,
            processRef: record.processRef,
            from: [null],
            to: "note",
          })
        return Option.some<KeptCommandRead>({
          kind: "output",
          output: read.pieces.map((piece) => ({
            stream: piece.stream,
            offset: piece.offset,
            data: Base64.encode(piece.bytes),
          })),
          exit,
        })
      }
      yield* Effect.sleep(KEPT_READ_POLL)
    }
  }).pipe(Effect.orElseSucceed(() => Option.none<KeptCommandRead>()))

export const keptCommandStatus = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly exact?: PlaceProcessRecord
    readonly taskId: string
    readonly toolCallId: string
    readonly placeId: string
  },
) =>
  keptCommandOf(database, input).pipe(
    Effect.map((record) =>
      record === undefined || record.placeId !== input.placeId
        ? Option.none<KeptCommandRead>()
        : record.state === "ended"
          ? Option.some<KeptCommandRead>({
              kind: "ended",
              reason: `${record.command ?? record.processRef} went on in ${placeName(record)} after its computer's Gateway restarted, and then ${record.endedReason ?? "it ended"}.`,
            })
          : Option.some<KeptCommandRead>({
              kind: "output",
              output: [],
              exit:
                record.state === "exited" ? placeExitOf(record.exitJson) : null,
            }),
    ),
    Effect.orElseSucceed(() => Option.none<KeptCommandRead>()),
  )

export const confirmKeptCommandStop = (
  database: SqliteGatewayDatabaseService,
  input: { readonly taskId: string; readonly placeId: string },
) =>
  Effect.gen(function* () {
    const record = yield* keptCommandOf(database, {
      taskId: input.taskId,
      toolCallId: "command",
    })
    if (!record || record.placeId !== input.placeId) return false
    return yield* confirmKeptProcessStop(record)
  }).pipe(Effect.orElseSucceed(() => false))

export const hostedCommandRecord = (
  database: SqliteGatewayDatabaseService,
  input: {
    readonly taskId: string
    readonly placeId: string
    readonly attemptId: string
    readonly matches: (toolCallId: string | null) => boolean
  },
) =>
  Effect.gen(function* () {
    const matches = (yield* commandsOfPlacedAttempt(database, input)).filter(
      (record) => input.matches(record.toolCallId),
    )
    return matches.length === 1 ? matches[0] : undefined
  }).pipe(Effect.orElseSucceed(() => undefined))

export const confirmKeptProcessStop = (record: PlaceProcessRecord) =>
  Effect.gen(function* () {
    if (record.state === "exited") return true
    if (record.state !== "running" && record.state !== "jobs") return false
    const held = (yield* LocalPlacesFollowedKept).get(followedKey(record))
    if (held) yield* stopHeldExecProcess(held)
    return false
  })

type KeeperDependencies = {
  readonly database: SqliteGatewayDatabaseService
  readonly scope: Scope.Scope
  readonly startedAt: number
  readonly idle: (instanceId: string) => Effect.Effect<void>
}

export const makeLocalPlaceKeeper = (dependencies: KeeperDependencies) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const provided = <A, E>(
      effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
    ) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )
    return keeperWith(dependencies, provided)
  })

const keeperWith = (
  dependencies: KeeperDependencies,
  provided: <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  ) => Effect.Effect<A, E>,
) => {
  const { database } = dependencies
  const followed = new Map<string, Set<string>>()
  type KeptServer = {
    readonly record: PlaceProcessRecord
    readonly since: number
    readonly parking: Fiber.Fiber<void>
  }
  const keptServers = new Map<string, Map<string, KeptServer>>()
  type KeptHolder = {
    readonly record: PlaceProcessRecord
    readonly parking: Fiber.Fiber<void>
  }
  const keptHolders = new Map<string, Map<string, KeptHolder>>()
  const holdKept = (instance: LocalPlaceInstance, record: PlaceProcessRecord) =>
    Effect.gen(function* () {
      let done = false
      let entry: KeptHolder | undefined
      const parking = yield* parkHeldExecProcess(
        heldOf(instance, record.processRef),
      ).pipe(
        Effect.flatMap((exit) =>
          settle(record, "exited", { exit }).pipe(Effect.asVoid),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logInfo(
                "Outer lost the stream of a command host or sandbox bridge it kept through a Gateway restart.",
                {
                  instanceId: record.instanceId,
                  processRef: record.processRef,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            done = true
            const held = keptHolders.get(instance.instanceId)
            if (entry !== undefined && held?.get(record.processRef) === entry)
              held.delete(record.processRef)
          }),
        ),
        Effect.forkIn(dependencies.scope),
      )
      if (done) return
      let held = keptHolders.get(instance.instanceId)
      if (held === undefined) {
        held = new Map()
        keptHolders.set(instance.instanceId, held)
      }
      const keptEntry: KeptHolder = { record, parking }
      entry = keptEntry
      held.set(record.processRef, keptEntry)
    })
  const letGo = (instanceId: string, processRef: string) =>
    Effect.gen(function* () {
      const entry = keptHolders.get(instanceId)?.get(processRef)
      if (entry === undefined) return
      keptHolders.get(instanceId)?.delete(processRef)
      yield* Fiber.interrupt(entry.parking)
    })
  const park = (
    instance: LocalPlaceInstance,
    record: PlaceProcessRecord,
    since: number,
    waiting: Map<string, KeptServer>,
  ) =>
    Effect.gen(function* () {
      if (record.serverKey === null) return
      const serverKey = record.serverKey
      let done = false
      let entry: KeptServer | undefined
      const parking = yield* parkHeldExecProcess(
        heldOf(instance, record.processRef),
      ).pipe(
        Effect.flatMap((exit) =>
          settle(record, "exited", { exit }).pipe(Effect.asVoid),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logInfo(
                "Outer lost the stream of a tool server it kept through a Gateway restart.",
                {
                  instanceId: record.instanceId,
                  processRef: record.processRef,
                  cause: Cause.pretty(cause),
                },
              ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            done = true
            if (entry !== undefined && waiting.get(serverKey) === entry)
              waiting.delete(serverKey)
          }),
        ),
        Effect.forkIn(dependencies.scope),
      )
      if (done) return
      const keptEntry: KeptServer = { record, since, parking }
      entry = keptEntry
      waiting.set(serverKey, keptEntry)
    })

  const heldOf = (
    instance: LocalPlaceInstance,
    processRef: string,
  ): HeldExecProcess<PlaceError> => ({
    target: { path: `local:${instance.instanceId}`, dial: instance.openStream },
    fence: instance.fence,
    processRef,
  })

  const settle = (
    record: PlaceProcessRecord,
    state: "jobs" | "exited" | "ended",
    detail: { readonly exit?: HeldExecExit; readonly reason?: string },
  ) =>
    settlePlaceProcess(database, {
      instanceId: record.instanceId,
      processRef: record.processRef,
      state,
      exitJson:
        detail.exit === undefined
          ? null
          : JSON.stringify({
              exitCode: detail.exit.exitCode,
              ...(detail.exit.exitSignal === undefined
                ? {}
                : { exitSignal: detail.exit.exitSignal }),
            }),
      endedReason: detail.reason ?? null,
    }).pipe(Effect.orElseSucceed(() => undefined))

  const stop = (
    instance: LocalPlaceInstance,
    record: PlaceProcessRecord,
    reason: string,
  ) =>
    stopHeldExecProcess(heldOf(instance, record.processRef)).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "A kept process of a local place could not be stopped; it may have ended already.",
          {
            instanceId: record.instanceId,
            processRef: record.processRef,
            cause: cause.message,
          },
        ),
      ),
      Effect.andThen(settle(record, "ended", { reason })),
    )

  const toldOnce = (
    record: PlaceProcessRecord,
    from: ReadonlyArray<"promised" | null>,
    text: (output: SpooledOutput) => string,
  ) => tellKept(database, record, from, text)

  const tell = (record: PlaceProcessRecord, exit: HeldExecExit) =>
    toldOnce(
      record,
      ["promised"],
      (output) =>
        `The command ${commandOf(record)} was still running in ${placeName(record)} when the computer stopped. It went on and ${endedHow(
          JSON.stringify({
            exitCode: exit.exitCode,
            ...(exit.exitSignal === undefined
              ? {}
              : { exitSignal: exit.exitSignal }),
          }),
        )}. Its whole output follows:\n${outputText(output)}\n(end of its output)`,
    )

  const watchTask = (taskId: string) =>
    Effect.gen(function* () {
      while (!(yield* taskEnded(database, taskId)))
        yield* Effect.sleep(TASK_CHECK_EVERY)
    })

  const commandsWithin = (instanceId: string, hostRef: string) =>
    heldPlaceProcesses(database, instanceId).pipe(
      Effect.map(
        (rows) =>
          rows.filter(
            (row) => row.role === "command" && row.withinRef === hostRef,
          ).length,
      ),
      Effect.orElseSucceed(() => 0),
    )

  const released = (instance: LocalPlaceInstance, record: PlaceProcessRecord) =>
    Effect.gen(function* () {
      const refs = followed.get(instance.instanceId)
      refs?.delete(record.processRef)
      const kept = yield* LocalPlacesFollowedKept
      kept.delete(followedKey(record))
      if (record.withinRef !== null) {
        const rows = yield* heldPlaceProcesses(database, instance.instanceId)
        const host = rows.find(
          (row) =>
            row.processRef === record.withinRef && row.role === "command-host",
        )
        if (
          host !== undefined &&
          !(refs?.has(host.processRef) ?? false) &&
          (yield* commandsWithin(instance.instanceId, host.processRef)) === 0
        ) {
          yield* letGo(instance.instanceId, host.processRef)
          yield* stop(
            instance,
            host,
            "the commands Outer kept in it after a Gateway restart ended",
          )
        }
      }
      if (refs === undefined || refs.size === 0) {
        followed.delete(instance.instanceId)
        yield* dependencies.idle(instance.instanceId)
      }
    }).pipe(Effect.orElseSucceed(() => undefined))

  const follow = (instance: LocalPlaceInstance, record: PlaceProcessRecord) =>
    Effect.suspend(() => {
      let handedToJobs = false
      return Effect.gen(function* () {
        const taskId = record.taskId
        if (taskId === null) return
        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const spool = yield* openPlaceSpool({
              folder: yield* spoolFolderOf(record),
              processRef: record.processRef,
            })
            return yield* followHeldExecProcess({
              ...heldOf(instance, record.processRef),
              offsets: spool.offsets,
              keep: spool.append,
              skipped: spool.skipped,
              stopsSilently: localPlacesStopSilently,
            })
          }),
        ).pipe(
          Effect.map((exit) => ({ kind: "exited" as const, exit })),
          Effect.raceFirst(
            watchTask(taskId).pipe(Effect.as({ kind: "task-ended" as const })),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Outer could not follow a command it kept through a Gateway restart.",
              {
                instanceId: record.instanceId,
                processRef: record.processRef,
                cause: Cause.pretty(cause),
              },
            ).pipe(Effect.as({ kind: "lost" as const })),
          ),
        )
        if (outcome.kind === "exited") {
          const jobs = outcome.exit.jobs === true
          yield* settle(record, jobs ? "jobs" : "exited", {
            exit: outcome.exit,
          })
          yield* tell(record, outcome.exit)
          if (jobs) {
            handedToJobs = true
            yield* Effect.forkIn(
              provided(keepJobs(instance, record)),
              dependencies.scope,
            )
          }
          return
        }
        if (outcome.kind === "task-ended") {
          yield* Effect.logInfo(
            `Outer ended ${record.command ?? record.processRef} of Task ${taskId} in ${placeName(record)}: the Task ended while Outer kept it.`,
            { instanceId: record.instanceId, processRef: record.processRef },
          )
          yield* stop(instance, record, "its Task ended")
          return
        }
        yield* settle(record, "ended", { reason: "Outer lost its stream" })
        yield* toldOnce(
          record,
          ["promised"],
          (output) =>
            `The command ${commandOf(record)}, which went on running in ${placeName(record)} after its turn was cut off, could not be kept to its end: Outer lost its stream. The output Outer kept of it follows:\n${outputText(output)}\n(end of its output)`,
        )
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            handedToJobs ? Effect.void : released(instance, record),
          ),
        ),
      )
    })

  const startFollowing = (
    instance: LocalPlaceInstance,
    record: PlaceProcessRecord,
  ) =>
    Effect.gen(function* () {
      let refs = followed.get(instance.instanceId)
      if (refs === undefined) {
        refs = new Set()
        followed.set(instance.instanceId, refs)
      }
      if (refs.has(record.processRef)) return
      refs.add(record.processRef)
      const kept = yield* LocalPlacesFollowedKept
      kept.set(followedKey(record), heldOf(instance, record.processRef))
      yield* Effect.forkIn(
        provided(follow(instance, record)),
        dependencies.scope,
      )
    })

  const keepJobs = (instance: LocalPlaceInstance, record: PlaceProcessRecord) =>
    Effect.gen(function* () {
      const taskId = record.taskId
      if (taskId === null) return
      while (true) {
        if (yield* taskEnded(database, taskId)) {
          yield* Effect.logInfo(
            `Outer ended the background jobs ${record.command ?? record.processRef} of Task ${taskId} left in ${placeName(record)}: the Task ended while Outer kept them.`,
            { instanceId: record.instanceId, processRef: record.processRef },
          )
          yield* stop(instance, record, "its Task ended")
          return
        }
        const running = yield* heldExecJobsRunning(
          heldOf(instance, record.processRef),
        ).pipe(Effect.orElseSucceed(() => true))
        if (!running) {
          yield* settle(record, "exited", {})
          return
        }
        yield* Effect.sleep(TASK_CHECK_EVERY)
      }
    }).pipe(Effect.ensuring(released(instance, record)))

  const startKeepingJobs = (
    instance: LocalPlaceInstance,
    record: PlaceProcessRecord,
  ) =>
    Effect.gen(function* () {
      let refs = followed.get(instance.instanceId)
      if (refs === undefined) {
        refs = new Set()
        followed.set(instance.instanceId, refs)
      }
      if (refs.has(record.processRef)) return
      refs.add(record.processRef)
      const kept = yield* LocalPlacesFollowedKept
      kept.set(followedKey(record), heldOf(instance, record.processRef))
      yield* Effect.forkIn(
        provided(keepJobs(instance, record)),
        dependencies.scope,
      )
    })

  const endEndedTasksWork = (
    instance: LocalPlaceInstance,
    rows: ReadonlyArray<PlaceProcessRecord>,
  ) =>
    Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          if (row.taskId === null) return
          if (!(yield* taskEnded(database, row.taskId))) return
          yield* Effect.logInfo(
            `Outer ended ${row.command ?? row.processRef} of Task ${row.taskId} in ${placeName(row)}: the Task ended while its place was away.`,
            { instanceId: row.instanceId, processRef: row.processRef },
          )
          yield* stop(instance, row, "its Task ended while its place was away")
        }),
      { discard: true },
    )

  const keeping = (instanceId: string) =>
    (followed.get(instanceId)?.size ?? 0) > 0

  const abandoned = (instanceId: string, reason: string) =>
    runningPlaceProcesses(database, instanceId).pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(
          rows.filter(
            (row) => row.role === "command" && row.delivery === "promised",
          ),
          (row) =>
            toldOnce(
              row,
              ["promised"],
              (output) =>
                `The command ${commandOf(row)}, which went on running in ${placeName(row)} after its turn was cut off, could not be kept to its end: ${reason}. The output Outer kept of it follows:\n${outputText(output)}\n(end of its output)`,
            ),
          { discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer could not tell the Tasks of a place that ended about the commands it kept.",
          { instanceId, cause: Cause.pretty(cause) },
        ),
      ),
    )

  const endedWithPlace = (instanceId: string, reason: string) =>
    heldPlaceProcesses(database, instanceId).pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => settle(row, "ended", { reason }), {
          discard: true,
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Outer could not record that the processes of a place that ended ended with it.",
          { instanceId, cause: Cause.pretty(cause) },
        ),
      ),
    )

  const takeServer = (instanceId: string, key: string) =>
    Effect.gen(function* () {
      const waiting = keptServers.get(instanceId)
      const entry = waiting?.get(key)
      if (waiting === undefined || entry === undefined)
        return Option.none<string>()
      waiting.delete(key)
      if (waiting.size === 0) keptServers.delete(instanceId)
      yield* Fiber.interrupt(entry.parking)
      return Option.some(entry.record.processRef)
    })

  const expireServers = (
    instance: LocalPlaceInstance,
    now: number,
    within: number,
  ) =>
    Effect.gen(function* () {
      const waiting = keptServers.get(instance.instanceId)
      if (waiting === undefined) return
      for (const [key, entry] of waiting) {
        if (now - entry.since < within) continue
        waiting.delete(key)
        yield* Fiber.interrupt(entry.parking)
        yield* stop(
          instance,
          entry.record,
          "no Task used it again after the Gateway restart",
        )
        if (entry.record.withinRef !== null)
          yield* stopIdleHost(instance, entry.record.withinRef)
      }
      if (waiting.size === 0) keptServers.delete(instance.instanceId)
    }).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.andThen(releaseIdleHolders(instance)),
    )

  const releaseIdleHolders = (instance: LocalPlaceInstance) =>
    Effect.gen(function* () {
      const hosts = [
        ...(keptHolders.get(instance.instanceId)?.values() ?? []),
      ].filter((entry) => entry.record.role === "command-host")
      for (const entry of hosts)
        yield* stopIdleHost(instance, entry.record.processRef)
      const bridges = [
        ...(keptHolders.get(instance.instanceId)?.values() ?? []),
      ].filter((entry) => entry.record.role === "bridge")
      if (bridges.length === 0) return
      const rows = yield* heldPlaceProcesses(database, instance.instanceId)
      if (
        rows.some(
          (row) =>
            row.startedAtMillis < dependencies.startedAt &&
            (row.role === "command" ||
              row.role === "command-host" ||
              row.role === "tool-server"),
        )
      )
        return
      for (const entry of bridges) {
        yield* letGo(instance.instanceId, entry.record.processRef)
        yield* stop(
          instance,
          entry.record,
          "the work Outer kept on its network after a Gateway restart ended",
        )
      }
    }).pipe(Effect.orElseSucceed(() => undefined))

  const stopIdleHost = (instance: LocalPlaceInstance, hostRef: string) =>
    Effect.gen(function* () {
      const rows = yield* heldPlaceProcesses(database, instance.instanceId)
      const host = rows.find(
        (row) => row.processRef === hostRef && row.role === "command-host",
      )
      if (
        host === undefined ||
        (followed.get(instance.instanceId)?.has(hostRef) ?? false) ||
        rows.some((row) => row.withinRef === hostRef)
      )
        return
      yield* letGo(instance.instanceId, host.processRef)
      yield* stop(
        instance,
        host,
        "the work Outer kept in it after a Gateway restart ended",
      )
    })

  return {
    keeping,
    takeServer,
    expireServers: (
      instance: LocalPlaceInstance,
      now: number,
      within: number,
    ) => provided(expireServers(instance, now, within)),
    forgetServers: (instanceId: string) =>
      Effect.gen(function* () {
        const waiting = keptServers.get(instanceId)
        keptServers.delete(instanceId)
        for (const entry of waiting?.values() ?? [])
          yield* Fiber.interrupt(entry.parking)
        const held = keptHolders.get(instanceId)
        keptHolders.delete(instanceId)
        for (const entry of held?.values() ?? [])
          yield* Fiber.interrupt(entry.parking)
      }),
    abandoned: (instanceId: string, reason: string) =>
      provided(
        abandoned(instanceId, reason).pipe(
          Effect.andThen(endedWithPlace(instanceId, reason)),
        ),
      ),
    takeOver: (instance: LocalPlaceInstance) =>
      provided(
        Effect.gen(function* () {
          const rows = (yield* runningPlaceProcesses(
            database,
            instance.instanceId,
          )).filter((row) => row.startedAtMillis < dependencies.startedAt)
          const open: Array<PlaceProcessRecord> = []
          const servers: Array<PlaceProcessRecord> = []
          const bridges: Array<PlaceProcessRecord> = []
          const jobs: Array<PlaceProcessRecord> = []
          for (const row of yield* keptJobsOf(database, instance.instanceId)) {
            if (row.startedAtMillis >= dependencies.startedAt) continue
            if (
              row.taskId !== null &&
              !(yield* taskEnded(database, row.taskId))
            )
              jobs.push(row)
            else
              yield* endEndedTasksWork(instance, [row]).pipe(
                Effect.andThen(
                  row.taskId === null
                    ? stop(instance, row, "no Task holds it")
                    : Effect.void,
                ),
              )
          }
          for (const row of rows) {
            if (row.role === "command") {
              if (
                row.taskId !== null &&
                !(yield* taskEnded(database, row.taskId))
              )
                open.push(row)
              else
                yield* endEndedTasksWork(instance, [row]).pipe(
                  Effect.andThen(
                    row.taskId === null
                      ? stop(instance, row, "no Task holds it")
                      : Effect.void,
                  ),
                )
              continue
            }
            if (row.role === "command-host") continue
            if (row.role === "bridge") {
              bridges.push(row)
              continue
            }
            if (row.role === "tool-server" && row.serverKey !== null) {
              servers.push(row)
              continue
            }
            yield* stop(
              instance,
              row,
              row.role === "runner"
                ? "its turn was cut off when the Gateway stopped, and a new runner picks it up"
                : "the Gateway that used it stopped",
            )
          }
          for (const row of open) yield* startFollowing(instance, row)
          for (const row of jobs) yield* startKeepingJobs(instance, row)
          const now = yield* Clock.currentTimeMillis
          const waiting = new Map<string, KeptServer>()
          if (servers.length > 0) keptServers.set(instance.instanceId, waiting)
          for (const row of servers)
            if (row.serverKey !== null) yield* park(instance, row, now, waiting)
          if (waiting.size > 0) {
            yield* Effect.logInfo(
              "Outer keeps the tool servers a place of this computer ran through a Gateway restart for the Tasks that used them.",
              {
                instanceId: instance.instanceId,
                servers: servers.map((row) => row.processRef),
              },
            )
          } else keptServers.delete(instance.instanceId)
          const kept = new Set([
            ...open.map((row) => row.withinRef),
            ...servers.map((row) => row.withinRef),
            ...jobs.map((row) => row.withinRef),
          ])
          for (const row of rows)
            if (row.role === "command-host")
              yield* kept.has(row.processRef)
                ? holdKept(instance, row)
                : stop(
                    instance,
                    row,
                    "no command Outer keeps runs in it after the Gateway restart",
                  )
          if (open.length === 0 && servers.length === 0 && jobs.length === 0)
            for (const row of bridges)
              yield* stop(
                instance,
                row,
                "no work Outer keeps uses its network after the Gateway restart",
              )
          else if (bridges.length > 0) {
            for (const row of bridges) yield* holdKept(instance, row)
            yield* Effect.logInfo(
              "Outer keeps the sandbox bridges a place of this computer ran through a Gateway restart, so the work it keeps there keeps its network.",
              {
                instanceId: instance.instanceId,
                bridges: bridges.map((row) => row.processRef),
              },
            )
          }
          if (open.length > 0)
            yield* Effect.logInfo(
              "Outer keeps the commands a place of this computer ran through a Gateway restart and reads their output from where the last Gateway left it.",
              {
                instanceId: instance.instanceId,
                commands: open.map((row) => row.processRef),
              },
            )
          if (jobs.length > 0)
            yield* Effect.logInfo(
              "Outer keeps the background jobs that commands of open Tasks left running in a place of this computer through a Gateway restart, until their Tasks end.",
              {
                instanceId: instance.instanceId,
                jobs: jobs.map((row) => row.processRef),
              },
            )
          return open.length
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "Outer could not take over the work of a place that came back.",
              { instanceId: instance.instanceId, cause: Cause.pretty(cause) },
            ).pipe(Effect.as(0)),
          ),
        ),
      ),
    reconnected: (instance: LocalPlaceInstance) =>
      heldPlaceProcesses(database, instance.instanceId).pipe(
        Effect.flatMap((rows) => endEndedTasksWork(instance, rows)),
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Outer could not check the work of a place that came back.",
            { instanceId: instance.instanceId, cause: Cause.pretty(cause) },
          ),
        ),
      ),
  }
}
