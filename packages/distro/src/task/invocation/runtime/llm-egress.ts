import { attemptPlaceLabel } from "#outer/execution-host/task-place"
import type { RunnerHostRpcRequest } from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import {
  type FrozenProcessorHarnessEgressRoutes,
  harnessEgressRoutesForOptions,
  type LlmEgress as LlmAdmittedEgress,
  type LlmEgressRoute,
  type ModelEgressTaskCaller,
  llmRefusalMessage,
} from "@outer/services/model"
import { Deferred, Effect, Option, Schema } from "effect"
import type { Attempt } from "@outer/gate/contracts/invocation"
import type { TaskView } from "@outer/gate/contracts/task"
import { ResourceMeterService } from "@outer/services/resource-accounting"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import {
  OuterModelGraphRepository,
  type OuterModelGraphRepositoryApi,
} from "#outer/model-graph/repository"
import {
  AuthorizedModelEgressService,
  mergeModelEgressSettlements,
} from "#outer/model-egress/service"
import {
  grantIsLive,
  onGrantLivenessChange,
} from "#outer/execution-core/record"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import {
  launchedModelGraphConnection,
  modelGraphRouteCredentialProviderId,
} from "#outer/model-egress/model-graph-account"
import type {
  ChosenProviderConnection,
  ProviderCredentialCatalogApi,
} from "#outer/credentials/provider-credential-catalog"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import {
  attemptHarnessEgressRoutesForExecution,
  harnessEgressCredentialConnection,
  processorModelEgressCaller,
  processorUsesModelGraphEgress,
  type SelectedHarnessEgressRoute,
  selectHarnessEgressRoute,
} from "#outer/model-egress/harness-egress-routes"
import {
  type AuthorizedModelEgressBudgetState,
  type AuthorizedModelEgressSession,
  createAuthorizedModelEgressBudgetState,
  type ModelEgressResponseObserver,
} from "#outer/model-egress/session"
import {
  modelCallsHeldUntilStopped,
  type RunnerHostRpcStreamEmitter,
} from "#outer/task/invocation/runtime/place-runner-service"
import {
  LlmAdmissionRefused,
  modelDenied,
} from "#outer/task/invocation/runtime/runner-llm-rpc"
import type { SandboxProcessorExecution } from "#outer/task/invocation/runtime/sandbox-processor-execution"

type LlmEgressOpen = (input: {
  readonly caller: ModelEgressTaskCaller
  readonly modelId: string
  readonly selectedRoute: LlmEgressRoute
  readonly connection: ChosenProviderConnection | undefined
  readonly harness?: {
    readonly frozen: FrozenProcessorHarnessEgressRoutes
  }
}) => AuthorizedModelEgressSession

type LlmTransportRequest = Pick<RunnerHostRpcRequest, "method" | "payload">

const LlmTransportTagSchema = Schema.Struct({
  llm: Schema.Struct({
    harness: Schema.NonEmptyString,
    model: Schema.NonEmptyString,
  }),
})
const decodeLlmTransportTag = Schema.decodeUnknownOption(LlmTransportTagSchema)
const StreamPayloadSchema = Schema.Struct({ streamId: Schema.NonEmptyString })
const decodeStreamPayload = Schema.decodeUnknownOption(StreamPayloadSchema)
const StreamEventSchema = Schema.Struct({
  streamId: Schema.NonEmptyString,
  type: Schema.optional(Schema.String),
})
const decodeStreamEvent = Schema.decodeUnknownOption(StreamEventSchema)

function unreachable(message: string) {
  return new LlmAdmissionRefused({
    code: "llm_executor_unreachable",
    message: llmRefusalMessage("llm_executor_unreachable", message),
  })
}

function sessionKey(harness: string, model: string) {
  return JSON.stringify([harness, model])
}

export function makeLlmEgress(input: {
  readonly harnesses: ReadonlyArray<SandboxProcessorExecution>
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly catalogRoute: (input: {
    readonly harness: string
    readonly model: string
  }) => LlmEgressRoute | undefined
  readonly personId: string
  readonly agentId?: string | undefined
  readonly credentials: ProviderCredentialCatalogApi
  readonly modelGraph: Pick<OuterModelGraphRepositoryApi, "getActiveGraph">
  readonly place: Effect.Effect<
    { readonly spaceId: string; readonly placeId: string } | undefined
  >
  readonly identity: Parameters<
    typeof processorModelEgressCaller
  >[0]["identity"]
  readonly open: LlmEgressOpen
}) {
  const accounts = new Map<string, SelectedHarnessEgressRoute>()
  const sessions = new Map<string, AuthorizedModelEgressSession>()
  const connections = new Map<string, ChosenProviderConnection>()
  const inFlightSessions = new Map<
    string,
    Deferred.Deferred<AuthorizedModelEgressSession, LlmAdmissionRefused>
  >()
  const streams = new Map<string, AuthorizedModelEgressSession>()

  const account = (
    harness: string,
    frozen: FrozenProcessorHarnessEgressRoutes,
  ) =>
    Effect.gen(function* () {
      const kept = accounts.get(harness)
      if (kept !== undefined) return kept
      const selected = yield* selectHarnessEgressRoute({
        processorId: harness,
        frozen,
        personId: input.personId,
        actingPersonId: input.identity.personId,
        credentials: input.credentials,
        agentId: input.agentId,
        spaceId: input.identity.spaceId,
      }).pipe(Effect.mapError((cause) => unreachable(cause.message)))
      accounts.set(harness, selected)
      return selected
    })

  const graphConnection = (processorId: string, route: LlmEgressRoute) =>
    Effect.gen(function* () {
      const credentialProviderId = modelGraphRouteCredentialProviderId({
        graph: yield* input.modelGraph
          .getActiveGraph()
          .pipe(Effect.mapError(modelDenied)),
        route,
      })
      if (!credentialProviderId) return undefined
      return Option.getOrUndefined(
        yield* launchedModelGraphConnection({
          processorId,
          credentialProviderId,
          route,
          personId: input.personId,
          agentId: input.agentId,
          credentials: input.credentials,
        }).pipe(Effect.mapError(modelDenied)),
      )
    })

  const prepare = (call: {
    readonly accountId?: string | undefined
    readonly harness: string
    readonly model: string
  }): Effect.Effect<LlmAdmittedEgress | null, LlmAdmissionRefused> =>
    Effect.gen(function* () {
      const execution = input.harnesses.find(
        (candidate) => candidate.processorId === call.harness,
      )
      if (execution === undefined)
        return yield* unreachable(
          `This Attempt was not prepared to reach ${call.harness}.`,
        )
      const declared = yield* attemptHarnessEgressRoutesForExecution({
        sources: input.sources,
        processorId: call.harness,
        harnessId: execution.harnessId,
        executorClass: execution.executorClass,
      }).pipe(Effect.mapError((cause) => unreachable(cause.message)))
      const frozen =
        declared === undefined
          ? undefined
          : harnessEgressRoutesForOptions({
              frozen: declared,
              options: execution.harnessSettings?.options,
            })
      const modelGraph =
        frozen === undefined &&
        processorUsesModelGraphEgress({
          sources: input.sources,
          processorId: call.harness,
        })
      const caller = yield* processorModelEgressCaller({
        executorClass: execution.executorClass,
        harnessRouteSelected: frozen !== undefined,
        modelGraphRouteSelected: modelGraph,
        place:
          execution.executorClass === "unconfined"
            ? yield* input.place
            : undefined,
        identity: input.identity,
      }).pipe(Effect.mapError((cause) => unreachable(cause.message)))
      if (caller === undefined) {
        if (call.accountId !== undefined)
          return yield* unreachable(
            "This harness cannot verify a selected account.",
          )
        return null
      }
      const selected =
        frozen === undefined ? undefined : yield* account(call.harness, frozen)
      const route = selected?.routeRef ?? input.catalogRoute(call)
      if (route === undefined)
        return yield* unreachable(
          `${call.model} on ${call.harness} has no model route this Attempt can open.`,
        )
      const key = sessionKey(call.harness, call.model)
      const connection =
        selected === undefined
          ? yield* graphConnection(call.harness, route)
          : harnessEgressCredentialConnection(selected)
      if (
        call.accountId !== undefined &&
        connection?.connectionId !== call.accountId
      )
        return yield* modelDenied()
      if (!sessions.has(key)) {
        const existingFlight = inFlightSessions.get(key)
        if (existingFlight !== undefined) {
          yield* Deferred.await(existingFlight)
        } else {
          const flight = yield* Deferred.make<
            AuthorizedModelEgressSession,
            LlmAdmissionRefused
          >()
          inFlightSessions.set(key, flight)
          const preparedSession = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const session = input.open({
                caller,
                modelId: call.model,
                selectedRoute: route,
                connection,
                ...(frozen === undefined ? {} : { harness: { frozen } }),
              })
              const result = yield* Effect.result(
                restore(
                  session
                    .prepare()
                    .pipe(
                      Effect.mapError((cause) => unreachable(cause.message)),
                    ),
                ),
              )
              if (inFlightSessions.get(key) === flight) {
                inFlightSessions.delete(key)
              }
              if (result._tag === "Failure") {
                yield* session.closeAll().pipe(Effect.ignore)
                yield* Deferred.fail(flight, result.failure)
                return yield* Effect.fail(result.failure)
              }
              if (connection) connections.set(key, connection)
              sessions.set(key, session)
              yield* Deferred.succeed(flight, session)
              return session
            }).pipe(
              Effect.onInterrupt(() =>
                Effect.suspend(() => {
                  if (inFlightSessions.get(key) === flight) {
                    inFlightSessions.delete(key)
                  }
                  return Deferred.fail(
                    flight,
                    unreachable(
                      `${call.model} on ${call.harness} model route preparation was interrupted.`,
                    ),
                  ).pipe(Effect.ignore)
                }),
              ),
            ),
          )
          void preparedSession
        }
      }
      const confirmed = connections.get(key)
      if (
        confirmed?.connectionId !== connection?.connectionId ||
        confirmed?.providerId !== connection?.providerId
      )
        return yield* modelDenied()
      return {
        kind: selected === undefined ? "model_graph" : "harness_route",
        route,
      } satisfies LlmAdmittedEgress
    })

  const sessionFor = (
    request: LlmTransportRequest,
  ): Option.Option<AuthorizedModelEgressSession> => {
    if (request.method === "host.model_transport.open")
      return Option.flatMap(decodeLlmTransportTag(request.payload), (tag) =>
        Option.fromNullishOr(
          sessions.get(sessionKey(tag.llm.harness, tag.llm.model)),
        ),
      )
    return Option.flatMap(decodeStreamPayload(request.payload), (payload) =>
      Option.fromNullishOr(streams.get(payload.streamId)),
    )
  }

  const tagged = (request: LlmTransportRequest) =>
    request.method === "host.model_transport.open" &&
    Option.isSome(decodeLlmTransportTag(request.payload))

  return {
    prepare,
    claims: (request: LlmTransportRequest) =>
      tagged(request) || Option.isSome(sessionFor(request)),
    handle: (
      request: LlmTransportRequest,
      stream: RunnerHostRpcStreamEmitter,
    ): ReturnType<AuthorizedModelEgressSession["handle"]> =>
      Option.match(sessionFor(request), {
        onNone: () =>
          Effect.fail(
            runnerProtocolError({
              code: "host_rpc_failed",
              message:
                "This model transport names an llm() executor the host has not admitted for the Attempt.",
              fatal: false,
              retryable: false,
            }),
          ),
        onSome: (session) =>
          session
            .handle(request, {
              emit: (event) =>
                Effect.sync(() => {
                  const decoded = decodeStreamEvent(event)
                  if (Option.isSome(decoded)) {
                    if (
                      decoded.value.type === "closed" ||
                      decoded.value.type === "failed"
                    ) {
                      streams.delete(decoded.value.streamId)
                    } else {
                      streams.set(decoded.value.streamId, session)
                    }
                  }
                }).pipe(Effect.andThen(stream.emit(event))),
            })
            .pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (request.method !== "host.model_transport.close") return
                  const decoded = decodeStreamPayload(request.payload)
                  if (Option.isSome(decoded)) {
                    streams.delete(decoded.value.streamId)
                  }
                }),
              ),
            ),
      }),
    settle: Effect.suspend(() =>
      Effect.forEach([...sessions.values()], (session) => session.settle()),
    ).pipe(
      Effect.map((settled) =>
        settled.length === 0 ? undefined : mergeModelEgressSettlements(settled),
      ),
    ),
    closeAll: Effect.suspend(() =>
      Effect.forEach([...sessions.values()], (session) => session.closeAll()),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          streams.clear()
        }),
      ),
      Effect.asVoid,
    ),
  }
}

export type LlmEgress = ReturnType<typeof makeLlmEgress>

export function attemptLlmEgress(input: {
  readonly task: TaskView
  readonly turn: {
    readonly attemptId: string
    readonly grantId: string
    readonly subleaseId: string
  }
  readonly attemptGrant?: Attempt["execution"]["attemptGrant"]
  readonly harnesses: ReadonlyArray<SandboxProcessorExecution>
  readonly runtime: Pick<
    SpaceRuntimeContext,
    "pluginRuntimeSources" | "internalModelCatalog"
  >
  readonly threadId: string | undefined
  readonly budgetState?: AuthorizedModelEgressBudgetState
  readonly agentId?: string | undefined
  readonly responseObserver?: ModelEgressResponseObserver
}) {
  return Effect.gen(function* () {
    const credentials = yield* Effect.serviceOption(ProviderCredentialCatalog)
    const modelGraph = yield* Effect.serviceOption(OuterModelGraphRepository)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const authorized = yield* Effect.serviceOption(AuthorizedModelEgressService)
    const meter = yield* Effect.serviceOption(ResourceMeterService)
    if (
      input.harnesses.length === 0 ||
      Option.isNone(credentials) ||
      Option.isNone(modelGraph) ||
      Option.isNone(database) ||
      Option.isNone(authorized)
    )
      return undefined
    const task = input.task
    const attempt = input.turn
    const budgetState =
      input.budgetState ?? createAuthorizedModelEgressBudgetState()
    const place = yield* Effect.cached(
      attemptPlaceLabel({
        taskId: task.taskId,
        attemptId: attempt.attemptId,
      }).pipe(Effect.provide(yield* Effect.context())),
    )
    const currentness = () =>
      grantIsLive(attempt.attemptId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database.value),
      )
    return makeLlmEgress({
      harnesses: input.harnesses,
      sources: input.runtime.pluginRuntimeSources,
      catalogRoute: ({ harness, model }) =>
        input.runtime.internalModelCatalog.executionModels.find(
          (entry) =>
            entry.processorId === harness &&
            (entry.modelId ?? entry.nativeModelId) === model,
        )?.modelRouteRef,
      personId: yield* credentials.value.connectionPerson({
        spaceId: task.identity.spaceId,
        actingPersonId: task.identity.personId,
      }),
      credentials: credentials.value,
      modelGraph: modelGraph.value,
      agentId: input.agentId,
      place,
      identity: {
        personId: task.identity.personId,
        spaceId: task.identity.spaceId,
        taskId: task.taskId,
        attemptId: attempt.attemptId,
        resourceGrantId: attempt.grantId,
        subleaseId: attempt.subleaseId,
        fencingToken: attempt.subleaseId,
      },
      open: (call) =>
        authorized.value.open({
          harnessEgressRoutes: call.harness?.frozen,
          credentialConnection: call.connection,
          fixedConnection: call.connection !== undefined,
          threadId: input.threadId,
          rootId: task.rootRef.taskId,
          caller: call.caller,
          attemptGrant: input.attemptGrant,
          modelId: call.modelId,
          selectedRoute: call.selectedRoute,
          modelGraph: modelGraph.value,
          requireDurableSettlement: true,
          budgetState,
          resourceMeter: Option.getOrUndefined(meter),
          fence: {
            current: () =>
              modelCallsHeldUntilStopped(attempt.attemptId).pipe(
                Effect.andThen(currentness()),
              ),
            changes: (wake) => onGrantLivenessChange(database.value, wake),
          },
          isSettlementFenceCurrent: currentness,
          responseObserver: input.responseObserver,
        }),
    })
  })
}
