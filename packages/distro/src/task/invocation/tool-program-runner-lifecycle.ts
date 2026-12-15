import type { RunnerToolProgramLifecycleFrame } from "@outer/invocation-runtime-protocol"
import { Clock, Data, Effect, Context as EffectContext, Layer } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ExecutionCoreCommit } from "#outer/execution-core/ports"
import { record } from "#outer/execution-core/record"
import {
  ToolProgramLifecycleRepository,
  type ToolProgramLifecycleRepositoryApi,
} from "#outer/task/invocation/tool-program-lifecycle-repository"
import * as Crypto from "@outer/utils/crypto"

export class ToolProgramRunnerLifecycleError extends Data.TaggedError(
  "ToolProgramRunnerLifecycleError",
)<{
  readonly code: "address_mismatch" | "transition_refused"
  readonly message: string
}> {}

export type ToolProgramRunnerLifecycleServiceApi = {
  readonly apply: (
    frame: RunnerToolProgramLifecycleFrame,
  ) => Effect.Effect<void, ToolProgramRunnerLifecycleError, Crypto.Crypto>
}

export class ToolProgramRunnerLifecycleService extends EffectContext.Service<
  ToolProgramRunnerLifecycleService,
  ToolProgramRunnerLifecycleServiceApi
>()("@outer/distro/ToolProgramRunnerLifecycleService") {}

function onGatewayClock(occurredAt: string, deadline: string) {
  const length = Date.parse(deadline) - Date.parse(occurredAt)
  return Number.isFinite(length)
    ? Clock.currentTimeMillis.pipe(
        Effect.map((now) => new Date(now + Math.max(0, length)).toISOString()),
      )
    : Effect.succeed(deadline)
}

function transitionError(message: string) {
  return new ToolProgramRunnerLifecycleError({
    code: "transition_refused",
    message,
  })
}

function assertCurrentFrame(input: {
  readonly frame: RunnerToolProgramLifecycleFrame
  readonly lifecycle: ToolProgramLifecycleRepositoryApi
}) {
  return Effect.gen(function* () {
    const record = yield* input.lifecycle.get(input.frame.executionId)
    if (
      !record ||
      record.owner.taskId !== input.frame.owner.taskId ||
      record.owner.attemptId !== input.frame.owner.attemptId ||
      record.owner.controllerToolCallId !==
        input.frame.owner.controllerToolCallId ||
      record.owner.surfaceId !== input.frame.owner.surfaceId ||
      record.manifestFingerprint !== input.frame.manifestFingerprint ||
      record.runtimeLease?.leaseId !== input.frame.runtimeLease.leaseId ||
      record.runtimeLease.epoch !== input.frame.runtimeLease.epoch ||
      record.runtimeLease.ownerAddress !== input.frame.runtimeLease.ownerAddress
    ) {
      return yield* Effect.fail(
        transitionError(
          `Tool Program lifecycle frame ${input.frame.eventId} does not match its durable execution.`,
        ),
      )
    }
    return record
  })
}

function makeToolProgramRunnerLifecycleService(input: {
  readonly lifecycle: ToolProgramLifecycleRepositoryApi
  readonly whileLive: <E extends { readonly message: string }>(
    frame: RunnerToolProgramLifecycleFrame,
    write: Effect.Effect<void, E>,
  ) => Effect.Effect<void, E | { readonly message: string }>
}): ToolProgramRunnerLifecycleServiceApi {
  const leaseInput = (frame: RunnerToolProgramLifecycleFrame) => ({
    executionId: frame.executionId,
    ownerAddress: frame.runtimeLease.ownerAddress,
    leaseId: frame.runtimeLease.leaseId,
    leaseEpoch: frame.runtimeLease.epoch,
  })

  return ToolProgramRunnerLifecycleService.of({
    apply: (frame) =>
      Effect.gen(function* () {
        const existing = yield* input.lifecycle.get(frame.executionId)
        if (frame.kind === "opened") {
          if (existing) {
            yield* assertCurrentFrame({ frame, ...input })
          }
        } else {
          const current = yield* assertCurrentFrame({ frame, ...input })
          if (
            frame.kind === "heartbeat" &&
            ["completed", "failed", "terminated", "lost", "expired"].includes(
              current.status,
            )
          ) {
            return
          }
          if (
            frame.kind === "host_resolution_requested" &&
            (current.status !== "paused" || current.pauseId !== frame.pauseId)
          ) {
            yield* Effect.fail(
              transitionError(
                `Host resolution request ${frame.eventId} does not match the durable pause.`,
              ),
            )
          }
        }
        const write = Effect.gen(function* () {
          switch (frame.kind) {
            case "opened":
              yield* input.lifecycle.start({
                record: {
                  executionId: frame.executionId,
                  owner: {
                    taskId: frame.owner.taskId,
                    attemptId: frame.owner.attemptId,
                    controllerToolCallId: frame.owner.controllerToolCallId,
                    surfaceId: frame.owner.surfaceId,
                    runtimeManifestFingerprint:
                      frame.owner.runtimeManifestFingerprint,
                  },
                  status: "running",
                  activeTimeMs: 0,
                  activeStartedAt: frame.occurredAt,
                  runtimeAbi: frame.runtimeAbi,
                  manifestFingerprint: frame.manifestFingerprint,
                  runtimeLease: {
                    ...frame.runtimeLease,
                    expiresAt: yield* onGatewayClock(
                      frame.runtimeLease.renewedAt,
                      frame.runtimeLease.expiresAt,
                    ),
                  },
                  startedAt: frame.occurredAt,
                  updatedAt: frame.occurredAt,
                },
                limits: frame.limits,
              })
              return
            case "heartbeat":
              yield* input.lifecycle.heartbeat({
                ...leaseInput(frame),
                activeTimeMs: frame.activeTimeMs,
                renewedAt: frame.runtimeLease.renewedAt,
                expiresAt: yield* onGatewayClock(
                  frame.runtimeLease.renewedAt,
                  frame.runtimeLease.expiresAt,
                ),
              })
              return
            case "paused":
              yield* input.lifecycle.pause({
                ...leaseInput(frame),
                pauseId: frame.pauseId,
                pauseLeaseExpiresAt: yield* onGatewayClock(
                  frame.occurredAt,
                  frame.pauseLeaseExpiresAt,
                ),
                childToolCallId:
                  frame.childToolCallId ?? frame.owner.controllerToolCallId,
                toolPath: frame.toolPath ?? "tool_program.model_pause",
                requestedActionDigest: frame.requestedActionDigest,
                ...(frame.publicTraceRef
                  ? { publicTraceRef: frame.publicTraceRef }
                  : {}),
                now: frame.occurredAt,
              })
              return
            case "host_resolution_requested": {
              return
            }
            case "resumed":
              yield* input.lifecycle.resume({
                ...leaseInput(frame),
                pauseId: frame.pauseId,
                now: frame.occurredAt,
              })
              return
            case "terminal":
              yield* input.lifecycle.terminalize({
                ...leaseInput(frame),
                status: frame.status,
                ...(frame.publicTraceRef
                  ? { publicTraceRef: frame.publicTraceRef }
                  : {}),
                retentionExpiresAt: yield* onGatewayClock(
                  frame.occurredAt,
                  frame.retentionExpiresAt,
                ),
                now: frame.occurredAt,
              })
              return
            case "lease_released": {
              const released = yield* input.lifecycle.get(frame.executionId)
              if (
                frame.reason !== "runner_closing" &&
                released?.status !== frame.reason
              )
                yield* Effect.fail(
                  transitionError(
                    `Lease release ${frame.eventId} does not match the terminal lifecycle.`,
                  ),
                )
              return
            }
          }
        })
        yield* input.whileLive(frame, write)
      }).pipe(
        Effect.mapError((error) =>
          error instanceof ToolProgramRunnerLifecycleError
            ? error
            : transitionError(error.message),
        ),
      ),
  })
}

export const toolProgramRunnerLifecycleServiceLayer = Layer.effect(
  ToolProgramRunnerLifecycleService,
  Effect.gen(function* () {
    const lifecycle = yield* ToolProgramLifecycleRepository
    const commit = yield* ExecutionCoreCommit
    const database = yield* SqliteGatewayDatabase
    return makeToolProgramRunnerLifecycleService({
      lifecycle,
      whileLive: (frame, write) =>
        record({
          taskId: frame.owner.taskId,
          attemptId: frame.owner.attemptId,
          append: write,
        }).pipe(
          Effect.asVoid,
          Effect.provideService(ExecutionCoreCommit, commit),
          Effect.provideService(SqliteGatewayDatabase, database),
        ),
    })
  }),
)
