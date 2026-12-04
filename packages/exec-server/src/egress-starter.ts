import { placeError, type PlaceExecEgress } from "@outer/services/place"
import { Effect, Ref, Scope } from "effect"
import {
  closeExecEgress,
  EXEC_EGRESS_FAILED,
  openExecEgress,
  superviseExecEgressBridge,
  type ExecEgressRequest,
  type ExecEgressWireValue,
} from "#exec-server/egress"
import { ExecProcessProtocolError } from "#exec-server/process"
import type { ExecFenceMetadata } from "#exec-server/protocol"

export const execEgressFault = (cause: unknown) =>
  placeError({
    code: "transport_failed",
    message: `${EXEC_EGRESS_FAILED}: the VM lost its internet connection because the exec server egress bridge stopped (${
      cause instanceof Error ? cause.message : String(cause)
    }).`,
    retryable: !(cause instanceof ExecProcessProtocolError),
    cause,
  })

export const makeExecEgressStarter = (input: {
  readonly egress: PlaceExecEgress
  readonly launchId: string
  readonly fence: Pick<ExecFenceMetadata, "leaseId" | "epoch">
  readonly exchange: (
    request: ExecEgressRequest,
  ) => Effect.Effect<ExecEgressWireValue, Error>
  readonly scope: Scope.Scope
  readonly concurrent?: boolean
  readonly keepsListener?: true
}) =>
  Effect.gen(function* () {
    const started = yield* Ref.make(false)
    const sequence = yield* Ref.make(0)
    const commandId = () =>
      Ref.updateAndGet(sequence, (value) => value + 1).pipe(
        Effect.map((value) => `egress:${input.launchId}:${value}`),
      )
    const open = Effect.gen(function* () {
      return yield* openExecEgress({
        fence: input.fence,
        commandId: yield* commandId(),
        port: input.egress.port,
        certificateAuthorityPem: input.egress.certificateAuthorityPem,
        environment: input.egress.environment,
        ...(input.egress.services === undefined
          ? {}
          : { services: input.egress.services }),
        exchange: input.exchange,
      })
    })
    const bridge = superviseExecEgressBridge({
      fence: input.fence,
      commandId,
      exchange: input.exchange,
      connect: input.egress.connect,
      reopen: open,
      concurrent: input.concurrent,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The exec server egress bridge stopped; the guest has no internet for the rest of this session.",
          cause instanceof Error ? cause.message : String(cause),
        ).pipe(
          Effect.andThen(
            input.egress.fault?.(execEgressFault(cause)) ?? Effect.void,
          ),
        ),
      ),
    )
    return Effect.gen(function* () {
      if (yield* Ref.get(started)) return
      yield* open
      if (input.keepsListener !== true)
        yield* Scope.addFinalizer(
          input.scope,
          Effect.gen(function* () {
            yield* closeExecEgress({
              fence: input.fence,
              commandId: yield* commandId(),
              exchange: input.exchange,
            })
          }).pipe(Effect.orDie),
        )
      yield* Effect.forkIn(bridge, input.scope)
      yield* Ref.set(started, true)
    })
  })
