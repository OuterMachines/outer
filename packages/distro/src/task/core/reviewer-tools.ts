import { watchTableWrites } from "#outer/database/table-writes"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  publishedToolInputJsonSchema,
  ReviewerToolInputSchemas,
  ReviewerToolNames,
  reviewerToolAddress,
  type ReviewerToolName,
} from "@outer/gate/contracts/task-tools"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  PlaceError,
  placeError,
  type PlaceProcessOutput,
  type PlaceReadOnlyProcess,
  type PlaceReadOnlyProcessStart,
  type PlaceResource,
} from "@outer/services/place"
import {
  decodePublishedCallable,
  type PublishedCallable,
} from "@outer/services/tool"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
} from "effect"
import { reviewerOf } from "#outer/task/core/request-review"
import {
  approximateTokens,
  truncateForReview,
} from "#outer/task/core/review-transcript"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import * as Base64 from "effect/encoding/Base64"

const ReviewerToolsProviderId = "request-review"

const DEFAULT_OUTPUT_TOKENS = 10_000
const MAX_SESSIONS_PER_REVIEW = 16
const MAX_IMAGE_BYTES = 10 * 1_048_576
const EXEC_YIELD = { fallback: 10_000, minimum: 250, maximum: 30_000 }
const WRITE_YIELD = { fallback: 250, minimum: 250, maximum: 30_000 }
const POLL_YIELD = { fallback: 5_000, minimum: 5_000, maximum: 300_000 }
const DEFAULT_PATH =
  "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

const UnifiedExecOutputSchema = {
  type: "object",
  properties: {
    wall_time_seconds: {
      type: "number",
      description: "Elapsed wall time spent waiting for output in seconds.",
    },
    exit_code: {
      type: "number",
      description:
        "Process exit code when the command finished during this call.",
    },
    session_id: {
      type: "number",
      description:
        "Session identifier to pass to write_stdin when the process is still running.",
    },
    original_token_count: {
      type: "number",
      description: "Approximate token count before output truncation.",
    },
    output: {
      type: "string",
      description: "Command output text, possibly truncated.",
    },
  },
  required: ["wall_time_seconds", "output"],
  additionalProperties: false,
}

const WHERE =
  "It runs in the environment of the Task whose request you are reviewing (its sandbox, its VM or this computer), in the folder where that Task's commands run, with that Task's own read access made read-only and that Task's own network; it can write nothing and never asks anyone."

const descriptions = {
  exec_command: `Runs a command, returning output or a session ID for ongoing interaction. ${WHERE}`,
  write_stdin: `Writes characters to a running exec_command session and returns recent output. ${WHERE}`,
  view_image: `Shows you an image file from the environment of the Task whose request you are reviewing, read with that Task's own read access.`,
} satisfies Record<ReviewerToolName, string>

const outputSchemas = {
  exec_command: UnifiedExecOutputSchema,
  write_stdin: UnifiedExecOutputSchema,
  view_image: {
    type: "object",
    properties: { content: { type: "array" } },
    required: ["content"],
    additionalProperties: false,
  },
} satisfies Record<ReviewerToolName, Schema.Json>

const reviewerCallable = (name: ReviewerToolName) =>
  decodePublishedCallable({
    schemaVersion: 1,
    kind: "published_callable",
    protocol: { id: "outer.tool", version: "1.0.0" },
    address: reviewerToolAddress(name),
    name,
    description: descriptions[name],
    effects: "read_only",
    consequence: "inconsequential",
    inputSchema: publishedToolInputJsonSchema(ReviewerToolInputSchemas[name]),
    outputSchema: outputSchemas[name],
    authority: { kind: "preflight" },
    provenance: {
      publisher: {
        kind: "dynamic_source",
        sourceKind: "runtime_provider",
        sourceId: ReviewerToolsProviderId,
        providerId: ReviewerToolsProviderId,
        sourceAddress: `outer://system/task/dynamic-sources/runtime-provider/${ReviewerToolsProviderId}`,
      },
    },
    visibility: "system",
  })

const ReviewerCallables = Object.values(ReviewerToolNames).map(reviewerCallable)

export function reviewerToolPublishedCallables(): ReadonlyArray<PublishedCallable> {
  return ReviewerCallables
}

export function isReviewerToolCallable(callable: PublishedCallable) {
  return ReviewerCallables.some(
    (known) =>
      known.address === callable.address &&
      canonicalJson(known) === canonicalJson(callable),
  )
}

type ReviewerCommandSession = {
  readonly physical: Pick<
    PlaceResource,
    "startReadOnlyProcess" | "workspacePathBindings"
  >
  readonly folder: string
  readonly environment: Readonly<Record<string, string>>
}

type Session = {
  readonly scope: Scope.Closeable
  readonly changed: Queue.Queue<void>
  readonly process: PlaceReadOnlyProcess
  pending: Array<Uint8Array>
  pendingBytes: number
  exitCode: number | null | undefined
}

type Review = {
  readonly sessions: Map<number, Session>
  reserved: number
  next: number
  ended: boolean
}

type ReviewedTurn = {
  readonly askingTaskId: string
  readonly askingAttemptId: string | null
  readonly endsWithTurn: boolean
}

type ReviewEnd = "review" | "asking"

const ASKING_TURN_ENDED =
  "The turn that asked for this review ended before the review did."

type UnifiedExecOutput = {
  wall_time_seconds: number
  output: string
  original_token_count?: number
  session_id?: number
  exit_code?: number
}

type Collected = {
  readonly output: Uint8Array
  readonly exitCode: number | null | undefined
}

export class ReviewerSessions extends Context.Service<
  ReviewerSessions,
  {
    readonly start: (input: {
      readonly reviewTaskId: string
      readonly process: Effect.Effect<
        PlaceReadOnlyProcess,
        PlaceError,
        Scope.Scope
      >
    }) => Effect.Effect<number, PlaceError | Error>
    readonly collect: (input: {
      readonly reviewTaskId: string
      readonly sessionId: number
      readonly input: Uint8Array
      readonly yieldMs: number
    }) => Effect.Effect<Collected, PlaceError | Error>
    readonly stopSession: (input: {
      readonly reviewTaskId: string
      readonly sessionId: number
    }) => Effect.Effect<void>
    readonly watch: (input: {
      readonly reviewTaskId: string
      readonly ended: Effect.Effect<ReviewEnd | null>
    }) => Effect.Effect<void>
    readonly scoring: (input: {
      readonly reviewTaskId: string
      readonly reviewed: ReviewedTurn
    }) => Effect.Effect<void>
    readonly scored: (
      reviewTaskId: string,
    ) => Effect.Effect<Option.Option<ReviewedTurn>>
    readonly close: (input: {
      readonly reviewTaskId: string
      readonly reason: string
    }) => Effect.Effect<void>
    readonly closedReason: (
      reviewTaskId: string,
    ) => Effect.Effect<Option.Option<string>>
    readonly nextClosed: Effect.Effect<string>
  }
>()("@outer/distro/ReviewerSessions") {}

function joined(chunks: ReadonlyArray<Uint8Array>) {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const whole = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    whole.set(chunk, offset)
    offset += chunk.byteLength
  }
  return whole
}

const REVIEW_END_RECHECK_MILLIS = 30_000
const TASK_STATE_TABLES = ["outer_tasks", "outer_execution_attempts"]

export const reviewerSessionsLayer = Layer.effect(
  ReviewerSessions,
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const database = yield* SqliteGatewayDatabase
    const MAX_TRACKED_REVIEW_HISTORY = 2048
    const reviews = new Map<string, Review>()
    const watched = new Set<string>()
    const finished = new Set<string>()
    const scores = new Map<string, ReviewedTurn>()
    const closedReasons = new Map<string, string>()
    const closed = yield* Queue.unbounded<string>()
    const rememberFinished = (reviewTaskId: string) => {
      finished.delete(reviewTaskId)
      finished.add(reviewTaskId)
      while (finished.size > MAX_TRACKED_REVIEW_HISTORY) {
        const oldest = finished.values().next().value
        if (oldest === undefined) break
        finished.delete(oldest)
      }
    }
    const rememberClosedReason = (reviewTaskId: string, reason: string) => {
      closedReasons.delete(reviewTaskId)
      closedReasons.set(reviewTaskId, reason)
      while (closedReasons.size > MAX_TRACKED_REVIEW_HISTORY) {
        const oldest = closedReasons.keys().next().value
        if (oldest === undefined) break
        closedReasons.delete(oldest)
      }
    }
    const endReview = (reviewTaskId: string) =>
      Effect.suspend(() => {
        rememberFinished(reviewTaskId)
        const review = reviews.get(reviewTaskId)
        if (review === undefined) return Effect.void
        review.ended = true
        reviews.delete(reviewTaskId)
        return Effect.forEach(
          [...review.sessions.values()],
          (session) => Scope.close(session.scope, Exit.void),
          { discard: true },
        )
      })
    const close: ReviewerSessions["Service"]["close"] = (input) =>
      Effect.gen(function* () {
        if (closedReasons.has(input.reviewTaskId)) return
        rememberClosedReason(input.reviewTaskId, input.reason)
        yield* endReview(input.reviewTaskId)
        yield* Queue.offer(closed, input.reviewTaskId)
      })
    const watch: ReviewerSessions["Service"]["watch"] = (input) =>
      Effect.suspend(() => {
        if (watched.has(input.reviewTaskId) || finished.has(input.reviewTaskId))
          return Effect.void
        watched.add(input.reviewTaskId)
        return Effect.scoped(
          Effect.gen(function* () {
            const writes = yield* watchTableWrites(database, TASK_STATE_TABLES)
            for (;;) {
              const end = yield* input.ended
              if (end !== null) return end
              yield* writes.wait(REVIEW_END_RECHECK_MILLIS)
            }
          }),
        ).pipe(
          Effect.flatMap((end) =>
            end === "asking"
              ? close({
                  reviewTaskId: input.reviewTaskId,
                  reason: ASKING_TURN_ENDED,
                })
              : endReview(input.reviewTaskId),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              watched.delete(input.reviewTaskId)
              scores.delete(input.reviewTaskId)
            }),
          ),
          Effect.forkIn(scope),
          Effect.asVoid,
        )
      })
    const reviewOf = (reviewTaskId: string) => {
      const known = reviews.get(reviewTaskId)
      if (known !== undefined) return known
      const review: Review = {
        sessions: new Map(),
        reserved: 0,
        next: 1,
        ended: false,
      }
      reviews.set(reviewTaskId, review)
      return review
    }
    const MAX_PENDING_BYTES_PER_SESSION = 16 * 1024 * 1024
    const start: ReviewerSessions["Service"]["start"] = (input) =>
      Effect.gen(function* () {
        if (finished.has(input.reviewTaskId))
          return yield* Effect.fail(new Error("This review has ended."))
        const review = reviewOf(input.reviewTaskId)
        if (review.ended)
          return yield* Effect.fail(new Error("This review has ended."))
        if (review.sessions.size + review.reserved >= MAX_SESSIONS_PER_REVIEW)
          return yield* Effect.fail(
            new Error(
              `This review already has ${MAX_SESSIONS_PER_REVIEW} running sessions; finish one with write_stdin first.`,
            ),
          )
        review.reserved += 1
        const sessionScope = yield* Scope.fork(scope)
        const process = yield* input.process.pipe(
          Scope.provide(sessionScope),
          Effect.onError(() => Scope.close(sessionScope, Exit.void)),
          Effect.ensuring(
            Effect.sync(() => {
              review.reserved -= 1
            }),
          ),
        )
        const session: Session = {
          scope: sessionScope,
          changed: yield* Queue.sliding<void>(1),
          process,
          pending: [],
          pendingBytes: 0,
          exitCode: undefined,
        }
        const sessionId = review.next++
        review.sessions.set(sessionId, session)
        yield* Effect.gen(function* () {
          while (true) {
            const next = yield* process.output
            if (next.kind === "exit") {
              session.exitCode = next.exitCode
              yield* Queue.offer(session.changed, undefined)
              return
            }
            if (session.pendingBytes < MAX_PENDING_BYTES_PER_SESSION) {
              const room = MAX_PENDING_BYTES_PER_SESSION - session.pendingBytes
              const slice =
                next.payload.byteLength <= room
                  ? next.payload
                  : next.payload.subarray(0, room)
              session.pending.push(slice)
              session.pendingBytes += slice.byteLength
            }
            yield* Queue.offer(session.changed, undefined)
          }
        }).pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              session.exitCode = null
              yield* Queue.offer(session.changed, undefined)
            }),
          ),
          Effect.forkIn(sessionScope),
        )
        if (review.ended) {
          review.sessions.delete(sessionId)
          yield* Scope.close(sessionScope, Exit.void)
          return yield* Effect.fail(new Error("This review has ended."))
        }
        return sessionId
      })
    const collect: ReviewerSessions["Service"]["collect"] = (input) =>
      Effect.gen(function* () {
        const review = reviews.get(input.reviewTaskId)
        const session = review?.sessions.get(input.sessionId)
        if (review === undefined || session === undefined)
          return yield* Effect.fail(
            new Error(
              `Session ${input.sessionId} is not running in this review.`,
            ),
          )
        if (input.input.byteLength > 0 && session.exitCode === undefined)
          yield* session.process.write(input.input)
        yield* Effect.gen(function* () {
          while (session.exitCode === undefined)
            yield* Queue.take(session.changed)
        }).pipe(Effect.timeoutOption(input.yieldMs))
        const output = joined(session.pending)
        session.pending = []
        session.pendingBytes = 0
        if (session.exitCode !== undefined) {
          review.sessions.delete(input.sessionId)
          yield* Scope.close(session.scope, Exit.void)
        }
        return { output, exitCode: session.exitCode }
      })
    const stopSession: ReviewerSessions["Service"]["stopSession"] = (input) =>
      Effect.suspend(() => {
        const review = reviews.get(input.reviewTaskId)
        const session = review?.sessions.get(input.sessionId)
        if (review === undefined || session === undefined) return Effect.void
        review.sessions.delete(input.sessionId)
        return Scope.close(session.scope, Exit.void)
      })
    return ReviewerSessions.of({
      start,
      collect,
      stopSession,
      watch,
      scoring: (input) =>
        Effect.sync(() => {
          scores.set(input.reviewTaskId, input.reviewed)
        }),
      scored: (reviewTaskId) =>
        Effect.sync(() => Option.fromNullishOr(scores.get(reviewTaskId))),
      close,
      closedReason: (reviewTaskId) =>
        Effect.sync(() =>
          Option.fromNullishOr(closedReasons.get(reviewTaskId)),
        ),
      nextClosed: Queue.take(closed),
    })
  }),
)

type RunnerReadOnlyCommand = (input: {
  readonly command: string
  readonly cwd: string
}) => Effect.Effect<
  {
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
  },
  Error
>

type ReviewerToolDependencies = {
  readonly sessions: ReviewerSessions["Service"]
  readonly task: (
    taskId: string,
  ) => Effect.Effect<Option.Option<TaskView>, Error>
  readonly dependents: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<TaskView>, Error>
  readonly sessionOf: (
    taskId: string,
  ) => Effect.Effect<ReviewerCommandSession | null>
  readonly runnerCommand: (
    attemptId: string,
  ) => Effect.Effect<Option.Option<RunnerReadOnlyCommand>>
}

function runnerProcess(run: RunnerReadOnlyCommand) {
  return (start: PlaceReadOnlyProcessStart) =>
    Effect.gen(function* () {
      const ran = yield* run({ command: start.command, cwd: start.cwd }).pipe(
        Effect.mapError((cause) =>
          placeError({
            code: "launch_failed",
            message: cause.message,
            cause,
          }),
        ),
      )
      const encoder = new TextEncoder()
      const outputs: Array<PlaceProcessOutput> = [
        { kind: "stdout", payload: encoder.encode(ran.stdout) },
        { kind: "stderr", payload: encoder.encode(ran.stderr) },
      ]
      const exit: PlaceProcessOutput = {
        kind: "exit",
        exitCode: ran.exitCode,
      }
      return {
        output: Effect.sync(() => outputs.shift() ?? exit),
        write: () =>
          Effect.fail(
            placeError({
              code: "validation_failed",
              message: "The virtual sandbox keeps no running command.",
            }),
          ),
      } satisfies PlaceReadOnlyProcess
    })
}

const ENDED_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "canceled",
])

function attemptLive(task: TaskView | undefined, attemptId: string | null) {
  if (task === undefined || task.settlement !== null) return false
  if (attemptId === null) return true
  const attempt = task.attempts.find(
    (candidate) => candidate.attemptId === attemptId,
  )
  return attempt !== undefined && !ENDED_STATUSES.has(attempt.status)
}

export const reviewEnded = <E>(
  task: (taskId: string) => Effect.Effect<Option.Option<TaskView>, E>,
  reviewTaskId: string,
  reviewed: ReviewedTurn,
): Effect.Effect<ReviewEnd | null> =>
  Effect.gen(function* () {
    const review = Option.getOrUndefined(yield* task(reviewTaskId))
    if (review === undefined || review.settlement !== null) return "review"
    if (!reviewed.endsWithTurn) return null
    return attemptLive(
      Option.getOrUndefined(yield* task(reviewed.askingTaskId)),
      reviewed.askingAttemptId,
    )
      ? null
      : "asking"
  }).pipe(Effect.orElseSucceed((): ReviewEnd => "review"))

function folderThere(
  folder: string,
  bindings: PlaceResource["workspacePathBindings"],
) {
  if (bindings === undefined || bindings.length === 0) return folder
  const binding = bindings
    .filter(
      (candidate) =>
        folder === candidate.from || folder.startsWith(`${candidate.from}/`),
    )
    .sort((left, right) => right.from.length - left.from.length)[0]
  return binding === undefined
    ? null
    : `${binding.to}${folder.slice(binding.from.length)}`
}

function within(folder: string, path: string) {
  if (path.startsWith("/")) return path
  return `${folder.replace(/\/+$/u, "")}/${path}`
}

function shellQuoted(text: string) {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

function yieldOf(
  requested: number | undefined,
  bounds: {
    readonly fallback: number
    readonly minimum: number
    readonly maximum: number
  },
) {
  return Math.min(
    bounds.maximum,
    Math.max(bounds.minimum, Math.round(requested ?? bounds.fallback)),
  )
}

export function imageMimeType(bytes: Uint8Array) {
  const starts = (...prefix: ReadonlyArray<number>) =>
    prefix.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png"
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg"
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif"
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp"
  return undefined
}

class ReviewerUnreachable extends Error {}

type ReviewerToolInvoke = (
  invocation: TaskPublishedToolInvocationInput,
) => Effect.Effect<
  { readonly summary: string; readonly output: Schema.Json },
  Error
>

export function reviewerToolHandler(dependencies: ReviewerToolDependencies) {
  const { sessions } = dependencies
  const reviewedOf = (reviewTaskId: string) =>
    Effect.gen(function* () {
      const request = (yield* dependencies.dependents(reviewTaskId)).find(
        (dependent) => Option.isSome(reviewerOf(dependent)),
      )?.external
      if (request?.kind === "request")
        return {
          askingTaskId: request.askingTaskId,
          askingAttemptId: request.askingAttemptId,
          endsWithTurn: false,
        } satisfies ReviewedTurn
      const scored = yield* sessions.scored(reviewTaskId)
      if (Option.isSome(scored)) return scored.value
      return yield* Effect.fail(
        new ReviewerUnreachable(
          "this review names no Task under review on this computer",
        ),
      )
    })
  const placeOf = (reviewed: ReviewedTurn) =>
    Effect.gen(function* () {
      const session = yield* dependencies.sessionOf(reviewed.askingTaskId)
      const start = session?.physical.startReadOnlyProcess
      if (session === null || start === undefined) {
        const runner =
          reviewed.askingAttemptId === null
            ? Option.none<RunnerReadOnlyCommand>()
            : yield* dependencies.runnerCommand(reviewed.askingAttemptId)
        if (Option.isSome(runner))
          return {
            cwd: "/",
            start: runnerProcess(runner.value),
            environment: {},
          }
        return yield* Effect.fail(
          new ReviewerUnreachable(
            session === null
              ? "the Task under review has no live environment on this computer"
              : "the environment of the Task under review cannot run a read-only command",
          ),
        )
      }
      const cwd = folderThere(
        session.folder,
        session.physical.workspacePathBindings,
      )
      if (cwd === null)
        return yield* Effect.fail(
          new ReviewerUnreachable(
            "the folder of the Task under review has no place in its environment",
          ),
        )
      return {
        cwd,
        start,
        environment: {
          PATH: DEFAULT_PATH,
          LANG: "en_US.UTF-8",
          ...session.environment,
        },
      }
    })
  const failClosed = (reviewTaskId: string) => (cause: Error) =>
    Effect.gen(function* () {
      if (!(cause instanceof ReviewerUnreachable))
        return yield* Effect.fail(cause)
      const reason = `The review could not run in the environment of the Task under review: ${cause.message}.`
      yield* sessions.close({ reviewTaskId, reason })
      return yield* Effect.fail(
        new Error(`${reason} The review ends denied; do not judge without it.`),
      )
    })
  const unifiedOutput = (input: {
    readonly collected: Collected
    readonly sessionId: number
    readonly startedAt: number
    readonly maxOutputTokens: number | undefined
  }) =>
    Effect.gen(function* () {
      const text = new TextDecoder().decode(input.collected.output)
      const tokens = input.maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS
      const original = approximateTokens(text)
      const now = yield* Clock.currentTimeMillis
      const output: UnifiedExecOutput = {
        wall_time_seconds: (now - input.startedAt) / 1_000,
        output: truncateForReview(text, tokens),
      }
      if (original > tokens) output.original_token_count = original
      if (input.collected.exitCode === undefined)
        output.session_id = input.sessionId
      else if (input.collected.exitCode !== null)
        output.exit_code = input.collected.exitCode
      return output
    })
  const decode = <S extends Schema.Top>(
    schema: S,
    value: unknown,
    name: string,
  ) =>
    Schema.decodeUnknownEffect(schema)(value, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError(
        (cause) => new Error(`${name}'s input is invalid.`, { cause }),
      ),
    )
  const startIn = (input: {
    readonly invocation: TaskPublishedToolInvocationInput
    readonly command: (cwd: string) => string
    readonly workdir: string | undefined
  }) =>
    Effect.gen(function* () {
      const reviewTaskId = input.invocation.task.taskId
      const reviewed = yield* reviewedOf(reviewTaskId)
      const place = yield* placeOf(reviewed)
      const ended = reviewEnded(dependencies.task, reviewTaskId, reviewed)
      const end = yield* ended
      if (end === "asking")
        yield* sessions.close({ reviewTaskId, reason: ASKING_TURN_ENDED })
      if (end !== null)
        return yield* Effect.fail(new Error("This review has ended."))
      yield* sessions.watch({ reviewTaskId, ended })
      const cwd =
        input.workdir === undefined
          ? place.cwd
          : within(place.cwd, input.workdir)
      const sessionId = yield* sessions
        .start({
          reviewTaskId,
          process: place.start({
            command: input.command(cwd),
            cwd,
            environment: place.environment,
          }),
        })
        .pipe(
          Effect.mapError((cause) =>
            !(cause instanceof PlaceError)
              ? cause
              : input.workdir === undefined
                ? new ReviewerUnreachable(
                    `the command could not start there (${cause.message})`,
                  )
                : new Error(
                    `The command could not start in ${cwd} (${cause.message}). Check that the folder exists; the folder of the Task under review is ${place.cwd}.`,
                  ),
          ),
        )
      return { reviewTaskId, sessionId }
    }).pipe(Effect.catch(failClosed(input.invocation.task.taskId)))
  const collectIn = (input: {
    readonly reviewTaskId: string
    readonly sessionId: number
    readonly input: Uint8Array
    readonly yieldMs: number
  }) =>
    sessions.collect(input).pipe(
      Effect.mapError((cause) =>
        cause instanceof PlaceError
          ? new ReviewerUnreachable(
              `the running command could not be reached (${cause.message})`,
            )
          : cause,
      ),
      Effect.catch(failClosed(input.reviewTaskId)),
    )
  const handlers = {
    exec_command: (invocation) =>
      Effect.gen(function* () {
        const request = yield* decode(
          ReviewerToolInputSchemas.exec_command,
          invocation.arguments,
          "exec_command",
        )
        const startedAt = yield* Clock.currentTimeMillis
        const started = yield* startIn({
          invocation,
          command: () => request.cmd,
          workdir: request.workdir,
        })
        const collected = yield* collectIn({
          ...started,
          input: new Uint8Array(),
          yieldMs: yieldOf(request.yield_time_ms, EXEC_YIELD),
        })
        return {
          summary:
            collected.exitCode === undefined
              ? "Started a read-only command that is still running."
              : collected.exitCode === 0
                ? "Ran a read-only command."
                : "Ran a read-only command that did not succeed.",
          output: yield* unifiedOutput({
            collected,
            sessionId: started.sessionId,
            startedAt,
            maxOutputTokens: request.max_output_tokens,
          }),
        }
      }),
    write_stdin: (invocation) =>
      Effect.gen(function* () {
        const request = yield* decode(
          ReviewerToolInputSchemas.write_stdin,
          invocation.arguments,
          "write_stdin",
        )
        const chars = request.chars ?? ""
        const startedAt = yield* Clock.currentTimeMillis
        const collected = yield* collectIn({
          reviewTaskId: invocation.task.taskId,
          sessionId: request.session_id,
          input: new TextEncoder().encode(chars),
          yieldMs: yieldOf(
            request.yield_time_ms,
            chars.length > 0 ? WRITE_YIELD : POLL_YIELD,
          ),
        })
        return {
          summary:
            collected.exitCode === undefined
              ? "Read more of a running read-only command."
              : "Read the end of a read-only command.",
          output: yield* unifiedOutput({
            collected,
            sessionId: request.session_id,
            startedAt,
            maxOutputTokens: request.max_output_tokens,
          }),
        }
      }),
    view_image: (invocation) =>
      Effect.gen(function* () {
        const request = yield* decode(
          ReviewerToolInputSchemas.view_image,
          invocation.arguments,
          "view_image",
        )
        const started = yield* startIn({
          invocation,
          command: (cwd) =>
            `head -c ${MAX_IMAGE_BYTES + 1} -- ${shellQuoted(within(cwd, request.path))}`,
          workdir: undefined,
        })
        const bytes = yield* Effect.gen(function* () {
          let collected = yield* collectIn({
            ...started,
            input: new Uint8Array(),
            yieldMs: EXEC_YIELD.maximum,
          })
          const chunks = [collected.output]
          let totalBytes = collected.output.byteLength
          const maxImageReadPolls = 12
          let polls = 0
          while (collected.exitCode === undefined) {
            polls += 1
            if (polls > maxImageReadPolls || totalBytes > MAX_IMAGE_BYTES + 1)
              return yield* Effect.fail(
                new Error(`${request.path} took too long to read.`),
              )
            collected = yield* collectIn({
              ...started,
              input: new Uint8Array(),
              yieldMs: EXEC_YIELD.maximum,
            })
            totalBytes += collected.output.byteLength
            chunks.push(collected.output)
          }
          if (collected.exitCode !== 0)
            return yield* Effect.fail(
              new Error(`${request.path} could not be read.`),
            )
          return joined(chunks)
        }).pipe(
          Effect.ensuring(
            sessions.stopSession({
              reviewTaskId: invocation.task.taskId,
              sessionId: started.sessionId,
            }),
          ),
        )
        if (bytes.byteLength > MAX_IMAGE_BYTES)
          return yield* Effect.fail(
            new Error(`${request.path} is larger than 10 MiB.`),
          )
        const mimeType = imageMimeType(bytes)
        if (mimeType === undefined)
          return yield* Effect.fail(
            new Error(`${request.path} is not a PNG, JPEG, GIF or WebP image.`),
          )
        return {
          summary: `Viewed ${request.path}.`,
          output: {
            content: [{ type: "image", data: Base64.encode(bytes), mimeType }],
          },
        }
      }),
  } satisfies Record<ReviewerToolName, ReviewerToolInvoke>
  return (invocation: TaskPublishedToolInvocationInput) =>
    Effect.gen(function* () {
      const name = Object.values(ReviewerToolNames).find(
        (known) => known === invocation.callable.name,
      )
      if (name === undefined)
        return yield* Effect.fail(
          new Error(`${invocation.callable.name} is not a Reviewer tool.`),
        )
      const handled = yield* handlers[name](invocation)
      return { ...handled, evidenceRefs: [] }
    })
}
