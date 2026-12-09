import { placeError, type PlaceError } from "@outer/services/place"
import type { RuntimeExecutableAdmissionEnvelope } from "@outer/services/runtime-executable/types"
import { Effect, Schema } from "effect"
import type { VisorError } from "@outermachines/visor/shared/errors"
import {
  EXEC_PROCESS_PROTOCOL_VERSION,
  type ExecFenceMetadata,
} from "@outermachines/visor/agent/protocol"
import {
  requireExecProcessResponse,
  type ExecProcessRequest,
} from "@outermachines/visor/agent/process"
import {
  handOverExecRuntime,
  type ExecHandedOverRuntime,
  type ExecProcessExchange,
} from "@outermachines/visor/agent/spare"
import {
  EXEC_RUNTIME_GUEST_LAUNCH,
  execRuntimeSpawnAdmission,
} from "#exec-server/runtime-launch"

export type ExecSpareHandOff = {
  readonly runtime: ExecHandedOverRuntime | undefined
}

type FenceIdentity = Pick<ExecFenceMetadata, "leaseId" | "epoch">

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
  readonly exchange: ExecProcessExchange<E>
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
  ) => Effect.Effect<Schema.Json, PlaceError | VisorError>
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
