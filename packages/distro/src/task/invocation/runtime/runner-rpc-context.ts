import type { ProgramScopes } from "#outer/task/invocation/runtime/program-resource-scope"
import type { DeclaredJobHandlers } from "#outer/execution-host/declared-job-peer"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import type { HostedToolsAsked } from "#outer/execution-host/place-hosted-tools"
import type {
  PlaceCopyServices,
  TaskPlacesApi,
} from "#outer/execution-host/task-places"
import type { ModelJsonObject } from "@outer/gate/contracts/model"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { LlmEgress } from "#outer/task/invocation/runtime/llm-egress"
import type { RunnerServiceOperationBinding } from "#outer/task/invocation/runtime/runner-service-operation-binding"
import type {
  GatewayEventBusApi,
  GatewayRuntimePlan,
  GatewaySpace,
  SpaceProjectionServiceApi,
} from "@outer/gate"
import { GatewayRequestAuth, GatewayRuntimePlanContext } from "@outer/gate"
import {
  GatewayNonEmptyStringSchema,
  GatewayRecordSchema,
  type GatewayRecord,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import type { LiveAttempt } from "#outer/execution-core/live-attempt"
import type { LlmExecution } from "#outer/task/invocation/runtime/llm-execution"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type {
  RunnerHostCallableInvokeResult,
  RunnerHostMcpCalled,
} from "@outer/services/sandbox"
import type { PublishedCallable } from "@outer/services/tool"
import { Context, Effect, Option, Schema } from "effect"
import type {
  CrashedRunCalls,
  KeptRunLookup,
} from "#outer/task/invocation/runtime/runner-tool-intent"
import {
  SpaceProjectionQueryService,
  type SpaceProjectionQueryServiceApi,
} from "#outer/spaces/runtime-graph/services"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import type { RuntimePackPluginCellBrokerApi } from "#outer/runtime-packs/plugin-cell-broker"
import {
  ContextIdentityPersistenceRepository,
  type ContextIdentityPersistenceRepositoryApi,
} from "#outer/database/context-identity-repository"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import type { PluginArtifactHostApi } from "#outer/runtime/services/plugin-runtime/artifact-host"
import type { OuterSpacesRepositoryApi } from "#outer/spaces/repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  OuterUsersRepository,
  type OuterUsersRepositoryApi,
} from "#outer/users/repository"
import type {
  AttemptSchedulerServiceApi,
  TaskCallableInvocationServiceApi,
} from "#outer/task/invocation/scheduler"
import type { TaskQueryApi } from "#outer/task/queries/service"
import type { ToolProgramLifecycleRepositoryApi } from "#outer/task/invocation/tool-program-lifecycle-repository"
import {
  OuterRootRepository,
  type OuterRootRepositoryApi,
} from "#outer/roots/repository"
import type {
  PlaceMcpHost,
  McpReader,
  McpToolCaller,
} from "#outer/apps/services/mcp-service"
import type { McpCalls } from "#outer/apps/services/mcp-calls"
import type { AttemptProvisionAuthorityApi } from "#outer/task/invocation/attempt-provision-authority"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map"
import * as Crypto from "@outer/utils/crypto"

export type RunnerSpaceProjectionServices = Effect.Services<
  ReturnType<
    SpaceProjectionQueryServiceApi[keyof SpaceProjectionQueryServiceApi]
  >
>

export type RunnerSpaceProjectionBinding = {
  readonly queries: SpaceProjectionQueryServiceApi
  readonly services: Context.Context<RunnerSpaceProjectionServices>
}

export type RunnerCallableCheck =
  | { readonly kind: "allowed" }
  | { readonly kind: "outside"; readonly message: string }

export type RunnerCallableInvocationServiceApi = {
  readonly invoke: (input: {
    readonly context: DistributionRunnerRpcHandlerContext
    readonly payload: unknown
  }) => Effect.Effect<RunnerHostCallableInvokeResult, Error, Crypto.Crypto>
  readonly check: (input: {
    readonly context: DistributionRunnerRpcHandlerContext
    readonly callable: PublishedCallable
    readonly arguments: ModelJsonObject
  }) => Effect.Effect<RunnerCallableCheck, Error, Crypto.Crypto>
}

export type RunnerHostEffectBinding = {
  readonly hostCrypto: typeof Crypto.Crypto.Service
  readonly callableInvocation: RunnerCallableInvocationServiceApi
}

export const captureRunnerSpaceProjectionBinding = Effect.gen(function* () {
  const queries = yield* Effect.serviceOption(SpaceProjectionQueryService)
  if (Option.isNone(queries)) return undefined
  return {
    queries: queries.value,
    services: yield* Effect.context<RunnerSpaceProjectionServices>(),
  }
})

export function withRunnerSpaceProjection<A, E>(
  context: DistributionRunnerRpcHandlerContext,
  execute: (
    queries: SpaceProjectionQueryServiceApi,
  ) => Effect.Effect<A, E, RunnerSpaceProjectionServices>,
) {
  return Effect.gen(function* () {
    const binding = context.spaceProjectionQueries
    if (!binding) {
      return yield* Effect.fail(
        new Error("The Space projection service is unavailable."),
      )
    }
    let effect = execute(binding.queries).pipe(
      Effect.provideService(GatewayRuntimePlanContext, context.plan),
      Effect.provideService(GatewayRequestAuth, {
        auth: {
          personId: context.personId,
          tokenId: null,
          authPrincipal: "runtime",
          tokenPrefix: "rt",
        },
      }),
      Effect.provideService(OuterRootRepository, context.taskTrees),
    )
    if (context.users)
      effect = effect.pipe(
        Effect.provideService(OuterUsersRepository, context.users),
      )
    if (context.spaces)
      effect = effect.pipe(
        Effect.provideService(OuterSpacesRepository, context.spaces),
      )
    if (context.contextIdentities)
      effect = effect.pipe(
        Effect.provideService(
          ContextIdentityPersistenceRepository,
          context.contextIdentities,
        ),
      )
    return yield* effect.pipe(Effect.provide(binding.services))
  })
}

export type AuthorizedCommandLaunch = {
  readonly placeId?: string | undefined
  readonly command: string
  readonly requestTaskId?: string | undefined
}

export type DistributionRunnerRpcHandlerContext = {
  readonly serviceOperationBinding?: RunnerServiceOperationBinding
  readonly authorizedCommandLaunches?: Map<string, AuthorizedCommandLaunch>
  readonly hostEffects?: RunnerHostEffectBinding
  readonly hostOperationSignal?: AbortSignal
  readonly plan: GatewayRuntimePlan
  readonly live?: LiveAttempt
  readonly programInput?: unknown
  readonly crashedRun?: Effect.Effect<CrashedRunCalls | null, Error>
  readonly keptRun?: KeptRunLookup
  readonly rootTaskId?: string
  readonly executionCommit?: ProcessorExecutionCommit
  readonly llmExecution?: LlmExecution
  readonly programOperations?: ReadonlyArray<string>
  readonly effectiveSkillManifest?: EffectiveSkillManifest
  readonly committedPublishedCallables?: ReadonlyArray<PublishedCallable>
  readonly provisionAuthority?: AttemptProvisionAuthorityApi
  readonly executionSurfaceId?: string
  readonly executionSurfaceRuntimeManifestFingerprint?: string
  readonly toolProgramLifecycle?: ToolProgramLifecycleRepositoryApi
  readonly invokedProcessorCallableRef?: string
  readonly spaceFolderRuntime?: SpaceFolderRuntimeServiceApi
  readonly spaceRuntimeContext?: SpaceRuntimeContext
  readonly callMcpTool?: McpToolCaller
  readonly readMcp?: McpReader
  readonly placeMcp?: PlaceMcpHost
  readonly resourceReading?: boolean
  readonly commandPlanning?: boolean
  readonly jobHost?: DeclaredJobHandlers
  readonly programScopes?: ProgramScopes
  readonly programModelConnection?: () => Effect.Effect<string | undefined>
  readonly jobPhysical?: PhysicalExecutionReceipt
  readonly jobSessionKey?: string
  readonly selection?: import("#outer/task/invocation/scheduler-contracts").ExecutionSurfaceSelectionServiceApi
  readonly places?: TaskPlacesApi
  readonly placesOnly?: true
  readonly answersOnlyItsProgram?: true
  readonly placeHosted?: HostedToolsAsked
  readonly placeSetupWait?: (statement: string | null) => Effect.Effect<void>
  readonly placeCallHanded?: () => void
  readonly placeServices?: Context.Context<PlaceCopyServices>
  readonly mcpCalls?: McpCalls<RunnerHostMcpCalled>
  readonly pluginRuntimeSources?: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly taskTrees: OuterRootRepositoryApi
  readonly taskQueries?: TaskQueryApi
  readonly attemptScheduler?: AttemptSchedulerServiceApi
  readonly taskCallableInvocation?: TaskCallableInvocationServiceApi
  readonly pluginArtifactHost?: PluginArtifactHostApi
  readonly runtimePackBroker?: Pick<RuntimePackPluginCellBrokerApi, "handle">
  readonly llmEgress?: Pick<LlmEgress, "prepare">
  readonly eventBus: GatewayEventBusApi
  readonly sqliteGatewayDatabase?: SqliteGatewayDatabaseService
  readonly users?: OuterUsersRepositoryApi
  readonly spaces?: OuterSpacesRepositoryApi
  readonly contextIdentities?: ContextIdentityPersistenceRepositoryApi
  readonly personId: string
  readonly ownerPrincipal?: OwnerPrincipalRef
  readonly spaceTenancyPersonId?: string
  readonly space: GatewaySpace
  readonly spaceProjection?: SpaceProjectionServiceApi
  readonly spaceProjectionQueries?: RunnerSpaceProjectionBinding
}

export function spaceTenancyUserIdFor(
  context: Pick<
    DistributionRunnerRpcHandlerContext,
    "personId" | "spaceTenancyPersonId"
  >,
) {
  return context.spaceTenancyPersonId ?? context.personId
}

export function asRecord(
  value: GatewayUnknownValue,
): GatewayRecord | undefined {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
  )
}

export function nonEmptyString(value: GatewayUnknownValue): string | undefined {
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(GatewayNonEmptyStringSchema)(value),
  )
}
