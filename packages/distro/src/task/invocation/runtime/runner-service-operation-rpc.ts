import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import type { RunnerServiceOperationServices } from "#outer/task/invocation/runtime/runner-service-operation-binding"
import { type GatewaySpace } from "@outer/gate"
import {
  GatewayRecordSchema,
  type GatewayRecord,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import type { RunnerRpcMethod } from "@outer/services/sandbox"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Option, Schema, Stream } from "effect"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  buildArtifactServiceContext,
  serviceRuntimeScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { OuterUsersRepository } from "#outer/users/repository"
import {
  asRecord,
  type DistributionRunnerRpcHandlerContext,
  nonEmptyString,
  spaceTenancyUserIdFor,
  withRunnerSpaceProjection,
} from "#outer/task/invocation/runtime/runner-rpc-context"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const ServiceRuntimeOperationPayloadSchema = Schema.Struct({
  type: Schema.optional(Schema.Literal("service_runtime_operation")),
  serviceId: Schema.optional(Schema.String),
  operationId: Schema.String,
  requestId: Schema.optional(Schema.String),
  sourceSpace: Schema.optional(Schema.String),
  spaceSlug: Schema.optional(Schema.String),
  taskId: Schema.optional(Schema.String),
  attemptId: Schema.optional(Schema.String),
  evidenceRefs: Schema.optional(Schema.Array(TaskEvidenceRefSchema)),
  chatJid: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  payload: Schema.optional(UnknownRecordSchema),
})

const SpacesListInputSchema = Schema.Struct({
  query: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number),
  offset: Schema.optional(Schema.Number),
})

type SpacesListInput = Schema.Schema.Type<typeof SpacesListInputSchema>

type RunnerHostOperationReply = {
  readonly requestId: string
  readonly ok: boolean
  readonly result?: GatewayRecord
  readonly error?: {
    readonly message?: string
    readonly details?: GatewayUnknownValue
  }
}

class ServiceRuntimeOperationError extends Error {
  readonly code?: string
  readonly data?: GatewayUnknownValue

  constructor(
    message: string,
    options?: {
      readonly code?: string
      readonly data?: GatewayUnknownValue
    },
  ) {
    super(message)
    this.name = "ServiceRuntimeOperationError"
    this.code = options?.code
    this.data = options?.data
  }
}

const RunnerHostOperationReplySchema = Schema.Struct({
  requestId: Schema.String,
  ok: Schema.Boolean,
  result: Schema.optional(GatewayRecordSchema),
  error: Schema.optional(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      details: Schema.optional(Schema.Unknown),
    }),
  ),
})

function hostOperationReply(input: {
  readonly requestId?: string
  readonly ok: boolean
  readonly result?: GatewayRecord
  readonly error?: string
  readonly details?: GatewayUnknownValue
}): RunnerHostOperationReply {
  let reply: GatewayRecord = {
    requestId: input.requestId || `service-operation:${crypto.randomUUID()}`,
    ok: input.ok,
  }
  if (input.result !== undefined) reply = { ...reply, result: input.result }
  if (input.error) {
    let error: GatewayRecord = { message: input.error }
    if (input.details !== undefined)
      error = { ...error, details: input.details }
    reply = { ...reply, error }
  }
  return Schema.decodeUnknownSync(RunnerHostOperationReplySchema)(reply)
}

const ServiceRuntimeErrorSchema = Schema.Struct({
  code: Schema.optional(Schema.String),
  data: Schema.optional(Schema.Unknown),
  details: Schema.optional(Schema.Unknown),
})

function errorCodeFromUnknown(error: unknown): string | undefined {
  const decoded = Schema.decodeUnknownOption(ServiceRuntimeErrorSchema)(error)
  return Option.isSome(decoded)
    ? decoded.value.code?.trim() || undefined
    : undefined
}

function errorDataFromUnknown(error: unknown): GatewayUnknownValue {
  const decoded = Schema.decodeUnknownOption(ServiceRuntimeErrorSchema)(error)
  return Option.isSome(decoded)
    ? (decoded.value.data ?? decoded.value.details)
    : undefined
}

function runContextEffect<A, E>(
  context: DistributionRunnerRpcHandlerContext,
  effect: Effect.Effect<A, E, RunnerServiceOperationServices>,
): Promise<A> {
  if (!context.serviceOperationBinding || !context.attemptScheduler)
    throw new Error("Service operations require the host Effect binding.")
  return Effect.runPromise(
    effect.pipe(
      Effect.provideService(AttemptSchedulerService, context.attemptScheduler),
      Effect.provide(context.serviceOperationBinding.services),
    ),
    context.hostOperationSignal
      ? { signal: context.hostOperationSignal }
      : undefined,
  )
}

function serviceIdFromRecord(input: unknown): string | null {
  const record = Schema.decodeUnknownSync(
    Schema.Struct({
      providerId: Schema.optional(Schema.String),
      serviceId: Schema.optional(Schema.String),
      id: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String),
    }),
  )(input)
  return (
    nonEmptyString(record.providerId) ??
    nonEmptyString(record.serviceId) ??
    nonEmptyString(record.id) ??
    nonEmptyString(record.name) ??
    null
  )
}

function sourceForService(input: {
  readonly sources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly serviceId: string
}): GatewayPluginArtifactRuntimeSource | undefined {
  return input.sources?.find((source) =>
    source.providers.some(
      (service) => serviceIdFromRecord(service) === input.serviceId,
    ),
  )
}

function serviceConfig(input: {
  readonly source: GatewayPluginArtifactRuntimeSource
  readonly spaceSlug: string
}) {
  return {
    spaces: [
      {
        spaceSlug: input.spaceSlug,
        enabled: true,
        settings: input.source.serviceSettings ?? null,
        accessRoots: null,
      },
    ],
  }
}

function resolveGatewaySpaceBySlug(
  context: DistributionRunnerRpcHandlerContext,
  spaceSlug: string,
): GatewaySpace | undefined {
  if (context.space.space.slug === spaceSlug) return context.space
  return context.plan.spaceModules.find(
    (candidate) => candidate.space.slug === spaceSlug,
  )
}

function gatewaySpaceSummary(space: GatewaySpace) {
  return {
    slug: space.space.slug,
    displayName: space.displayName ?? space.space.displayName,
    description: space.description ?? space.space.description ?? null,
  }
}

function paginateSpaces(
  spaces: ReadonlyArray<ReturnType<typeof gatewaySpaceSummary>>,
  request: SpacesListInput,
) {
  const query = request.query?.trim().toLowerCase()
  const filtered = query
    ? spaces.filter((space) =>
        [
          nonEmptyString(space.slug) ?? "",
          nonEmptyString(space.displayName) ?? "",
          nonEmptyString(space.description) ?? "",
        ].some((value) => value.toLowerCase().includes(query)),
      )
    : spaces
  const limit = Math.max(1, Math.min(Math.floor(request.limit ?? 20), 100))
  const offset = Math.max(0, Math.floor(request.offset ?? 0))
  const page = filtered.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return {
    spaces: page,
    total: filtered.length,
    hasMore: nextOffset < filtered.length,
    nextOffset: nextOffset < filtered.length ? nextOffset : null,
  }
}

async function listSpaces(
  context: DistributionRunnerRpcHandlerContext,
  payload: GatewayUnknownValue,
) {
  const request = Schema.decodeUnknownSync(SpacesListInputSchema)(
    asRecord(payload) ?? {},
  )
  if (context.spaceProjection) {
    const operationContext = spaceOperationContextForPerson(context.personId)
    const result = await Effect.runPromise(
      withRunnerSpaceProjection(context, (queries) =>
        queries.list(operationContext),
      ),
      context.hostOperationSignal
        ? { signal: context.hostOperationSignal }
        : undefined,
    )
    return paginateSpaces(
      result.spaces.map((space) => ({
        slug: space.slug,
        displayName: space.displayName,
        description: space.description,
      })),
      request,
    )
  }
  return paginateSpaces(
    context.plan.spaceModules.map(gatewaySpaceSummary),
    request,
  )
}

async function getSpace(
  context: DistributionRunnerRpcHandlerContext,
  payload: GatewayUnknownValue,
) {
  const request = asRecord(payload) ?? {}
  const spaceSlug = nonEmptyString(request.spaceSlug)
  if (!spaceSlug) throw new Error("spaceSlug is required.")
  if (context.spaceProjection) {
    const operationContext = spaceOperationContextForPerson(context.personId)
    const signalOption = context.hostOperationSignal
      ? { signal: context.hostOperationSignal }
      : undefined
    const [space, composition] = await Promise.all([
      Effect.runPromise(
        withRunnerSpaceProjection(context, (queries) =>
          queries.get(operationContext, spaceSlug),
        ),
        signalOption,
      ),
      Effect.runPromise(
        withRunnerSpaceProjection(context, (queries) =>
          queries.composition(operationContext, spaceSlug),
        ),
        signalOption,
      ),
    ])
    return { ...space, composition }
  }
  const space = resolveGatewaySpaceBySlug(context, spaceSlug)
  return {
    space: space ? gatewaySpaceSummary(space) : null,
  }
}

async function handleServiceRuntimeRpc(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly method: string
  readonly payload: GatewayUnknownValue
  readonly createRpcHandler: (
    context: DistributionRunnerRpcHandlerContext,
  ) => (
    method: RunnerRpcMethod,
    payload: GatewayUnknownValue,
  ) => Promise<GatewayUnknownValue>
}) {
  switch (input.method) {
    case "spaces.list":
      return await listSpaces(input.context, input.payload)
    case "spaces.get":
      return await getSpace(input.context, input.payload)
    default:
      throw new Error(`Unsupported service runtime RPC: ${input.method}`)
  }
}

function resultRecord(value: unknown): GatewayRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({ value }),
  )
}

function serviceOperationReplyFromResult(input: {
  readonly requestId?: string
  readonly result: GatewayUnknownValue
}): RunnerHostOperationReply {
  const record = resultRecord(input.result)
  if (record.ok === false) {
    const error = asRecord(record.error)
    return hostOperationReply({
      requestId: input.requestId,
      ok: false,
      error:
        nonEmptyString(error?.message) ??
        nonEmptyString(record.message) ??
        "Service runtime operation failed.",
      details: error?.details ?? record.details,
    })
  }
  if (record.ok === true && record.result !== undefined) {
    return hostOperationReply({
      requestId: input.requestId,
      ok: true,
      result: resultRecord(record.result),
    })
  }
  return hostOperationReply({
    requestId: input.requestId,
    ok: true,
    result: record,
  })
}

export async function handleRunnerProviderRuntimeOperationRpc(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly payload: GatewayUnknownValue
  readonly createRpcHandler: (
    context: DistributionRunnerRpcHandlerContext,
  ) => (
    method: RunnerRpcMethod,
    payload: GatewayUnknownValue,
  ) => Promise<GatewayUnknownValue>
}): Promise<RunnerHostOperationReply> {
  const rawOperation = asRecord(input.payload) ?? {}
  const requestId = nonEmptyString(rawOperation.requestId)
  try {
    const operation = Schema.decodeUnknownSync(
      ServiceRuntimeOperationPayloadSchema,
    )(rawOperation, { onExcessProperty: "error" })
    for (const [field, supplied, authoritative] of [
      ["taskId", operation.taskId, input.context.live?.attempt.taskId],
      ["attemptId", operation.attemptId, input.context.live?.attempt.attemptId],
    ] as const) {
      if (supplied !== undefined && supplied !== authoritative) {
        throw new ServiceRuntimeOperationError(
          `Service runtime operation ${field} does not match host Invocation authority.`,
          {
            code: "service_runtime_operation.authority_mismatch",
            data: { field },
          },
        )
      }
    }
    const space = input.context.space.space
    const named =
      nonEmptyString(operation.spaceSlug) ??
      nonEmptyString(operation.sourceSpace)
    if (named !== undefined && named !== space.id && named !== space.slug)
      throw new ServiceRuntimeOperationError(
        "Service runtime operation Space does not match host Invocation authority.",
        {
          code: "service_runtime_operation.authority_mismatch",
          data: { field: "spaceId" },
        },
      )
    const spaceId = space.id
    const spaceSlug = space.slug
    const serviceId = nonEmptyString(operation.serviceId)
    if (!serviceId) {
      throw new Error("Service runtime operation requires serviceId.")
    }
    const source = sourceForService({
      sources: input.context.pluginRuntimeSources,
      serviceId,
    })
    if (!source) {
      throw new Error(`Runtime service "${serviceId}" is unavailable.`)
    }
    const host = input.context.pluginArtifactHost
    if (!host) {
      throw new Error("Plugin artifact host is unavailable.")
    }
    const spacePersonId = spaceTenancyUserIdFor(input.context)
    const scopeKey = serviceRuntimeScopeKey({
      scope: "space",
      personId: spacePersonId,
      spaceId,
    })
    const artifactContextEffect = input.context.users
      ? buildArtifactServiceContext({
          source,
          personId: spacePersonId,
          spaceId,
        }).pipe(
          Effect.provideService(OuterUsersRepository, input.context.users),
        )
      : buildArtifactServiceContext({
          source,
          personId: spacePersonId,
          spaceId,
        })
    const artifactContext = await runContextEffect(
      input.context,
      artifactContextEffect.pipe(
        Effect.provide(BunFileSystem.layer),
        Effect.provide(BunPath.layer),
      ),
    )
    const signalOption = input.context.hostOperationSignal
      ? { signal: input.context.hostOperationSignal }
      : undefined
    const stream = await Effect.runPromise(
      host.openProviderStream({
        source,
        scopeKey,
        target: { kind: "provider", providerId: serviceId },
        operation: "runOperation",
        serviceInput: {
          config: serviceConfig({ source, spaceSlug }),
          operation: {
            ...operation,
            spaceSlug,
          },
        },
        context: artifactContext,
      }),
      signalOption,
    )
    let result: GatewayUnknownValue = null
    await Effect.runPromise(
      stream.frames.pipe(
        Stream.mapEffect((frame) =>
          Effect.gen(function* () {
            if (frame.event === "error") {
              return yield* Effect.fail(
                new Error(frame.error?.message ?? "Service runtime failed."),
              )
            }
            const payload = asRecord(frame.payload) ?? {}
            if (frame.event === "complete") {
              result = payload.value ?? result
              return yield* Effect.void
            }
            if (payload.type !== "rpcRequest") return yield* Effect.void
            const rpcId = nonEmptyString(payload.rpcId)
            const method = nonEmptyString(payload.method)
            if (!rpcId || !method) return yield* Effect.void
            const response = yield* Effect.tryPromise({
              try: () =>
                handleServiceRuntimeRpc({
                  context: input.context,
                  method,
                  payload: payload.payload,
                  createRpcHandler: input.createRpcHandler,
                }),
              catch: (cause) =>
                new ServiceRuntimeOperationError(messageFromUnknown(cause), {
                  code: errorCodeFromUnknown(cause),
                  data: errorDataFromUnknown(cause),
                }),
            }).pipe(
              Effect.matchEffect({
                onFailure: (error) => {
                  const errorData = errorDataFromUnknown(error)
                  return host.sendStreamRpcResult({
                    source,
                    scopeKey,
                    streamId: stream.streamId,
                    rpcId,
                    ok: false,
                    error: {
                      code:
                        errorCodeFromUnknown(error) ??
                        "SERVICE_RUNTIME_RPC_ERROR",
                      message: messageFromUnknown(error),
                      ...(errorData !== undefined ? { data: errorData } : {}),
                    },
                    context: artifactContext,
                  })
                },
                onSuccess: (rpcResult) =>
                  host.sendStreamRpcResult({
                    source,
                    scopeKey,
                    streamId: stream.streamId,
                    rpcId,
                    ok: true,
                    result: rpcResult,
                    context: artifactContext,
                  }),
              }),
            )
            if (!response.ok) {
              return yield* Effect.fail(
                new ServiceRuntimeOperationError(response.error.message, {
                  code: response.error.code,
                  data: response.error.data,
                }),
              )
            }
            return yield* Effect.void
          }),
        ),
        Stream.runDrain,
      ),
      signalOption,
    )
    return serviceOperationReplyFromResult({
      requestId: operation.requestId,
      result,
    })
  } catch (error) {
    return hostOperationReply({
      requestId,
      ok: false,
      error: messageFromUnknown(error),
      details: errorDataFromUnknown(error),
    })
  }
}
