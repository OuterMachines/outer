import type { AttemptExecutionEnvelope } from "@outer/gate/contracts/invocation-address"
import {
  decodeRunnerSessionInput,
  decodeRunnerTransportPolicy,
  DEFAULT_RUNNER_TRANSPORT_POLICY,
  INVOCATION_RUNTIME_PROTOCOL_VERSION,
  type RunnerError,
  type RunnerSessionInput,
  type RunnerAttemptInput,
  decodeRunnerSessionConfiguration,
  type RunnerSessionConfiguration,
  type RunnerTransportPolicy,
  type RunnerWorkspaceRoot,
} from "@outer/invocation-runtime-protocol"
import { Effect, Option, Predicate, Schema } from "effect"
import { Path } from "effect/Path"
import { PublishedCallableSchema } from "#services/tool/protocol"
import type {
  SandboxModelProviderMetadata,
  SandboxRunInput,
} from "#services/sandbox/protocol"
import {
  runnerDirectoriesFromSessionInput,
  workspaceRootsFromRunnerDirectories,
} from "#services/sandbox/runner-workspace-projection"

export type PrepareRunnerSessionInputOptions = {
  readonly attempt: PrepareRunnerAttemptInput
  readonly runInput: SandboxRunInput
  readonly transportPolicy?: RunnerTransportPolicy
}

export type PrepareRunnerAttemptInput = {
  readonly taskId: string
  readonly attemptId: string
  readonly runtimeInventoryRevision: SandboxRunInput["runtimeInventoryRevision"]
  readonly execution: AttemptExecutionEnvelope
  readonly deadlineAt: string | null
  readonly runtimePackBinding: NonNullable<
    SandboxRunInput["runtimePackBinding"]
  >
  readonly createdAt?: string
  readonly authorityRefs?: ReadonlyArray<string>
  readonly evidenceRefs?: ReadonlyArray<string>
}

export const RUNNER_AUTH_MATERIALIZATION_TTL_MS = 15 * 60 * 1_000

export function runnerAuthMaterializationExpiresAt(input?: {
  readonly createdAt?: string
  readonly nowMs?: number
}): string {
  const createdAtMs = input?.createdAt
    ? Date.parse(input.createdAt)
    : Number.NaN
  const baseMs = Number.isFinite(createdAtMs)
    ? createdAtMs
    : (input?.nowMs ?? Date.now())
  return new Date(baseMs + RUNNER_AUTH_MATERIALIZATION_TTL_MS).toISOString()
}

export function usesRemoteSecretMaterialization(
  input:
    | {
        readonly remoteSecretMaterialization?: SandboxRunInput["remoteSecretMaterialization"]
      }
    | undefined
    | null,
): boolean {
  return input?.remoteSecretMaterialization?.mode === "secret-wire"
}

function isProviderAuthFileMaterialization(
  reference: RunnerSessionInput["authMaterialization"][number],
): boolean {
  return reference.kind === "provider-auth" && Boolean(reference.filePath)
}

export function remoteProviderAuthMaterializationViolation(input: {
  readonly runInput: SandboxRunInput
  readonly authMaterialization: RunnerSessionInput["authMaterialization"]
}): RunnerError | undefined {
  if (!usesRemoteSecretMaterialization(input.runInput)) return undefined
  const providerAuthRefs = input.authMaterialization.filter(
    isProviderAuthFileMaterialization,
  )
  if (providerAuthRefs.length === 0) return undefined
  return runnerError({
    code: "invalid_session_input",
    message:
      "Remote secret-wire runs must not include provider-auth file materialization.",
    fatal: true,
    retryable: false,
    details: {
      materializationIds: providerAuthRefs.map((reference) => reference.id),
    },
  })
}

function runnerAuthMaterializationReferences(input: {
  readonly runInput: SandboxRunInput
  readonly createdAt: string | undefined
  readonly path: {
    join: (...paths: ReadonlyArray<string>) => string
  }
}): RunnerSessionInput["authMaterialization"] {
  if (usesRemoteSecretMaterialization(input.runInput)) return []
  return input.runInput.runnerDirectories?.sharedAuthDir
    ? [
        {
          id: "provider-auth-profiles",
          kind: "provider-auth" as const,
          filePath: input.path.join(
            input.runInput.runnerDirectories.sharedAuthDir,
            "auth.json",
          ),
          expiresAt: runnerAuthMaterializationExpiresAt({
            createdAt: input.createdAt,
          }),
        },
      ]
    : []
}

function runnerDirectoriesForSessionInput(
  input: SandboxRunInput,
): SandboxRunInput["runnerDirectories"] {
  if (!usesRemoteSecretMaterialization(input) || !input.runnerDirectories) {
    return input.runnerDirectories
  }
  const { sharedAuthDir: _sharedAuthDir, ...runnerDirectories } =
    input.runnerDirectories
  return runnerDirectories
}

function runnerError(input: RunnerError): RunnerError {
  return input
}

function messageFromUnknown(cause: unknown) {
  if (cause instanceof Error && cause.message.trim()) return cause.message
  if (Predicate.isString(cause)) return cause
  const record = Option.getOrUndefined(
    Schema.decodeUnknownOption(
      Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Unknown]),
      ),
    )(cause),
  )
  if (record) {
    if (Predicate.isString(record.message) && record.message.trim()) {
      return record.message.trim()
    }
    try {
      const text = JSON.stringify(cause)
      if (text && text !== "{}") return text
    } catch {
      // Fall back to String below.
    }
  }
  const fallback = String(cause)
  return fallback === "[object Object]" ? "Unknown object error" : fallback
}

function nonEmpty(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function requiredNonEmpty(
  value: string | undefined | null,
  label: string,
): string {
  const trimmed = nonEmpty(value)
  if (!trimmed) {
    throw new Error(`RunnerSessionInput requires ${label}.`)
  }
  return trimmed
}

function sameRefs(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return (
    left.length === right.length &&
    left.every((ref, index) => ref === right[index])
  )
}

export function runnerAttemptContextFromSandboxRunInput(
  input: SandboxRunInput,
): PrepareRunnerAttemptInput {
  const issued = input.attemptExecution
  if (!issued) {
    throw new Error(
      "RunnerSessionInput requires a host-issued invocation execution envelope.",
    )
  }
  const { deadlineFromTaskTimeLimit: _gatewayMark, ...attemptGrant } =
    issued.attemptGrant
  const execution: AttemptExecutionEnvelope = { ...issued, attemptGrant }
  const taskId = execution.taskRef.taskId
  const attemptId = execution.attemptRef.attemptId
  const deadlineAt =
    input.attemptDeadlineAt === null
      ? null
      : requiredNonEmpty(input.attemptDeadlineAt, "attemptDeadlineAt")
  const runtimePackBinding = input.runtimePackBinding
  if (!runtimePackBinding) {
    throw new Error("RunnerSessionInput requires runtimePackBinding.")
  }
  if (deadlineAt !== execution.deadlineAt) {
    throw new Error(
      "RunnerSessionInput deadline must match its host-issued invocation execution envelope.",
    )
  }
  if (
    input.authorityRefs !== undefined &&
    !sameRefs(input.authorityRefs, execution.authorityRefs)
  ) {
    throw new Error(
      "RunnerSessionInput authorityRefs must match its host-issued invocation execution envelope.",
    )
  }
  const mismatchedIdentity = [
    ["taskId", input.taskId, taskId],
    ["attemptId", input.attemptId ?? input.runId, attemptId],
    ["attemptId", input.attemptId, attemptId],
  ].find(([, received, expected]) =>
    received === undefined ? false : nonEmpty(received) !== expected,
  )
  if (mismatchedIdentity) {
    throw new Error(
      `RunnerSessionInput ${mismatchedIdentity[0]} does not match its invocation execution envelope.`,
    )
  }
  const attempt: PrepareRunnerAttemptInput = {
    taskId,
    attemptId,
    execution,
    deadlineAt,
    runtimePackBinding,
    runtimeInventoryRevision: input.runtimeInventoryRevision,
    authorityRefs: execution.authorityRefs,
    evidenceRefs: input.evidenceRefs ?? [],
  }
  if (nonEmpty(input.attemptCreatedAt)) {
    Object.assign(attempt, {
      createdAt: requiredNonEmpty(input.attemptCreatedAt, "createdAt"),
    })
  }
  return attempt
}

function attemptInput(input: {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly runtimeInventoryRevision: SandboxRunInput["runtimeInventoryRevision"]
  readonly attempt: PrepareRunnerAttemptInput
}): RunnerAttemptInput {
  const attempt: RunnerAttemptInput = {
    taskId: input.attempt.taskId,
    attemptId: input.attempt.attemptId,
    runtimeInventoryRevision: input.runtimeInventoryRevision,
    execution: input.attempt.execution,
    deadlineAt: input.attempt.deadlineAt,
    runtimePackBinding: input.attempt.runtimePackBinding,
    spaceId: input.spaceId,
    spaceSlug: input.spaceSlug,
    evidenceRefs: [...(input.attempt.evidenceRefs ?? [])],
  }
  if (input.attempt.createdAt)
    Object.assign(attempt, { createdAt: input.attempt.createdAt })
  return attempt
}

function workspaceRoot(
  init: Pick<RunnerSessionInput, "workspaceRoots">,
  id: string,
): RunnerWorkspaceRoot | undefined {
  return init.workspaceRoots.find((root) => root.id === id)
}

type RunnerRunFields = Omit<
  RunnerSessionConfiguration,
  "session" | "prompt" | "reasoning" | "speed" | "threadPrompt"
>

export function sandboxRunInputFromRunnerSessionInput(
  init: RunnerSessionInput,
): SandboxRunInput {
  // SAFETY: decodeRunnerSessionInput has already validated this protocol value;
  // this inverse adapter restores the structurally compatible SandboxRunInput
  // aliases used by the host without changing any runtime representation.
  return {
    ...sandboxRunInputFromRunFields(init, init.attempt.taskId),
    runtimeInventoryRevision: init.attempt.runtimeInventoryRevision,
    attemptExecution: init.attempt.execution,
    attemptDeadlineAt: init.attempt.deadlineAt,
    runtimePackBinding: init.attempt.runtimePackBinding,
    runId: init.attempt.attemptId,
    attemptId: init.attempt.attemptId,
    taskId: init.attempt.taskId,
    attemptCreatedAt: init.attempt.createdAt,
    authorityRefs: [...init.attempt.execution.authorityRefs],
    evidenceRefs: [...init.attempt.evidenceRefs],
    prompt: "",
    threadPrompt: init.threadPrompt as SandboxRunInput["threadPrompt"],
    spaceId: init.attempt.spaceId,
    spaceSlug: init.attempt.spaceSlug,
  }
}

export function sandboxRunInputFromSessionConfiguration(
  configuration: RunnerSessionConfiguration,
): SandboxRunInput {
  // SAFETY: decodeRunnerSessionConfiguration has already validated this
  // protocol value; the thread prompt record keeps its runtime representation.
  return {
    ...sandboxRunInputFromRunFields(
      configuration,
      configuration.session.taskId,
    ),
    runtimeInventoryRevision: configuration.session.runtimeInventoryRevision,
    runtimePackBinding: configuration.session.runtimePackBinding,
    taskId: configuration.session.taskId,
    prompt: "",
    threadPrompt: configuration.threadPrompt as SandboxRunInput["threadPrompt"],
    spaceId: configuration.session.spaceId,
    spaceSlug: configuration.session.spaceSlug,
  }
}

type RunnerCapabilities = RunnerRunFields["capabilities"]

function sandboxModelProviderMetadata(
  metadata: NonNullable<RunnerCapabilities["modelProviderMetadata"]>[number],
): SandboxModelProviderMetadata {
  const { input, speedTiers, ...descriptor } = metadata
  const sandboxMetadata: SandboxModelProviderMetadata = { ...descriptor }
  if (input !== undefined) sandboxMetadata.input = [...input]
  if (speedTiers !== undefined) sandboxMetadata.speedTiers = [...speedTiers]
  return sandboxMetadata
}

function sandboxMcpPromptDefinition(
  definition: NonNullable<RunnerCapabilities["mcpPromptDefinitions"]>[number],
) {
  const { arguments: promptArguments, ...prompt } = definition
  return promptArguments === undefined
    ? prompt
    : { ...prompt, arguments: [...promptArguments] }
}

const isPublishedCallables = Schema.is(
  Schema.mutable(Schema.Array(PublishedCallableSchema)),
)

function publishedCallablesOf(
  capabilities: RunnerCapabilities,
): SandboxRunInput["publishedCallables"] {
  const callables = capabilities.publishedCallables
  if (callables === undefined || isPublishedCallables(callables))
    return callables
  throw new Error(
    "RunnerSessionInput published callables must be Outer tool callables.",
  )
}

function sandboxRunInputFromRunFields(
  init: RunnerRunFields,
  taskId: string,
): Omit<
  SandboxRunInput,
  "prompt" | "spaceId" | "spaceSlug" | "runtimeInventoryRevision"
> {
  const lineage = init.lineage
  const policy = init.policy
  const materializedMounts = init.materializedMounts
  const capabilities = init.capabilities
  const runnerDirectories = runnerDirectoriesFromSessionInput(init)
  const homeRoot = workspaceRoot(init, "home")
  return {
    folderExecutionDirectory: init.folderExecutionDirectory,
    placeFolderExecutionDirectory: init.placeFolderExecutionDirectory,
    threadId: taskId,
    processorSessionId: lineage?.processorSessionId,
    chatJid: lineage?.chatJid ?? taskId,
    hostHomeDirectory: homeRoot?.hostPath,
    sandboxHomeDirectory: homeRoot?.placePath,
    externalMounts: materializedMounts?.externalMounts?.slice(),
    mountedPaths: materializedMounts?.sandboxMountedPaths?.slice(),
    temporaryAdditionalMounts:
      materializedMounts?.temporaryAdditionalMounts?.slice(),
    providerMounts: materializedMounts?.providerMounts?.slice(),
    pluginMounts: materializedMounts?.pluginMounts?.slice(),
    resolvedProviderMounts: materializedMounts?.resolvedProviderMounts?.slice(),
    processorToolBoundary: policy?.processorToolBoundary,
    harnessApproval: policy?.harnessApproval,
    harnessEnvironment: policy?.harnessEnvironment,
    folderInstructionsMaxBytes: policy?.folderInstructionsMaxBytes,
    allowedToolIds: policy?.allowedToolIds?.slice(),
    activeProcessorToolConfiguration: policy?.activeProcessorToolConfiguration,
    modelProviderMetadata: capabilities?.modelProviderMetadata?.map(
      sandboxModelProviderMetadata,
    ),
    effectiveSkillManifest: capabilities.effectiveSkillManifest,
    runScopedSkills: capabilities?.runScopedSkills?.slice(),
    executionSurfaceExecution: capabilities?.executionSurfaceExecution,
    programOperations: capabilities?.programOperations,
    programShell: capabilities?.programShell,
    programPlace: capabilities?.programPlace,
    modelEndpointPort: capabilities?.modelEndpointPort,
    localHttpPorts: capabilities?.localHttpPorts,
    hostLocalHttpPorts: capabilities?.hostLocalHttpPorts,
    attemptApi: capabilities?.attemptApi,
    attemptApiClient: capabilities?.attemptApiClient,
    runnerEgress: capabilities?.runnerEgress,
    sessionEnvironment: capabilities?.sessionEnvironment,
    mcpToolDefinitions: capabilities?.mcpToolDefinitions?.slice(),
    mcpResourceDefinitions: capabilities?.mcpResourceDefinitions?.slice(),
    mcpPromptDefinitions: capabilities?.mcpPromptDefinitions?.map(
      sandboxMcpPromptDefinition,
    ),
    workspaceIsolation: lineage?.workspaceIsolation,
    activeProviders: lineage?.activeProviders?.slice(),
    providerExecutions: capabilities?.providerExecutions?.slice(),
    mcpServerExecutions: capabilities?.mcpServerExecutions?.map(
      (execution) => ({
        ...execution,
        arguments: [...execution.arguments],
        environment: { ...execution.environment },
      }),
    ),
    publishedCallables: publishedCallablesOf(capabilities),
    processorExecution: capabilities?.processorExecution,
    llmHarnesses: capabilities?.llmHarnesses?.slice(),
    runnerDirectories,
  }
}

function runFieldsOf(input: {
  readonly runInput: SandboxRunInput
  readonly transportPolicy?: RunnerTransportPolicy
  readonly createdAt?: string
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const authMaterialization = runnerAuthMaterializationReferences({
      runInput: input.runInput,
      createdAt: input.createdAt,
      path,
    })
    const authViolation = remoteProviderAuthMaterializationViolation({
      runInput: input.runInput,
      authMaterialization,
    })
    if (authViolation) return yield* Effect.fail(authViolation)
    const runnerDirectories = runnerDirectoriesForSessionInput(input.runInput)
    return {
      protocolVersion: INVOCATION_RUNTIME_PROTOCOL_VERSION,
      workspaceRoots: workspaceRootsFromRunnerDirectories(runnerDirectories, {
        hostPath: input.runInput.hostHomeDirectory,
        placePath: input.runInput.sandboxHomeDirectory,
      }),
      folderExecutionDirectory: input.runInput.folderExecutionDirectory,
      placeFolderExecutionDirectory:
        input.runInput.placeFolderExecutionDirectory,
      authMaterialization,
      heartbeat: {
        intervalMs: 1_000,
        timeoutMs: 30_000,
        stillWorking: {
          intervalMs: 5_000,
          timeoutMs: 60_000,
        },
      },
      transportPolicy: decodeRunnerTransportPolicy(
        input.transportPolicy ?? DEFAULT_RUNNER_TRANSPORT_POLICY,
      ),
      runnerDirectories,
      lineage: {
        processorSessionId: input.runInput.processorSessionId,
        chatJid: input.runInput.chatJid,
        workspaceIsolation: input.runInput.workspaceIsolation,
        activeProviders: input.runInput.activeProviders,
      },
      policy: {
        processorToolBoundary: input.runInput.processorToolBoundary,
        harnessApproval: input.runInput.harnessApproval,
        harnessEnvironment: input.runInput.harnessEnvironment,
        folderInstructionsMaxBytes: input.runInput.folderInstructionsMaxBytes,
        allowedToolIds: input.runInput.allowedToolIds,
        activeProcessorToolConfiguration:
          input.runInput.activeProcessorToolConfiguration,
      },
      materializedMounts: {
        externalMounts: input.runInput.externalMounts,
        sandboxMountedPaths: input.runInput.mountedPaths,
        temporaryAdditionalMounts: input.runInput.temporaryAdditionalMounts,
        providerMounts: input.runInput.providerMounts,
        pluginMounts: input.runInput.pluginMounts,
        resolvedProviderMounts: input.runInput.resolvedProviderMounts,
      },
      capabilities: {
        effectiveSkillManifest: input.runInput.effectiveSkillManifest,
        modelProviderMetadata: input.runInput.modelProviderMetadata,
        runScopedSkills: input.runInput.runScopedSkills,
        executionSurfaceExecution: input.runInput.executionSurfaceExecution,
        programOperations: input.runInput.programOperations,
        programShell: input.runInput.programShell,
        programPlace: input.runInput.programPlace,
        modelEndpointPort: input.runInput.modelEndpointPort,
        localHttpPorts: input.runInput.localHttpPorts,
        hostLocalHttpPorts: input.runInput.hostLocalHttpPorts,
        attemptApi: input.runInput.attemptApi,
        attemptApiClient: input.runInput.attemptApiClient,
        runnerEgress: input.runInput.runnerEgress,
        sessionEnvironment: input.runInput.sessionEnvironment,
        mcpToolDefinitions: input.runInput.mcpToolDefinitions,
        mcpResourceDefinitions: input.runInput.mcpResourceDefinitions,
        mcpPromptDefinitions: input.runInput.mcpPromptDefinitions,
        providerExecutions: input.runInput.providerExecutions,
        mcpServerExecutions: input.runInput.mcpServerExecutions,
        publishedCallables: input.runInput.publishedCallables,
        processorExecution: input.runInput.processorExecution,
        llmHarnesses: input.runInput.llmHarnesses,
      },
    }
  })
}

function invalidSessionInput(cause: unknown) {
  return runnerError({
    code: "invalid_session_input",
    message: messageFromUnknown(cause),
    fatal: true,
    retryable: false,
  })
}

export function buildRunnerSessionInput(
  input: PrepareRunnerSessionInputOptions,
): Effect.Effect<RunnerSessionInput, RunnerError, Path> {
  return Effect.gen(function* () {
    const fields = yield* runFieldsOf({
      ...input,
      createdAt: input.attempt.createdAt,
    })
    return yield* Effect.try({
      try: () =>
        decodeRunnerSessionInput({
          ...fields,
          attempt: attemptInput({
            spaceId: input.runInput.spaceId,
            spaceSlug: input.runInput.spaceSlug,
            runtimeInventoryRevision: input.runInput.runtimeInventoryRevision,
            attempt: input.attempt,
          }),
          threadPrompt: input.runInput.threadPrompt,
        }),
      catch: invalidSessionInput,
    })
  })
}

export type BuildRunnerSessionConfigurationOptions = {
  readonly session: {
    readonly taskId: string
    readonly title: string
    readonly callName?: string
    readonly callVoice?: string
  }
  readonly runInput: SandboxRunInput
  readonly prompt: RunnerSessionConfiguration["prompt"]
  readonly reasoning: RunnerSessionConfiguration["reasoning"]
  readonly speed: RunnerSessionConfiguration["speed"]
  readonly transportPolicy?: RunnerTransportPolicy
}

export function buildRunnerSessionConfiguration(
  input: BuildRunnerSessionConfigurationOptions,
): Effect.Effect<RunnerSessionConfiguration, RunnerError, Path> {
  return Effect.gen(function* () {
    const fields = yield* runFieldsOf(input)
    const runtimePackBinding = input.runInput.runtimePackBinding
    if (runtimePackBinding === undefined)
      return yield* Effect.fail(
        invalidSessionInput(
          new Error("An executor session requires its runtime-pack binding."),
        ),
      )
    return yield* Effect.try({
      try: () =>
        decodeRunnerSessionConfiguration({
          ...fields,
          session: {
            taskId: input.session.taskId,
            title: input.session.title,
            spaceId: input.runInput.spaceId,
            spaceSlug: input.runInput.spaceSlug,
            runtimeInventoryRevision: input.runInput.runtimeInventoryRevision,
            runtimePackBinding,
            callName: input.session.callName,
            callVoice: input.session.callVoice,
          },
          prompt: input.prompt,
          reasoning: input.reasoning,
          speed: input.speed,
          ...(input.runInput.threadPrompt === undefined
            ? {}
            : { threadPrompt: input.runInput.threadPrompt }),
        }),
      catch: invalidSessionInput,
    })
  })
}
