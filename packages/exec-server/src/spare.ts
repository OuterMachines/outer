import { placeError, type PlaceError } from "@outer/services/place"
import type { RuntimeExecutableAdmissionEnvelope } from "@outer/services/runtime-executable/types"
import { Effect, Schema } from "effect"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outer/place-kernel/exec-server-host-protocol"
import {
  EXEC_RUNTIME_GUEST_LAUNCH,
  execRuntimeSpawnAdmission,
  requireExecProcessResponse,
  type ExecProcessRequest,
  type ExecProcessResponse,
} from "#exec-server/process"
import type { ExecFenceMetadata } from "#exec-server/protocol"

export type ExecHandedOverRuntime = {
  readonly processId: string
  readonly artifactDigest: string
}

export type ExecSpareHandOff = {
  readonly runtime: ExecHandedOverRuntime | undefined
}

type FenceIdentity = Pick<ExecFenceMetadata, "leaseId" | "epoch">

type ProcessExchange<E> = (
  request: ExecProcessRequest,
) => Effect.Effect<ExecProcessResponse, E>

export const handOverExecRuntime = <E>(input: {
  readonly fence: FenceIdentity
  readonly runtime: ExecHandedOverRuntime
  readonly exchange: ProcessExchange<E>
}) =>
  input
    .exchange({
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `hand-over:${input.runtime.processId}:${String(input.fence.epoch)}`,
      leaseId: input.fence.leaseId,
      epoch: input.fence.epoch,
      processId: input.runtime.processId,
      action: "hand_over",
    })
    .pipe(
      Effect.map(
        (response) =>
          response.state === "running" &&
          response.artifactDigest === input.runtime.artifactDigest,
      ),
    )

export const adoptExecRuntime = <E>(input: {
  readonly fence: FenceIdentity
  readonly runtime: ExecHandedOverRuntime
  readonly exchange: ProcessExchange<E>
}) =>
  input
    .exchange({
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `adopt:${input.runtime.processId}:${String(input.fence.epoch)}`,
      leaseId: input.fence.leaseId,
      epoch: input.fence.epoch,
      processId: input.runtime.processId,
      action: "inspect",
    })
    .pipe(
      Effect.map(
        (response) =>
          response.state === "running" &&
          response.artifactDigest === input.runtime.artifactDigest,
      ),
      Effect.orElseSucceed(() => false),
      Effect.withSpan("task.invocation.native.place.runtime_adopt"),
    )

export const startExecSpareRuntime = <E>(input: {
  readonly fence: FenceIdentity
  readonly runtime: ExecHandedOverRuntime
  readonly admission: RuntimeExecutableAdmissionEnvelope
  readonly launchExpiresAt: string
  readonly launch?: {
    readonly arguments: ReadonlyArray<string>
    readonly environment: ReadonlyArray<string>
    readonly cwd: string
    readonly mcpServers?: { readonly boundary: ReadonlyArray<string> }
  }
  readonly spawnTimeoutMs?: (timeoutMs: number) => number
  readonly exchange: ProcessExchange<E>
}) =>
  Effect.gen(function* () {
    const spawn = yield* execRuntimeSpawnAdmission({
      admission: input.admission,
      launchExpiresAt: input.launchExpiresAt,
    })
    if (spawn === null) return undefined
    const spawned = yield* input.exchange({
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `spare-runtime:${input.runtime.processId}`,
      leaseId: input.fence.leaseId,
      epoch: input.fence.epoch,
      processId: input.runtime.processId,
      action: "spawn",
      artifactDigest: input.runtime.artifactDigest,
      admission: spawn.admission,
      timeoutMs: input.spawnTimeoutMs?.(spawn.timeoutMs) ?? spawn.timeoutMs,
      ...(input.launch ?? EXEC_RUNTIME_GUEST_LAUNCH),
    })
    if (
      spawned.state !== "running" ||
      spawned.artifactDigest !== input.runtime.artifactDigest
    )
      return undefined
    const handedOver = yield* handOverExecRuntime(input).pipe(
      Effect.catch((cause) =>
        Effect.logInfo(
          "The exec server did not take this spare's runtime to hand over, so the Task that claims the spare starts its own.",
          { processId: input.runtime.processId, cause: String(cause) },
        ).pipe(Effect.as(false)),
      ),
    )
    return handedOver ? input.runtime : undefined
  }).pipe(Effect.withSpan("task.invocation.native.place.spare_runtime"))

const spareRefused = (cause: unknown) =>
  placeError({
    code: "validation_failed",
    message: `The spare VM could not be readied: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  })

export const fillExecSpare = (input: {
  readonly fence: ExecFenceMetadata
  readonly runtime: ExecHandedOverRuntime
  readonly admission: RuntimeExecutableAdmissionEnvelope | undefined
  readonly launchExpiresAt: string
  readonly exchange: (
    frame: ExecProcessRequest,
  ) => Effect.Effect<Schema.Json, PlaceError>
}) =>
  Effect.gen(function* () {
    const runtime =
      input.admission === undefined
        ? undefined
        : yield* startExecSpareRuntime({
            fence: input.fence,
            runtime: input.runtime,
            admission: input.admission,
            launchExpiresAt: input.launchExpiresAt,
            exchange: (request) =>
              input
                .exchange(request)
                .pipe(
                  Effect.flatMap((response) =>
                    requireExecProcessResponse(request, response),
                  ),
                ),
          })
    const handOff: ExecSpareHandOff = { runtime }
    return handOff
  }).pipe(Effect.mapError(spareRefused))
