import {
  RuntimePackOperationBroker,
  RuntimePackOperationBrokerError,
} from "#outer/runtime-packs/operation-broker-service"
export { RuntimePackOperationBroker } from "#outer/runtime-packs/operation-broker-service"
import { RuntimePackAttemptGrantSupplySchema } from "@outer/gate/contracts/runtime-packs"
import type { RuntimePackSurfaceOperation } from "@outer/gate/contracts/execution-surface-runtime-pack"
import { decodeRunnerHostRuntimePackOperationResult } from "@outer/services/sandbox"
import { Effect, Layer, Predicate, Schema } from "effect"
import { RuntimePackOperationAuthorityError } from "#outer/runtime-packs/operation-authority"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import type {
  RuntimePackPluginCellBrokerApi,
  RuntimePackPluginCellGrant,
} from "#outer/runtime-packs/plugin-cell-broker"
import { RuntimePackPluginCellBrokerError } from "#outer/runtime-packs/plugin-cell-broker"
import { RuntimePackLocalOperations } from "#outer/runtime-packs/local-operations"

const ContentAddress = Schema.TemplateLiteral(["sha256:", Schema.String]).check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const GrantRef = Schema.String.check(
  Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
)
const RuntimePackOpenResultSchema = Schema.Struct({
  operationLeaseRef: GrantRef,
  selectedComputerId: Schema.NonEmptyString,
  resolutionSetFingerprint: ContentAddress,
  grants: Schema.Array(
    Schema.Struct({
      packId: Schema.NonEmptyString,
      version: Schema.NonEmptyString,
      contentAddress: ContentAddress,
      entrypoint: Schema.NonEmptyString,
      grantRef: GrantRef,
      resolutionSetFingerprint: ContentAddress,
      supply: Schema.optional(RuntimePackAttemptGrantSupplySchema),
    }),
  ),
})

function brokerError(
  code: RuntimePackOperationBrokerError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackOperationBrokerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function immutableProjection<A>(value: A): A {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) immutableProjection(entry)
    Object.freeze(value)
  }
  return value
}

function allowedOperation(
  operation: string,
): operation is
  | "execute"
  | "openSession"
  | "writeSession"
  | "pollSession"
  | "signalSession"
  | "closeSession"
  | "locate" {
  return [
    "execute",
    "openSession",
    "writeSession",
    "pollSession",
    "signalSession",
    "closeSession",
    "locate",
  ].includes(operation)
}

function refusalOfBroker(cause: unknown) {
  if (cause instanceof RuntimePackPluginCellBrokerError) return cause
  const inner = Predicate.hasProperty(cause, "cause") ? cause.cause : undefined
  return inner instanceof RuntimePackPluginCellBrokerError ? inner : undefined
}

function cellBrokerError(
  code: "invalid_request" | "spawn_failed",
  message: string,
  cause: unknown,
) {
  return new RuntimePackPluginCellBrokerError({ code, message, cause })
}

export const runtimePackOperationBrokerLayer = Layer.effect(
  RuntimePackOperationBroker,
  Effect.gen(function* () {
    const localComputer = yield* LocalComputerIdentity
    const handler = yield* RuntimePackLocalOperations
    return RuntimePackOperationBroker.of({
      open: (input) =>
        Effect.gen(function* () {
          if (input.supplyTarget?.kind === "place_guest")
            return yield* Effect.fail(
              brokerError(
                "protocol_refused",
                "Environment-guest runtime packs are installed by VM setup and never opened as host operations.",
              ),
            )
          if (input.supplyTarget?.kind === "managed_workload")
            return yield* Effect.fail(
              brokerError(
                "protocol_refused",
                "Managed-workload runtime packs need a surface lifecycle provider, and no plugin provides one.",
              ),
            )
          const currentComputer = yield* localComputer
            .current()
            .pipe(
              Effect.mapError((cause) =>
                brokerError(
                  "offer_unavailable",
                  "The local computer identity could not be resolved for runtime-pack operations.",
                  cause,
                ),
              ),
            )
          const selectedComputerId = currentComputer.computerId
          const openOperation: Extract<
            RuntimePackSurfaceOperation,
            { readonly kind: "runtime_pack_operation_open" }
          > = {
            kind: "runtime_pack_operation_open",
            ownerPrincipal: input.ownerPrincipal,
            owner: input.owner,
            requirements: input.requirements.map(
              ({ packId, versionRange, entrypoint }) => ({
                packId,
                versionRange,
                entrypoint,
              }),
            ),
            trigger: input.trigger,
          }
          if (input.state) Object.assign(openOperation, { state: input.state })
          if (input.childEnvironment && input.childEnvironment.length > 0)
            Object.assign(openOperation, {
              childEnvironment: input.childEnvironment,
            })
          const offerId = `runtime-pack-local:${selectedComputerId}`
          const openedValue = yield* handler
            .handleOperation({
              offerId,
              principal: input.ownerPrincipal,
              allSpaces: true,
              allowedSpaceIds: [],
              operation: openOperation,
            })
            .pipe(
              Effect.mapError((cause) =>
                brokerError(
                  "protocol_refused",
                  cause.cause instanceof RuntimePackOperationAuthorityError
                    ? cause.cause.message
                    : "The local runtime-pack operation handler refused the operation.",
                  cause,
                ),
              ),
            )
          const opened = yield* Schema.decodeUnknownEffect(
            RuntimePackOpenResultSchema,
            { onExcessProperty: "error" },
          )(openedValue).pipe(
            Effect.map(immutableProjection),
            Effect.mapError((cause) =>
              brokerError(
                "protocol_refused",
                "The local runtime-pack operation handler returned a malformed runtime-pack operation binding.",
                cause,
              ),
            ),
          )
          const grants: ReadonlyArray<RuntimePackPluginCellGrant> =
            opened.grants
          if (
            opened.selectedComputerId !== selectedComputerId ||
            opened.grants.some(
              (grant) =>
                grant.resolutionSetFingerprint !==
                opened.resolutionSetFingerprint,
            )
          ) {
            return yield* Effect.fail(
              brokerError(
                "protocol_refused",
                "The local runtime-pack operation handler substituted the computer or resolution binding.",
              ),
            )
          }
          const localBroker: RuntimePackPluginCellBrokerApi = {
            grants,
            releaseHeld: handler.releaseHeld({
              offerId,
              principal: input.ownerPrincipal,
              owner: input.owner,
              operationLeaseRef: opened.operationLeaseRef,
            }),
            handle: ({ requestId, operation, request, taskPlaceBinding }) =>
              operation === "describe"
                ? Effect.succeed(grants.map((grant) => ({ ...grant })))
                : allowedOperation(operation)
                  ? Effect.gen(function* () {
                      const result = yield* handler
                        .handleOperation({
                          offerId,
                          principal: input.ownerPrincipal,
                          allSpaces: true,
                          allowedSpaceIds: [],
                          operation: {
                            kind: "runtime_pack_operation_call",
                            taskPlaceBinding,
                            ownerPrincipal: input.ownerPrincipal,
                            owner: input.owner,
                            operationLeaseRef: opened.operationLeaseRef,
                            brokerRequestId: requestId,
                            operation,
                            request,
                          },
                        })
                        .pipe(
                          Effect.mapError(
                            (cause) =>
                              refusalOfBroker(cause) ??
                              cellBrokerError(
                                "spawn_failed",
                                "Local runtime-pack operation handler refused the request.",
                                cause,
                              ),
                          ),
                        )
                      return yield* decodeRunnerHostRuntimePackOperationResult(
                        operation,
                        result,
                      ).pipe(
                        Effect.mapError((cause) =>
                          cellBrokerError(
                            "invalid_request",
                            `Runtime-pack host operation ${operation} returned a malformed result.`,
                            cause,
                          ),
                        ),
                      )
                    })
                  : Effect.fail(
                      cellBrokerError(
                        "invalid_request",
                        `Runtime-pack host operation ${operation} is not enrolled.`,
                        operation,
                      ),
                    ),
            closeAll: handler
              .handleOperation({
                offerId,
                principal: input.ownerPrincipal,
                allSpaces: true,
                allowedSpaceIds: [],
                operation: {
                  kind: "runtime_pack_operation_release",
                  ownerPrincipal: input.ownerPrincipal,
                  owner: input.owner,
                  operationLeaseRef: opened.operationLeaseRef,
                },
              })
              .pipe(
                Effect.mapError((cause) =>
                  cellBrokerError(
                    "spawn_failed",
                    "Local runtime-pack operation release failed.",
                    cause,
                  ),
                ),
                Effect.asVoid,
              ),
          }
          Object.assign(localBroker, {
            projectEntrypoint: (
              request: Parameters<
                NonNullable<RuntimePackPluginCellBrokerApi["projectEntrypoint"]>
              >[0],
            ) =>
              handler
                .projectLocalEntrypoint({
                  offerId,
                  principal: input.ownerPrincipal,
                  owner: input.owner,
                  operationLeaseRef: opened.operationLeaseRef,
                  request,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new RuntimePackPluginCellBrokerError({
                        code: "grant_refused",
                        message:
                          "Local runtime-pack executable projection was refused.",
                        cause,
                      }),
                  ),
                ),
          })
          return localBroker
        }),
    })
  }),
)
