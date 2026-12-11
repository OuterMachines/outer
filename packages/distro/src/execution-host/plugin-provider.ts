import { RuntimePackAdmissionError } from "#outer/runtime-packs/provision-admission"
import {
  decodePhysicalExecutionReceipt,
  type ExecutionCellLaunchRequest,
  type PhysicalExecutionReceipt,
} from "@outer/gate/contracts/execution-host"
import type { GatewayRecord } from "@outer/gate/contracts/common"
import {
  EnvironmentDigestSchema,
  PlaceStartSchema,
} from "@outer/gate/contracts/place"
import {
  decodePlaceCapabilityReport,
  EXECUTION_CELL_JOIN_UNSUPPORTED,
  type PlaceFrame,
  PlaceError,
  PlaceSampleResponseSchema,
  PlaceSampleResultSchema,
  PlaceWorkspacePathBindingsSchema,
  type PlaceProviderApi,
  placeError,
  type PlaceResource,
  type PlaceShutdownOptions,
  validatePlaceSuccessorInput,
} from "@outer/services/place"
import {
  Deferred,
  Effect,
  Exit,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import type {
  PluginArtifactHostApi,
  PluginArtifactHostStreamFrame,
} from "#outer/runtime/services/plugin-runtime/artifact-host"

function hostError(input: {
  readonly code: PlaceError["code"]
  readonly message: string
  readonly cause?: unknown
  readonly retryable?: boolean
}) {
  return placeError(input)
}

function streamPayload(frame: PluginArtifactHostStreamFrame) {
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      value: Schema.optional(Schema.Unknown),
      recoveryHandle: Schema.optional(Schema.Unknown),
      requestId: Schema.optional(Schema.String),
      result: Schema.optional(Schema.Unknown),
      workspacePathBindings: Schema.optional(Schema.Unknown),
      environmentDigest: Schema.optional(Schema.Unknown),
      placeStart: Schema.optional(Schema.Unknown),
    }),
  )(frame.payload)
  return decoded._tag === "Some" ? decoded.value : null
}

const LaunchedFieldsSchema = Schema.Struct({
  workspacePathBindings: PlaceWorkspacePathBindingsSchema,
  environmentDigest: EnvironmentDigestSchema,
  placeStart: Schema.optional(PlaceStartSchema),
})

function launchedFields(
  payload: NonNullable<ReturnType<typeof streamPayload>>,
) {
  return Schema.decodeUnknownEffect(LaunchedFieldsSchema)({
    workspacePathBindings: payload.workspacePathBindings ?? [],
    environmentDigest: payload.environmentDigest,
    ...(payload.placeStart === undefined
      ? {}
      : { placeStart: payload.placeStart }),
  }).pipe(
    Effect.mapError((cause) =>
      hostError({
        code: "validation_failed",
        message:
          "Plugin execution-cell host launched without a valid place digest.",
        cause,
      }),
    ),
  )
}

const MAX_EXECUTION_CELL_FRAME_BYTES = 1024 * 1024
const MAX_EXECUTION_CELL_FRAME_BASE64_CHARACTERS =
  Math.ceil(MAX_EXECUTION_CELL_FRAME_BYTES / 3) * 4

const EncodedExecutionCellFrameSchema = Schema.Struct({
  streamId: Schema.NonEmptyString,
  sequence: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  kind: Schema.Literals(["data", "end", "error", "heartbeat"]),
  payloadBase64: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(MAX_EXECUTION_CELL_FRAME_BASE64_CHARACTERS),
      Schema.isPattern(
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
      ),
    ),
  ),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.NonEmptyString,
      message: Schema.NonEmptyString,
    }),
  ),
})

function assertCellFrameSemantics(frame: PlaceFrame) {
  if (
    frame.payload &&
    frame.payload.byteLength > MAX_EXECUTION_CELL_FRAME_BYTES
  ) {
    throw new Error(
      "Execution-cell host frame exceeds the bounded payload size.",
    )
  }
  if (frame.kind === "data" && !frame.payload) {
    throw new Error("Execution-cell data frames require a payload.")
  }
  if (frame.kind !== "data" && frame.payload) {
    throw new Error("Only execution-cell data frames may carry a payload.")
  }
  if (frame.kind === "error" && !frame.error) {
    throw new Error("Execution-cell error frames require a typed error.")
  }
  if (frame.kind !== "error" && frame.error) {
    throw new Error("Only execution-cell error frames may carry an error.")
  }
  return frame
}

function decodeCellFrame(value: unknown): PlaceFrame {
  const decoded = Schema.decodeUnknownSync(EncodedExecutionCellFrameSchema)(
    value,
    { onExcessProperty: "error" },
  )
  const payload = decoded.payloadBase64
    ? Uint8Array.from(Buffer.from(decoded.payloadBase64, "base64"))
    : undefined
  return assertCellFrameSemantics({
    streamId: decoded.streamId,
    sequence: decoded.sequence,
    kind: decoded.kind,
    payload,
    error: decoded.error,
  })
}

function encodeCellFrame(frame: PlaceFrame) {
  assertCellFrameSemantics(frame)
  return {
    ...frame,
    ...(frame.payload
      ? { payloadBase64: Buffer.from(frame.payload).toString("base64") }
      : {}),
    payload: undefined,
  }
}

const PlaceHostContextSchema = Schema.Struct({
  executionHostControlPlane: Schema.Literal(true),
  placeComputerId: Schema.optional(Schema.NonEmptyString),
  placeGatewayRef: Schema.optional(Schema.NonEmptyString),
})

function placeHostContext(base: GatewayRecord | undefined) {
  return base?.executionHostControlPlane === true
    ? Schema.decodeUnknownSync(PlaceHostContextSchema)(base)
    : undefined
}

function launchHostContext(
  base: GatewayRecord | undefined,
  request: ExecutionCellLaunchRequest,
) {
  return {
    ...placeHostContext(base),
    spaceSlug: request.spaceId ?? "",
    taskId: request.executionIdentity.taskId,
    attemptId: request.executionIdentity.attemptId,
  }
}

function missingRuntimePack(cause: unknown): string | undefined {
  for (let at = cause; at instanceof Error; at = at.cause)
    if (
      at instanceof RuntimePackAdmissionError &&
      at.missingPackId !== undefined
    )
      return at.missingPackId
  return undefined
}

function discoveryFailure(cause: unknown) {
  const missing = missingRuntimePack(cause)
  if (missing !== undefined)
    return `It needs ${missing}, which is not installed on this computer.`
  return cause instanceof Error && cause.message.trim() !== ""
    ? cause.message
    : "Plugin execution-cell host capability discovery failed."
}

export function makePluginPlaceProvider(input: {
  readonly host: PluginArtifactHostApi
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly providerId: string
  readonly scopeKey: string
  readonly context?: GatewayRecord
}): PlaceProviderApi {
  const target = {
    kind: "place" as const,
    providerId: input.providerId,
  }
  const discoveryContext = placeHostContext(input.context)
  const streamProvider: PlaceProviderApi = {
    capabilities: input.host
      .callProviderOperation({
        source: input.source,
        scopeKey: input.scopeKey,
        target,
        operation: "capabilities",
        context: discoveryContext,
      })
      .pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.try({
                try: () => decodePlaceCapabilityReport(response.result),
                catch: (cause) =>
                  hostError({
                    code: "validation_failed",
                    message:
                      "Plugin execution-cell host returned an invalid capability report.",
                    cause,
                  }),
              })
            : Effect.fail(
                hostError({
                  code: "provider_unavailable",
                  message: response.error.message,
                }),
              ),
        ),
        Effect.mapError((cause) =>
          cause instanceof PlaceError
            ? cause
            : hostError({
                code: "provider_unavailable",
                message: discoveryFailure(cause),
                cause,
              }),
        ),
      ),
    release: ({ request, recoveryHandle, reason }) =>
      callRelease({ request, recoveryHandle, reason }),
    launch: ({ request, payload }) =>
      openLaunch(request, "launch", { request, payload }),
    launchSuccessor: (successorInput) =>
      validatePlaceSuccessorInput(successorInput).pipe(
        Effect.flatMap((validated) =>
          openLaunch(validated.request, "launchSuccessor", validated),
        ),
      ),
  }
  return streamProvider

  function openLaunch(
    request: ExecutionCellLaunchRequest,
    operation: "launch" | "launchSuccessor",
    serviceInput: unknown,
  ): Effect.Effect<PlaceResource, PlaceError> {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const streamScope = yield* Scope.make()
        const context = launchHostContext(input.context, request)
        const opened = yield* restore(
          input.host
            .openProviderStream({
              source: input.source,
              scopeKey: input.scopeKey,
              target,
              operation,
              serviceInput,
              context,
            })
            .pipe(
              Effect.mapError((cause) =>
                hostError({
                  code: "launch_failed",
                  message: "Plugin execution-cell host launch stream failed.",
                  cause,
                }),
              ),
            ),
        ).pipe(Effect.onError(() => Scope.close(streamScope, Exit.void)))
        const streamClosed = yield* Ref.make(false)
        const closeProviderStreamOnce = Ref.getAndSet(streamClosed, true).pipe(
          Effect.flatMap((already) =>
            already
              ? Effect.void
              : input.host.closeProviderStream({
                  source: input.source,
                  scopeKey: input.scopeKey,
                  streamId: opened.streamId,
                  context,
                }),
          ),
        )
        const launched = yield* Deferred.make<
          Schema.Schema.Type<typeof LaunchedFieldsSchema> & {
            readonly receipt: PhysicalExecutionReceipt | null
            readonly recoveryHandle: unknown
          },
          PlaceError
        >()
        const inbound = yield* Queue.unbounded<PlaceFrame, PlaceError>()
        const inboundSequences = yield* Ref.make(new Map<string, number>())
        const outboundSequences = yield* Ref.make(new Map<string, number>())
        const sampleRequests = yield* Ref.make(0)
        const sampleWaiters = yield* Ref.make(
          new Map<
            string,
            Deferred.Deferred<
              Schema.Schema.Type<typeof PlaceSampleResultSchema>,
              PlaceError
            >
          >(),
        )
        const failSampleWaiters = (error: PlaceError) =>
          Ref.get(sampleWaiters).pipe(
            Effect.flatMap((waiters) =>
              Effect.forEach(
                waiters.values(),
                (waiter) => Deferred.fail(waiter, error),
                { discard: true },
              ),
            ),
          )
        const closedError = hostError({
          code: "shutdown",
          message: "Prepared execution stream closed.",
        })
        yield* Scope.addFinalizer(
          streamScope,
          Effect.all(
            [
              failSampleWaiters(
                hostError({
                  code: "provider_unavailable",
                  message:
                    "Prepared execution stream closed before resource observation completed",
                }),
              ),
              Deferred.fail(launched, closedError).pipe(Effect.ignore),
              Queue.fail(inbound, closedError).pipe(Effect.ignore),
            ],
            { discard: true },
          ),
        )
        const status = yield* Ref.make<
          "starting" | "ready" | "stopping" | "stopped" | "failed"
        >("starting")
        const pump = opened.frames.pipe(
          Stream.runForEach((frame) =>
            Effect.gen(function* () {
              if (frame.event === "error") {
                yield* Effect.fail(
                  hostError({
                    code:
                      frame.error?.code === EXECUTION_CELL_JOIN_UNSUPPORTED
                        ? EXECUTION_CELL_JOIN_UNSUPPORTED
                        : "transport_failed",
                    message:
                      frame.error?.message ??
                      "Plugin execution-cell host stream failed.",
                  }),
                )
              }
              const payloadRecord = streamPayload(frame)
              if (payloadRecord?.type === "resourceSampleResponse") {
                const response = yield* Schema.decodeUnknownEffect(
                  PlaceSampleResponseSchema,
                )(frame.payload)
                const waiter = (yield* Ref.get(sampleWaiters)).get(
                  response.requestId,
                )
                if (waiter) yield* Deferred.succeed(waiter, response.result)
                return
              }
              if (frame.event === "complete") {
                yield* failSampleWaiters(
                  hostError({
                    code: "provider_unavailable",
                    message:
                      "Prepared execution stream completed before resource observation",
                  }),
                )
                yield* Deferred.fail(
                  launched,
                  hostError({
                    code: "validation_failed",
                    message:
                      "Plugin execution-cell host completed before emitting its launch receipt.",
                  }),
                ).pipe(Effect.ignore)
                yield* Queue.fail(
                  inbound,
                  hostError({
                    code: "shutdown",
                    message: "Plugin execution-cell host stream completed.",
                  }),
                ).pipe(Effect.ignore)
                yield* Ref.set(status, "stopped")
                return
              }
              if (payloadRecord?.type === "launchReceipt") {
                const fields = yield* launchedFields(payloadRecord)
                const decoded = yield* Effect.try({
                  try: () =>
                    decodePhysicalExecutionReceipt(payloadRecord.value),
                  catch: (cause) =>
                    hostError({
                      code: "validation_failed",
                      message:
                        "Plugin execution-cell host emitted an invalid receipt.",
                      cause,
                    }),
                })
                yield* Ref.set(status, "ready")
                yield* Deferred.succeed(launched, {
                  ...fields,
                  receipt: decoded,
                  recoveryHandle: payloadRecord.recoveryHandle ?? null,
                })
                return
              }
              if (payloadRecord?.type === "launchReady") {
                const fields = yield* launchedFields(payloadRecord)
                yield* Ref.set(status, "ready")
                yield* Deferred.succeed(launched, {
                  ...fields,
                  receipt: null,
                  recoveryHandle: payloadRecord.recoveryHandle ?? null,
                })
                return
              }
              if (payloadRecord?.type === "cellFrame") {
                const cellFrame = yield* Effect.try({
                  try: () => decodeCellFrame(payloadRecord.value),
                  catch: (cause) =>
                    hostError({
                      code: "transport_failed",
                      message:
                        "Plugin execution-cell host emitted a malformed frame.",
                      cause,
                    }),
                })
                const accepted = yield* Ref.modify(
                  inboundSequences,
                  (sequences) => {
                    const previous = sequences.get(cellFrame.streamId) ?? -1
                    if (cellFrame.sequence <= previous) {
                      return [false, sequences] as const
                    }
                    const next = new Map(sequences)
                    next.set(cellFrame.streamId, cellFrame.sequence)
                    return [true, next] as const
                  },
                )
                if (!accepted) {
                  yield* Effect.fail(
                    hostError({
                      code: "transport_failed",
                      message:
                        "Plugin execution-cell host replayed or reordered a frame.",
                    }),
                  )
                }
                yield* Queue.offer(inbound, cellFrame)
              }
            }),
          ),
          Effect.andThen(
            Effect.all(
              [
                failSampleWaiters(
                  hostError({
                    code: "provider_unavailable",
                    message:
                      "Prepared execution stream ended before resource observation",
                  }),
                ),
                Deferred.fail(
                  launched,
                  hostError({
                    code: "validation_failed",
                    message:
                      "Plugin execution-cell host ended before emitting its launch receipt.",
                  }),
                ).pipe(Effect.ignore),
                Queue.fail(
                  inbound,
                  hostError({
                    code: "shutdown",
                    message: "Plugin execution-cell host stream ended.",
                  }),
                ).pipe(Effect.ignore),
                Ref.update(status, (current) =>
                  current === "starting" || current === "ready"
                    ? "stopped"
                    : current,
                ),
              ],
              { discard: true },
            ),
          ),
          Effect.mapError((cause) =>
            cause instanceof PlaceError
              ? cause
              : hostError({
                  code: "transport_failed",
                  message: "Plugin execution-cell host stream failed.",
                  cause,
                }),
          ),
          Effect.tapError((error) =>
            Effect.all(
              [
                Deferred.fail(launched, error).pipe(Effect.ignore),
                Queue.fail(inbound, error).pipe(Effect.ignore),
                failSampleWaiters(error),
                Ref.set(status, "failed"),
              ],
              { discard: true },
            ),
          ),
        )
        yield* pump.pipe(Effect.forkIn(streamScope))
        const launchResult = yield* restore(Deferred.await(launched)).pipe(
          Effect.onError(() =>
            closeProviderStreamOnce.pipe(
              Effect.ignore,
              Effect.andThen(Scope.close(streamScope, Exit.void)),
            ),
          ),
        )
        const close = (reason: PlaceError, options?: PlaceShutdownOptions) =>
          options?.handOff || options?.keepForChildren
            ? callRelease({
                request,
                recoveryHandle: launchResult.recoveryHandle,
                reason,
                ...options,
              }).pipe(
                Effect.orDie,
                Effect.ensuring(
                  Effect.all(
                    [
                      Ref.set(status, "stopping"),
                      closeProviderStreamOnce.pipe(Effect.ignore),
                    ],
                    { discard: true },
                  ).pipe(
                    Effect.ensuring(
                      Scope.close(streamScope, Exit.fail(reason)),
                    ),
                  ),
                ),
                Effect.andThen(Ref.set(status, "stopped")),
              )
            : Effect.all(
                [Ref.set(status, "stopping"), closeProviderStreamOnce],
                { discard: true },
              ).pipe(
                Effect.mapError((cause) =>
                  hostError({
                    code: "shutdown",
                    message:
                      "Plugin execution-cell cleanup was not acknowledged.",
                    cause,
                  }),
                ),
                Effect.onError(() => Ref.set(status, "failed")),
                Effect.orDie,
                Effect.ensuring(Scope.close(streamScope, Exit.fail(reason))),
                Effect.andThen(Ref.set(status, "stopped")),
              )
        return {
          request,
          environmentDigest: launchResult.environmentDigest,
          ...(launchResult.placeStart === undefined
            ? {}
            : { placeStart: launchResult.placeStart }),
          value: { streamId: opened.streamId },
          receipt: launchResult.receipt,
          recoveryHandle: launchResult.recoveryHandle,
          workspacePathBindings: launchResult.workspacePathBindings,
          channel: {
            send: (frame) =>
              Effect.gen(function* () {
                const encoded = yield* Effect.try({
                  try: () => encodeCellFrame(frame),
                  catch: (cause) =>
                    hostError({
                      code: "transport_failed",
                      message: "Execution-cell frame is invalid.",
                      cause,
                    }),
                })
                const accepted = yield* Ref.modify(
                  outboundSequences,
                  (sequences) => {
                    const previous = sequences.get(frame.streamId) ?? -1
                    if (frame.sequence <= previous) {
                      return [false, sequences] as const
                    }
                    const next = new Map(sequences)
                    next.set(frame.streamId, frame.sequence)
                    return [true, next] as const
                  },
                )
                if (!accepted) {
                  return yield* Effect.fail(
                    hostError({
                      code: "transport_failed",
                      message:
                        "Execution-cell frame sequence was replayed or reordered.",
                    }),
                  )
                }
                return yield* input.host.sendStreamInput({
                  source: input.source,
                  scopeKey: input.scopeKey,
                  streamId: opened.streamId,
                  serviceInput: {
                    type: "cellFrame",
                    value: encoded,
                  },
                  context,
                })
              }).pipe(
                Effect.flatMap((response) =>
                  response.ok
                    ? Effect.void
                    : Effect.fail(
                        hostError({
                          code: "transport_failed",
                          message: response.error.message,
                        }),
                      ),
                ),
                Effect.mapError((cause) =>
                  cause instanceof PlaceError
                    ? cause
                    : hostError({
                        code: "transport_failed",
                        message:
                          "Execution-cell frame delivery to plugin host failed.",
                        cause,
                      }),
                ),
              ),
            receive: Queue.take(inbound),
            close,
          },
          observe: Ref.get(status).pipe(
            Effect.map((current) => ({
              status: current,
              activeStreams: current === "ready" ? 1 : 0,
              lastHeartbeatAt: null,
            })),
          ),
          sampleResources: Effect.gen(function* () {
            const requestId = `resource-sample:${opened.streamId}:${String(
              yield* Ref.updateAndGet(sampleRequests, (count) => count + 1),
            )}`
            const waiter = yield* Deferred.make<
              Schema.Schema.Type<typeof PlaceSampleResultSchema>,
              PlaceError
            >()
            yield* Ref.update(sampleWaiters, (current) =>
              new Map(current).set(requestId, waiter),
            )
            return yield* input.host
              .sendStreamInput({
                source: input.source,
                scopeKey: input.scopeKey,
                streamId: opened.streamId,
                serviceInput: { type: "resourceSampleRequest", requestId },
                context,
              })
              .pipe(
                Effect.flatMap((response) =>
                  response.ok
                    ? Deferred.await(waiter)
                    : Effect.fail(
                        hostError({
                          code: "provider_unavailable",
                          message: response.error.message,
                        }),
                      ),
                ),
                Effect.timeout("5 seconds"),
                Effect.flatMap((result) =>
                  result.kind === "sample"
                    ? Effect.succeed(result.sample)
                    : Effect.fail(
                        hostError({
                          code: "provider_unavailable",
                          message: result.message,
                        }),
                      ),
                ),
                Effect.mapError((cause) =>
                  cause instanceof PlaceError
                    ? cause
                    : hostError({
                        code: "provider_unavailable",
                        message:
                          "Prepared provider resource observation did not complete",
                        cause,
                      }),
                ),
                Effect.ensuring(
                  Ref.update(sampleWaiters, (current) => {
                    const next = new Map(current)
                    next.delete(requestId)
                    return next
                  }),
                ),
              )
          }),
          shutdown: close,
        }
      }),
    )
  }

  function callRelease(release: {
    readonly request: ExecutionCellLaunchRequest
    readonly recoveryHandle: unknown
    readonly reason: PlaceError
    readonly handOff?: true
    readonly keepForChildren?: true
  }) {
    return input.host
      .callProviderOperation({
        source: input.source,
        scopeKey: input.scopeKey,
        target,
        operation: "release",
        serviceInput: {
          request: release.request,
          recoveryHandle: release.recoveryHandle,
          reason: {
            code: release.reason.code,
            message: release.reason.message,
            retryable: release.reason.retryable,
          },
          handOff: release.handOff,
          keepForChildren: release.keepForChildren,
        },
        context: launchHostContext(input.context, release.request),
      })
      .pipe(
        Effect.flatMap((response) =>
          response.ok
            ? Effect.void
            : Effect.fail(
                hostError({
                  code: "shutdown",
                  message: response.error.message,
                }),
              ),
        ),
        Effect.mapError((cause) =>
          cause instanceof PlaceError
            ? cause
            : hostError({
                code: "provider_unavailable",
                message: "Plugin execution-cell host release failed.",
                cause,
              }),
        ),
      )
  }
}
