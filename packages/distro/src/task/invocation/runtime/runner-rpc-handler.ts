import {
  selectProgramAccount,
  recheckProgramAccount,
} from "#outer/task/invocation/runtime/program-accounts"
import {
  bindProgram,
  heldProgram,
} from "#outer/task/invocation/runtime/program-resource-scope"
import type { ProgramDispatch } from "#outer/execution-host/declared-job-peer"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { managedToolExecution } from "#outer/apps/services/managed-tool-execution"
import { runnerToolJob } from "#outer/task/invocation/runtime/runner-tool-job"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import {
  withdrawnProgramTools,
  currentDynamicTool,
} from "#outer/task/invocation/runtime/runner-program-catalog"
import { upstreamOf } from "#outer/task/core/dependency-gates"
import {
  selectProgramCommand,
  planProgramCommand,
} from "#outer/task/invocation/runtime/program-command"
import { RequestTaskService } from "#outer/task/core/request-task"
import {
  commandAdoptionKey,
  isCommandChildOf,
  workingCopyPlace,
} from "#outer/task/core/command-child"
import {
  type OuterTaskToolName,
  OuterTaskToolNames,
  outerTaskToolAddress,
} from "@outer/gate/contracts/task-tools"
import {
  commandChildNode,
  createdTaskIdOf,
  toolFailureOf,
} from "#outer/task/invocation/runtime/runner-command"
import { commandOutputName } from "#outer/task/invocation/command-run"
import {
  HAND_OVER_PERMISSION,
  OUTSIDE_SANDBOX_PERMISSION,
} from "@outer/gate/contracts/place-server"
import { holdAppPlaceIntent } from "#outer/app-places/app-places"
import { parsePlaceName, placeKey } from "@outer/gate/contracts/place"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { liveCopiesOf } from "#outer/folders/copy-on-edit/copies"
import { taskFileStartBytes } from "#outer/task/composition/task-files"
import type { PlaceMcpHost } from "#outer/apps/services/mcp-service"
import { HeldMcpPreparations } from "#outer/apps/services/mcp-runtime-preparation"
import {
  codexExecServerArgv,
  type PlaceDescription,
  type PlaceEndedRecord,
  type PlaceHeldRecord,
  type TaskPlacesApi,
} from "#outer/execution-host/task-places"
import type {
  PlaceCallResult,
  PlaceOperation,
  PlaceToolCallJudge,
  PlaceToolServerSpec,
} from "@outer/services/place"
import type { KeptRun } from "#outer/local-places/keeper"
import {
  recordProgramToolIntent,
  recordRunnerToolIntent,
} from "#outer/task/invocation/runtime/runner-tool-intent"
import { requestNativeInput } from "#outer/task/invocation/runtime/runner-native-input"
import { RunnerNativeInputRequestSchema } from "@outer/services/sandbox"
import { GatewayRuntimePlanContext } from "@outer/gate"
import {
  RunnerHostCallableInvokePayloadSchema,
  isProgramResourceRead,
  type RunnerHostMcpRequestResult,
  RunnerPermissionAuthorizePayloadSchema,
  type RunnerRpcMethod,
  type RunnerRpcResponseResultByMethod,
  RunnerRpcRequestPayloadSchemaByMethod,
  RunnerRpcResponseResultSchemaByMethod,
} from "@outer/services/sandbox"
import {
  Clock,
  Context as EffectContext,
  Effect,
  Option,
  Result,
  Schema,
  Schedule,
  type Types,
} from "effect"
import { handleRunnerLlmRpc } from "#outer/task/invocation/runtime/runner-llm-rpc"
import { handleRunnerTaskValuesRpc } from "#outer/task/invocation/runtime/runner-task-values-rpc"
import { handleRunnerProgramReplayRpc } from "#outer/task/invocation/runtime/runner-program-replay-rpc"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { ActiveGatewayPluginRuntimeSourcesRevisionService } from "#outer/plugins/source-revision"
import { GatewayPluginArtifactRuntimeSourceSchema } from "#outer/plugins/runtime-source-schema"
import {
  authorizeOuterPermission,
  type OuterPermissionAuthorizeInput,
  type OuterPermissionReview,
} from "#outer/runtime/services/permission-authorization"
import { ProgramCommand } from "#outer/runtime/services/program-command-review"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import type { PlacePluginData } from "#outer/execution-host/task-places"
import { placePluginDataAnswer } from "#outer/apps/services/mcp-service"
import {
  mcpReviewIsReused,
  requireAdmittedMcpTool,
} from "#outer/apps/services/mcp-tool-admission"
import { mcpCallPattern } from "#outer/apps/mcp-call-pattern"
import { mcpCallerOf } from "#outer/apps/mcp-caller"
import {
  acceptedArgumentsSummary,
  systemLabelOfTarget,
} from "#outer/apps/mcp-tool-merge"
import {
  type PlacePluginPack,
  type PlacePluginServer,
  decodePlaceToolJsonObject,
  placeToolArgumentProblems,
  placeToolSpecOf,
} from "#outer/execution-host/place-tool-servers"
import { answerToolCallHook } from "#outer/runtime/services/tool-call-hooks"
import {
  matchingProviderContribution,
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { decodeProviderProtocolPayload } from "#outer/runtime/services/plugin-runtime/provider-protocol-boundary"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { assertProcessorHostBridgeIsStaged } from "#outer/task/invocation/runtime/processor-host-crossing"
import {
  type AuthorizedCommandLaunch,
  type DistributionRunnerRpcHandlerContext,
  nonEmptyString,
  spaceTenancyUserIdFor,
} from "#outer/task/invocation/runtime/runner-rpc-context"
import { handleRunnerProviderRuntimeOperationRpc } from "#outer/task/invocation/runtime/runner-service-operation-rpc"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { mcpToolAnnotations } from "@outer/gate/contracts/callable-admission"
import type { ManagedMcpServerTool } from "@outer/gate/contracts/mcp"
import {
  publishedCallableAnnotations,
  toolCallNeedsApproval,
} from "@outer/services/tool"
import { leadDigest } from "@outer/gate/contracts/lead"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import {
  type HostedToolsAsked,
  hostedCallRefusal,
  noteCounterpartFailure,
} from "#outer/execution-host/place-hosted-tools"

const OPENCODE_PATCH_PATH =
  /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/gmu

function patchEscapeDepth(folderPath: string, path: string) {
  const within = path.startsWith("/")
    ? path === folderPath || path.startsWith(`${folderPath}/`)
      ? path.slice(folderPath.length)
      : undefined
    : path
  if (within === undefined) return Number.POSITIVE_INFINITY
  let depth = 0
  let deepest = 0
  for (const segment of within.split("/")) {
    if (segment === "" || segment === ".") continue
    depth += segment === ".." ? -1 : 1
    deepest = Math.min(deepest, depth)
  }
  return -deepest
}

const decodeJsonRecord = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Json),
)

function jsonRecordOf(
  value: Schema.Json | undefined,
): Readonly<Record<string, Schema.Json>> {
  return Option.getOrElse(
    decodeJsonRecord(value),
    (): Readonly<Record<string, Schema.Json>> => ({}),
  )
}

function isCodexExecServerStart(
  operation: PlaceOperation,
  hosted: HostedToolsAsked | undefined,
) {
  return (
    hosted?.tools.runtimePack === "openai.codex" &&
    operation.kind === "process.start" &&
    operation.toolServer === "codex-exec-server" &&
    operation.command === undefined &&
    codexExecServerArgv(operation.argv ?? [])
  )
}

function isAdmittedToolServerWarmup(
  operation: PlaceOperation,
  admittedSpec: PlaceToolServerSpec | undefined,
) {
  if (
    admittedSpec === undefined ||
    operation.kind !== "mcp.call" ||
    !("spec" in operation.server) ||
    operation.server.spec.key !== admittedSpec.key
  )
    return false
  if (admittedSpec.key.startsWith("claude-code-")) {
    const args = operation.arguments ?? {}
    return (
      operation.name === "Bash" &&
      Object.keys(args).length === 1 &&
      args.command === ":"
    )
  }
  if (admittedSpec.key === "opencode-tools")
    return operation.name === "outer-warm"
  return false
}

function deriveHarnessToolServerJudge(
  admittedSpec: PlaceToolServerSpec,
  operation: Extract<PlaceOperation, { readonly kind: "mcp.call" }>,
): PlaceToolCallJudge | undefined {
  const args = jsonRecordOf(operation.arguments)
  if (admittedSpec.key.startsWith("claude-code-")) {
    if (operation.name === "Bash") {
      if (Object.keys(args).length === 1 && args.command === ":")
        return { permission: "read", path: "." }
      const command = nonEmptyString(args.command) ?? "(empty)"
      return { permission: "bash", command }
    }
    if (operation.name === "Read")
      return {
        permission: "read",
        path:
          nonEmptyString(args.file_path) ?? nonEmptyString(args.path) ?? ".",
      }
    if (operation.name === "Edit" || operation.name === "Write")
      return {
        permission: "edit",
        path:
          nonEmptyString(args.file_path) ?? nonEmptyString(args.path) ?? ".",
      }
    if (operation.name === "NotebookEdit")
      return {
        permission: "edit",
        path: nonEmptyString(args.notebook_path) ?? ".",
      }
    return undefined
  }
  if (admittedSpec.key === "opencode-tools") {
    if (operation.name === "outer-warm")
      return { permission: "read", path: "." }
    const toolInput = jsonRecordOf(args.input)
    if (operation.name === "shell") {
      const command = nonEmptyString(toolInput.command) ?? "(empty)"
      return { permission: "bash", command }
    }
    if (
      operation.name === "read" ||
      operation.name === "glob" ||
      operation.name === "grep"
    )
      return {
        permission: "read",
        path:
          nonEmptyString(toolInput.path) ??
          nonEmptyString(toolInput.filePath) ??
          nonEmptyString(toolInput.file_path) ??
          ".",
      }
    if (operation.name === "edit" || operation.name === "write")
      return {
        permission: "edit",
        path:
          nonEmptyString(toolInput.path) ??
          nonEmptyString(toolInput.filePath) ??
          nonEmptyString(toolInput.file_path) ??
          ".",
      }
    if (operation.name === "patch") {
      const folderPath = nonEmptyString(args.folder) ?? "/"
      const patchText =
        typeof toolInput.patchText === "string" ? toolInput.patchText : ""
      const paths = [...patchText.matchAll(OPENCODE_PATCH_PATH)]
        .map((match) => (match[2] ?? "").trim())
        .filter((path) => path.length > 0)
      const path = paths.reduce<string | undefined>(
        (farthest, candidate) =>
          farthest === undefined ||
          patchEscapeDepth(folderPath, candidate) >
            patchEscapeDepth(folderPath, farthest)
            ? candidate
            : farthest,
        undefined,
      )
      return { permission: "edit", path: path ?? "." }
    }
    return undefined
  }
  return undefined
}

const PLACE_CONTEXT_READ_BYTES = 32_768

type PlaceToolCall = {
  readonly serverId: string
  readonly toolName: string
  readonly listed: Pick<ManagedMcpServerTool, "annotations"> | undefined
}

function admittedPlaceMcpAnnotations(input: {
  readonly attempt: { readonly attemptId: string; readonly grantId: string }
  readonly placeId: string
  readonly call: PlaceToolCall
}) {
  return Effect.gen(function* () {
    const { callable } = yield* requireAdmittedMcpTool({
      caller: yield* mcpCallerOf(input.attempt),
      serverId: input.call.serverId,
      toolName: input.call.toolName,
    })
    const admitted = publishedCallableAnnotations(callable)
    if (input.call.listed === undefined) return admitted
    const there = mcpToolAnnotations(input.call.listed.annotations)
    return toolCallNeedsApproval(there) ? there : admitted
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "Whether a tool call in a place is read-only could not be read, so the call is asked about.",
        {
          attemptId: input.attempt.attemptId,
          placeId: input.placeId,
          serverId: input.call.serverId,
          toolName: input.call.toolName,
          cause: messageFromUnknown(cause),
        },
      ).pipe(Effect.as(undefined)),
    ),
  )
}

type PlaceCallAt = { readonly placeId: string; readonly computerId: string }

type PlaceCallIntended = {
  readonly disposition: "recorded" | "interrupted" | "kept"
  readonly message?: string | undefined
  readonly kept?: KeptRun
}

type PlaceCallOnce = {
  at: PlaceCallAt | undefined
  intended: PlaceCallIntended | undefined
}

type PlaceCallJournal = {
  readonly intend: (place: PlaceCallAt) => Effect.Effect<PlaceCallIntended>
  readonly finish: (place: PlaceCallAt) => Effect.Effect<void>
}

const ListedContentSchema = Schema.Struct({
  content: Schema.Array(Schema.Json),
  isError: Schema.optional(Schema.Boolean),
})
const decodeListedContent = Schema.decodeUnknownOption(ListedContentSchema)
const ListedTextSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
})
const isListedText = Schema.is(ListedTextSchema)

function recordedText(recorded: ReadonlyArray<PlaceHeldRecord>) {
  return recorded
    .map((held) =>
      held.mode === undefined ? held.id : `${held.id} (${held.mode})`,
    )
    .join(", ")
}

function withRecorded(
  answered: PlaceCallResult,
  recorded: ReadonlyArray<PlaceHeldRecord>,
): PlaceCallResult {
  return answered.ok || answered.code === "local" || recorded.length === 0
    ? answered
    : {
        ...answered,
        message: `${answered.message} Outer's record of what this Task holds there: ${recordedText(recorded)}.`,
      }
}

const ResultFieldsSchema = Schema.Record(Schema.String, Schema.Json)
const decodeResultFields = Schema.decodeUnknownOption(ResultFieldsSchema)

function resultFields(result: Schema.Json) {
  return Option.getOrElse(decodeResultFields(result), () => ({}))
}

function endedText(ended: ReadonlyArray<PlaceEndedRecord>) {
  return ended
    .map(
      (record) => `${record.id} ended: ${record.reason.replace(/\.$/u, "")}.`,
    )
    .join("\n")
}

function withEnded(
  answered: PlaceCallResult,
  ended: ReadonlyArray<PlaceEndedRecord>,
): PlaceCallResult {
  if (ended.length === 0) return answered
  if (!answered.ok)
    return { ...answered, message: `${answered.message} ${endedText(ended)}` }
  const content =
    answered.answer.kind === "mcp.call"
      ? decodeListedContent(answered.answer.result)
      : Option.none()
  if (Option.isNone(content) || answered.answer.kind !== "mcp.call")
    return answered
  const result = answered.answer.result
  return {
    ok: true,
    answer: {
      kind: "mcp.call",
      result: Schema.decodeUnknownSync(Schema.Json)({
        ...resultFields(result),
        content: [
          ...content.value.content,
          { type: "text", text: endedText(ended) },
        ],
      }),
    },
  }
}

function listedAnswer(input: {
  readonly tool: string
  readonly listed: ReadonlyArray<{
    readonly name: string
    readonly answered: PlaceCallResult
  }>
}): PlaceCallResult {
  const parts = input.listed.map(({ name, answered }) => {
    if (!answered.ok)
      return {
        name,
        failed: true,
        text:
          answered.code === "local"
            ? `It runs where this call was made; call ${input.tool} naming ${name} to see it.`
            : answered.message,
        rest: [],
      }
    const content =
      answered.answer.kind === "mcp.call"
        ? decodeListedContent(answered.answer.result)
        : Option.none()
    if (Option.isNone(content))
      return {
        name,
        failed: true,
        text: `${name} answered ${input.tool} with nothing to read.`,
        rest: [],
      }
    return {
      name,
      failed: content.value.isError === true,
      text: content.value.content
        .filter(isListedText)
        .map((item) => item.text)
        .join("\n"),
      rest: content.value.content.filter((item) => !isListedText(item)),
    }
  })
  return {
    ok: true,
    answer: {
      kind: "mcp.call",
      result: Schema.decodeUnknownSync(Schema.Json)({
        content: [
          {
            type: "text",
            text: parts
              .map((part) => `In ${part.name}:\n${part.text}`)
              .join("\n\n"),
          },
          ...parts.flatMap((part) => part.rest),
        ],
        isError: parts.every((part) => part.failed),
      }),
    },
  }
}

function runHostOperation<A, E>(
  context: DistributionRunnerRpcHandlerContext,
  effect: Effect.Effect<A, E>,
) {
  return Effect.runPromise(
    effect,
    context.hostOperationSignal
      ? { signal: context.hostOperationSignal }
      : undefined,
  )
}

const isShellChild = Schema.is(
  Schema.Struct({
    executor: Schema.Struct({
      kind: Schema.Literal("program"),
      language: Schema.Literal("shell"),
    }),
  }),
)
export function invokeSelectedRunnerCallable(
  context: DistributionRunnerRpcHandlerContext,
  payload: unknown,
  hostOperationContext?: EffectContext.Context<DistributionRunnerHostOperationServices>,
  origin: "tool" | "native_command" = "tool",
) {
  return Effect.gen(function* () {
    if (!context.hostEffects) {
      return yield* Effect.fail(
        new Error(
          "Runner callable invocation requires its captured host service context.",
        ),
      )
    }
    const admittedPayload = yield* Schema.decodeUnknownEffect(
      RunnerHostCallableInvokePayloadSchema,
    )(payload).pipe(
      Effect.mapError((cause) => new Error(String(cause), { cause })),
    )
    const { callable } = admittedPayload
    if (
      origin === "tool" &&
      callable.address === outerTaskToolAddress(OuterTaskToolNames.createTask)
    ) {
      const nodes = admittedPayload.arguments["nodes"]
      if (Array.isArray(nodes) && nodes.some(isShellChild))
        return yield* Effect.fail(
          new Error(
            "Use run() here or place(nameOrRequirements).run() for a command on a specific Place. Declared inputs or outputs and sandbox: true select a private job. Use tools.tasks.spawn() for an agent and detached workspace commands for a long-lived process such as a dev server.",
          ),
        )
    }
    const publisher = callable.provenance.publisher
    if (
      publisher.kind === "dynamic_source" &&
      publisher.sourceKind !== "runtime_provider"
    ) {
      if (
        !hostOperationContext ||
        !(yield* currentDynamicTool(
          context,
          publisher.sourceId,
          callable.name,
          callable.address,
        ).pipe(Effect.provide(hostOperationContext)))
      ) {
        return yield* Effect.fail(
          new Error("This tool is no longer available to the current Task."),
        )
      }
    }
    const account = admittedPayload.toolCallId
      ? context.programScopes?.calls.get(admittedPayload.toolCallId)
      : undefined
    if (account) {
      if (!hostOperationContext)
        return yield* Effect.fail(
          new Error("The provider authorization is unavailable."),
        )
      yield* recheckProgramAccount(
        context,
        account,
        callable.address,
        admittedPayload.arguments,
      ).pipe(Effect.provide(hostOperationContext))
    }
    const distributed =
      publisher.kind === "dynamic_source" &&
      publisher.sourceKind === "mcp_server" &&
      managedToolExecution(
        context.pluginRuntimeSources ?? [],
        publisher.sourceId,
        callable.name,
      )?.route === "job"
    const invocation = distributed
      ? {
          ...context,
          callMcpTool: runnerToolJob(context, callable, (request, signal) =>
            createDistributionRunnerRpcHandler(
              { ...context, hostOperationSignal: signal },
              hostOperationContext,
              callable.address,
            )("host.job.invoke", request).then(
              Schema.decodeUnknownSync(
                RunnerRpcResponseResultSchemaByMethod["host.job.invoke"],
              ),
            ),
          ),
        }
      : context
    return yield* context.hostEffects.callableInvocation
      .invoke({ context: invocation, payload: admittedPayload })
      .pipe(
        Effect.provideService(Crypto.Crypto, context.hostEffects.hostCrypto),
      )
  })
}

type RunnerPermissionAuthorizationServices =
  | Exclude<
      Effect.Services<ReturnType<typeof requestNativeInput>>,
      Crypto.Crypto
    >
  | Exclude<
      Effect.Services<ReturnType<typeof authorizeOuterPermission>>,
      Crypto.Crypto
    >
  | Exclude<
      Effect.Services<ReturnType<typeof recordRunnerToolIntent<never, never>>>,
      Crypto.Crypto
    >
  | Exclude<
      Effect.Services<ReturnType<typeof answerToolCallHook>>,
      Crypto.Crypto
    >
  | ActiveGatewayPluginRuntimeSourcesRevisionService
  | GatewayRuntimePlanContext
  | PluginArtifactHost
  | ProductDistributionService
  | LoadedPlugins

export type DistributionRunnerHostOperationServices =
  | RunnerPermissionAuthorizationServices
  | Effect.Services<ReturnType<typeof withdrawnProgramTools>>
  | Effect.Services<ReturnType<typeof bindProgram>>

function handleHostProviderCallRpc(
  input: DistributionRunnerRpcHandlerContext,
  payload: unknown,
) {
  return runHostOperation(
    input,
    Effect.gen(function* () {
      if (!input.pluginArtifactHost) {
        return yield* Effect.fail(
          new Error("Plugin artifact host provider bridge is unavailable."),
        )
      }
      const request = yield* Schema.decodeUnknownEffect(
        RunnerRpcRequestPayloadSchemaByMethod["host.provider.call"],
      )(payload)
      const sourceDecode = yield* Schema.decodeUnknownEffect(
        GatewayPluginArtifactRuntimeSourceSchema,
      )(request.source).pipe(
        Effect.match({
          onSuccess: (source) => ({ ok: true as const, source }),
          onFailure: (error) => ({
            ok: false as const,
            message: messageFromUnknown(error),
          }),
        }),
      )
      if (!sourceDecode.ok) {
        return yield* Schema.decodeUnknownEffect(
          RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
        )({
          ok: false,
          error: {
            code: "protocol_request_decode_failed",
            message: `Runner host provider call source failed to decode: ${sourceDecode.message}`,
            data: {
              direction: "request",
              targetKind: request.target.kind,
              providerId: request.target.providerId,
              operation: request.operation,
            },
          },
        })
      }
      const source = (input.pluginRuntimeSources ?? []).find(
        (candidate) =>
          candidate.pluginId === sourceDecode.source.pluginId &&
          matchingProviderContribution(candidate, request.target) !== undefined,
      )
      const provider =
        source === undefined
          ? undefined
          : matchingProviderContribution(source, request.target)
      if (!source || !provider) {
        return yield* Schema.decodeUnknownEffect(
          RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
        )({
          ok: false,
          error: {
            code: "protocol_provider_not_declared",
            message: `Plugin artifact "${sourceDecode.source.pluginId}" does not declare ${request.target.kind} provider "${request.target.providerId}".`,
            data: {
              pluginId: sourceDecode.source.pluginId,
              targetKind: request.target.kind,
              providerId: request.target.providerId,
              operation: request.operation,
            },
          },
        })
      }
      const requestDecode = decodeProviderProtocolPayload({
        provider,
        operation: request.operation,
        direction: "request",
        payload: request.input,
      })
      if (requestDecode.kind === "error") {
        return yield* Schema.decodeUnknownEffect(
          RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
        )({
          ok: false,
          error: {
            code: requestDecode.code,
            message: requestDecode.message,
            data: {
              ...requestDecode.data,
              pluginId: source.pluginId,
              targetKind: request.target.kind,
              providerId: request.target.providerId,
            },
          },
        })
      }
      const spacePersonId = spaceTenancyUserIdFor(input)
      const scopeKey = pluginArtifactScopeKey({
        scope: "space",
        personId: spacePersonId,
        spaceId: input.space.space.id,
      })
      const context = {
        pluginId: source.pluginId,
        personId: spacePersonId,
        spaceId: input.space.space.id,
        spaceSlug: input.space.space.slug,
        serviceSettings: source.serviceSettings,
        userSettings: source.userSettings,
        config: source.serviceSettings,
      }
      const response = yield* input.pluginArtifactHost.callProviderOperation({
        source,
        scopeKey,
        target: request.target,
        operation: request.operation,
        serviceInput: requestDecode.value,
        context,
      })
      if (response.ok) {
        const responseDecode = decodeProviderProtocolPayload({
          provider,
          operation: request.operation,
          direction: "response",
          payload: response.result,
        })
        if (responseDecode.kind === "error") {
          return yield* Schema.decodeUnknownEffect(
            RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
          )({
            ok: false,
            error: {
              code: responseDecode.code,
              message: responseDecode.message,
              data: {
                ...responseDecode.data,
                pluginId: source.pluginId,
                targetKind: request.target.kind,
                providerId: request.target.providerId,
              },
            },
          })
        }
        return yield* Schema.decodeUnknownEffect(
          RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
        )({
          ok: true,
          output: responseDecode.value,
        })
      }
      const error = { message: response.error.message }
      const withCode = response.error.code
        ? { ...error, code: response.error.code }
        : error
      const withData = response.error.data
        ? { ...withCode, data: response.error.data }
        : withCode
      return yield* Schema.decodeUnknownEffect(
        RunnerRpcResponseResultSchemaByMethod["host.provider.call"],
      )({
        ok: false,
        error: withData,
      })
    }),
  )
}

const HostPermissionRequestSchema = Schema.Struct({
  permission: Schema.optional(Schema.String),
  patterns: Schema.optional(Schema.Array(Schema.String)),
  requestId: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  sourceSpace: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  callable: RunnerPermissionAuthorizePayloadSchema.fields.callable,
  arguments: RunnerPermissionAuthorizePayloadSchema.fields.arguments,
  annotations: RunnerPermissionAuthorizePayloadSchema.fields.annotations,
  placeId: RunnerPermissionAuthorizePayloadSchema.fields.placeId,
})

const PLUGIN_TOOL_PERMISSION = "tool"

function pluginToolCall(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly request: HostPermissionRequest
}) {
  return Effect.gen(function* () {
    const callable = input.request.callable
    const callableArguments = input.request.arguments
    const publisher = callable?.provenance.publisher
    if (
      input.context.live === undefined ||
      input.context.hostEffects === undefined ||
      callable === undefined ||
      callableArguments === undefined ||
      publisher?.kind !== "bundle"
    )
      return {
        kind: "refused" as const,
        message:
          "A plugin tool call is checked only with its Attempt, its committed tool and its arguments.",
      }
    const checked = yield* input.context.hostEffects.callableInvocation
      .check({
        context: input.context,
        callable,
        arguments: callableArguments,
      })
      .pipe(
        Effect.provideService(
          Crypto.Crypto,
          input.context.hostEffects.hostCrypto,
        ),
        Effect.catch((cause) =>
          Effect.succeed({
            kind: "outside" as const,
            message: messageFromUnknown(cause),
          }),
        ),
      )
    if (checked.kind === "outside")
      return { kind: "refused" as const, message: checked.message }
    const annotations = publishedCallableAnnotations(callable)
    if (
      input.request.annotations !== undefined &&
      canonicalJson(input.request.annotations) !== canonicalJson(annotations)
    )
      return {
        kind: "refused" as const,
        message: `${callable.name} was asked for with annotations its committed tool does not declare.`,
      }
    return {
      kind: "checked" as const,
      annotations,
      title: "Tool call",
      message: `${publisher.bundleId}: ${callable.name}`,
      patterns: [
        mcpCallPattern({
          serverId: publisher.bundleId,
          toolName: callable.name,
          arguments: callableArguments,
        }),
      ],
    }
  })
}

type HostPermissionRequest = typeof HostPermissionRequestSchema.Type

function directChild(child: TaskRecord, parent: TaskRecord) {
  return (
    child.origin?.metadata?.parentTaskId === parent.taskId &&
    child.rootRef.taskId === parent.rootRef.taskId &&
    child.identity.spaceId === parent.identity.spaceId &&
    child.lineage?.some(
      (link) =>
        link.relation === "parent" && link.taskRef.taskId === parent.taskId,
    )
  )
}

export function createDistributionRunnerRpcHandler(
  input: DistributionRunnerRpcHandlerContext,
  hostOperationContext?: EffectContext.Context<DistributionRunnerHostOperationServices>,
  invokingTool?: string,
) {
  const placeOf = async (taskId: string, placeId: string) => {
    const places = input.places
    if (places === undefined) return undefined
    const described = await runHostOperation(
      input,
      places.describe(taskId, { only: placeId }),
    )
    const found = described.find((place) => place.refusal === null)
    return found === undefined
      ? undefined
      : {
          placeId: found.bareId,
          computerId: found.computerId,
          name: found.spoken,
          named: found.placeId,
        }
  }

  const workingCopyOf = async (
    taskId: string,
    attemptId: string,
    ranOn: { readonly placeId: string; readonly computerId: string },
  ) => {
    const queries = input.taskQueries
    if (queries === undefined) return undefined
    const asking = Option.getOrUndefined(
      await runHostOperation(input, queries.getTask(taskId)),
    )
    if (asking === undefined) return undefined
    const holderId = asking.place?.parentWorkspace
    const holder =
      holderId === undefined
        ? asking
        : Option.getOrUndefined(
            await runHostOperation(input, queries.getTask(holderId)),
          )
    const attempt = asking.attempts.find(
      (candidate) => candidate.attemptId === attemptId,
    )
    return workingCopyPlace({
      placeId: attempt?.place?.placeId ?? ranOn.placeId,
      attempt,
      pin: holder?.place,
      here: ranOn.computerId,
    })
  }

  const ownPlaceOf = async (attemptId: string) =>
    hostOperationContext === undefined
      ? undefined
      : await runHostOperation(
          input,
          TaskPlaceAuthority.use((authority) =>
            authority.attemptRunsOn(attemptId),
          ).pipe(
            Effect.map((ranOn) => ranOn?.placeId),
            Effect.orElseSucceed(() => undefined),
            Effect.provide(hostOperationContext),
          ),
        )

  const authorizedCommandLaunches =
    input.authorizedCommandLaunches ??
    new Map<string, AuthorizedCommandLaunch>()
  const commandLaunchKey = (callId: string) =>
    input.live === undefined
      ? callId
      : `${input.live.attempt.taskId}\0${input.live.attempt.attemptId}\0${callId}`

  const authorizeHostPermission = async (
    request: HostPermissionRequest,
    place?: {
      readonly placeId: string
      readonly computerId: string
      readonly name: string
      readonly asks?: "ask_for_approval" | "approve_for_me"
    },
    placeTool?: PlaceToolCall,
    say?: string,
    review?: OuterPermissionReview,
    scratch?: Parameters<typeof authorizeOuterPermission>[0]["scratch"],
  ) => {
    const metadata = request.metadata ?? {}
    const hostCrypto = input.hostEffects?.hostCrypto
    if (!hostCrypto) {
      throw new Error(
        "Permission authorization requires the host cryptography service.",
      )
    }
    if (!hostOperationContext) {
      throw new Error(
        "Permission authorization requires the captured runner host-operation services.",
      )
    }
    const permission = nonEmptyString(request.permission) ?? ""
    const permissionMetadata = { ...metadata }
    const commandChildLaunch = permissionMetadata.commandChild === true
    delete permissionMetadata.commandChild
    const programCommand = Schema.decodeUnknownOption(ProgramCommand, {
      onExcessProperty: "error",
    })(permissionMetadata.programCommand)
    const programCallId = Option.isSome(programCommand)
      ? programCommand.value.callId
      : nonEmptyString(permissionMetadata.toolCallId)
    delete permissionMetadata.programCommand
    delete permissionMetadata.scriptGrant
    if (
      place !== undefined ||
      permission === "tool" ||
      permission === PLUGIN_TOOL_PERMISSION ||
      permission === "mcp" ||
      permission === "network"
    ) {
      delete permissionMetadata.decidedByHarness
      delete permissionMetadata.reviewedByHarness
    }
    if (input.live) {
      permissionMetadata.taskId = input.live.attempt.taskId
      permissionMetadata.attemptId = input.live.attempt.attemptId
      if (!nonEmptyString(metadata.runId))
        permissionMetadata.runId = input.live.attempt.attemptId
    }
    const requestedToolName = nonEmptyString(request.toolName)
    if (requestedToolName && !nonEmptyString(metadata.toolName))
      permissionMetadata.toolName = requestedToolName
    permissionMetadata.spaceSlug =
      nonEmptyString(metadata.spaceSlug) ?? input.space.space.slug
    const pluginTool =
      permission === PLUGIN_TOOL_PERMISSION
        ? await runHostOperation(
            input,
            pluginToolCall({ context: input, request }),
          )
        : undefined
    if (pluginTool?.kind === "refused")
      return { allowed: false, message: pluginTool.message }
    const outerRequest: Types.Mutable<OuterPermissionAuthorizeInput> = {
      personId: input.personId,
      permission,
      patterns: pluginTool?.patterns ?? request.patterns ?? [],
      requestId: nonEmptyString(request.requestId),
      scope: nonEmptyString(request.scope),
      source: "runner_rpc_permission",
      timeoutMs: request.timeoutMs,
      metadata: permissionMetadata,
    }
    if (place !== undefined) outerRequest.place = place
    const authorization: Types.Mutable<
      Parameters<typeof authorizeOuterPermission>[0]
    > = {
      eventBus: input.eventBus,
      request: outerRequest,
    }
    if (
      requestedToolName === "run" &&
      permission === "bash" &&
      Option.isSome(programCommand) &&
      input.live &&
      input.executionSurfaceId &&
      input.executionSurfaceRuntimeManifestFingerprint
    ) {
      authorization.program = {
        command: programCommand.value,
        surfaceId: input.executionSurfaceId,
        manifest: input.executionSurfaceRuntimeManifestFingerprint,
      }
    }
    if (review !== undefined) authorization.review = review
    if (scratch !== undefined) authorization.scratch = scratch
    if (place !== undefined && permission === HAND_OVER_PERMISSION) {
      outerRequest.title = `Your turn in ${place.name}`
      outerRequest.message = `${outerRequest.patterns.join(" ")} in ${place.name}, then continue.`
    }
    if (place !== undefined && permission === OUTSIDE_SANDBOX_PERMISSION) {
      outerRequest.title = `Run outside the sandbox in ${place.name}`
      outerRequest.message = `${outerRequest.patterns.join("\n")}\n\nThis command asks to run without ${place.name}'s sandbox, so it can change any file you can.`
    }
    if (pluginTool !== undefined) {
      outerRequest.title = pluginTool.title
      outerRequest.message = pluginTool.message
      authorization.annotations = pluginTool.annotations
    }
    if (
      place !== undefined &&
      placeTool !== undefined &&
      permission === "mcp" &&
      input.live !== undefined
    ) {
      outerRequest.title = `MCP call in ${place.name}`
      outerRequest.message = `${placeTool.serverId}: ${placeTool.toolName}`
      permissionMetadata.toolName = `mcp:${placeTool.serverId}.${placeTool.toolName}`
      const judged = await runHostOperation(
        input,
        Effect.all({
          annotations: admittedPlaceMcpAnnotations({
            attempt: {
              attemptId: input.live.attempt.attemptId,
              grantId: input.live.grant.grantId,
            },
            placeId: place.placeId,
            call: placeTool,
          }),
          reused: mcpReviewIsReused({
            personId: input.personId,
            serverId: placeTool.serverId,
          }),
        }).pipe(Effect.provide(hostOperationContext)),
      )
      if (judged.annotations !== undefined)
        authorization.annotations = judged.annotations
      if (judged.reused) authorization.reusesReviewsOf = placeTool.serverId
    }
    if (say !== undefined) outerRequest.message = say
    let approvedOneShotRequestTaskId: string | undefined
    authorization.onApproved = (grant) => {
      if (grant.optionId === "approve")
        approvedOneShotRequestTaskId = grant.requestTaskId
    }
    const decided = await runHostOperation(
      input,
      authorizeOuterPermission(authorization).pipe(
        Effect.provideService(Crypto.Crypto, hostCrypto),
        Effect.provide(hostOperationContext),
      ),
    )
    const launchPattern = outerRequest.patterns[0]
    if (
      decided.allowed &&
      commandChildLaunch &&
      permission === "bash" &&
      outerRequest.patterns.length === 1 &&
      launchPattern !== undefined &&
      programCallId !== undefined
    ) {
      authorizedCommandLaunches.set(commandLaunchKey(programCallId), {
        placeId: place?.placeId,
        command: launchPattern,
        ...(approvedOneShotRequestTaskId === undefined
          ? {}
          : { requestTaskId: approvedOneShotRequestTaskId }),
      })
    }
    return decided
  }
  const admitsTool = (address: string) => {
    const live = input.live
    if (!hostOperationContext || !live) return Effect.succeed(false)
    return Effect.gen(function* () {
      const callable = input.committedPublishedCallables?.find(
        (tool) => tool.address === address,
      )
      const publisher = callable?.provenance.publisher
      if (
        !callable ||
        publisher?.kind !== "dynamic_source" ||
        publisher.sourceKind !== "mcp_server"
      )
        return false
      const caller = yield* mcpCallerOf({
        attemptId: live.attempt.attemptId,
        grantId: live.grant.grantId,
      })
      const current = yield* requireAdmittedMcpTool({
        caller,
        serverId: publisher.sourceId,
        toolName: callable.name,
      })
      return canonicalJson(current.callable) === canonicalJson(callable)
    }).pipe(
      Effect.provide(hostOperationContext),
      Effect.orElseSucceed(() => false),
    )
  }
  const programDispatch = (
    taskId: string,
    attemptId: string,
    callId: string,
    bindings: ProgramDispatch["bindings"],
  ): ProgramDispatch => ({
    bindings,
    admitsTool,
    places: (id, opts) =>
      input.places?.describe(id, opts) ??
      Effect.fail(new Error("This Task has no Places.")),
    workspace: ({ command, placeId, computerId }) =>
      Effect.gen(function* () {
        const plan = input.selection?.prepareTask
        const { hostCrypto } = input.hostEffects ?? {}
        if (!input.commandPlanning || !input.places) return false
        if (command.require || command.resources) {
          if (!plan || !hostCrypto) return false
          const chosen = yield* selectProgramCommand({
            plan,
            compute: {
              command: command.command,
              ...(command.require ? { require: command.require } : {}),
            },
            taskRef: { taskId, rootId: input.rootTaskId ?? taskId },
            spaceId: input.space.space.id,
            placeId,
            computerId,
          }).pipe(Effect.provideService(Crypto.Crypto, hostCrypto))
          if (!chosen || chosen.requirements.length) return false
          const { capacity } = chosen.offer
          if (
            capacity.attempts === 0 ||
            capacity.attemptSize.cpuMillis <
              (command.resources?.cpuMillis ?? 0) ||
            capacity.attemptSize.memoryBytes <
              (command.resources?.memoryBytes ?? 0)
          )
            return false
        }
        const status = yield* input.places.lookupExecutable({
          taskId,
          placeId,
          computerId,
          name: command.command[0],
        })
        return status !== "absent"
      }).pipe(Effect.orElseSucceed(() => false)),
    children: (request) =>
      Effect.gen(function* () {
        const queries = input.taskQueries
        const refused = () =>
          jobFailure("denied", "This Task cannot access that child.")
        if (!queries || !hostOperationContext)
          return yield* Effect.fail(refused())
        const change = request.kind === "cancel_child"
        const tool = input.committedPublishedCallables?.find(
          (c) =>
            c.address ===
            outerTaskToolAddress(
              change
                ? OuterTaskToolNames.updateTask
                : OuterTaskToolNames.readTask,
            ),
        )
        if (!tool) {
          if (change) return yield* Effect.fail(refused())
          return { work: [] }
        }
        const check = withdrawnProgramTools(
          { ...input, committedPublishedCallables: [tool] },
          taskId,
        ).pipe(
          Effect.provide(hostOperationContext),
          Effect.flatMap((list) =>
            list.length ? Effect.fail(refused()) : Effect.void,
          ),
        )
        yield* check
        const parent = yield* queries.getTask(taskId)
        if (
          Option.isNone(parent) ||
          parent.value.identity.personId !== input.personId ||
          parent.value.identity.spaceId !== input.space.space.id
        )
          return yield* Effect.fail(refused())
        if (request.kind === "cancel_child") {
          const child = yield* queries.getTask(request.taskId)
          if (Option.isNone(child) || !directChild(child.value, parent.value))
            return yield* Effect.fail(refused())
          if (!upstreamOf(child.value, taskId).settlement?.terminalOutcome) {
            const result = yield* invokeSelectedRunnerCallable(
              input,
              {
                callable: tool,
                taskId,
                attemptId,
                toolCallId: callId,
                arguments: {
                  taskId: request.taskId,
                  action: "cancel",
                  reason: "Canceled by the Task that started this work.",
                },
              },
              hostOperationContext,
            ).pipe(Effect.provide(hostOperationContext))
            if (result.status !== "completed" || result.isError === true)
              return yield* Effect.fail(refused())
          }
          return { work: [] }
        }
        const ids = [...new Set(yield* queries.listChildTaskIds(taskId))].sort()
        const position = (id: string) =>
          "child-" + leadDigest(canonicalJson([taskId, id]))
        const start =
          request.cursor === undefined
            ? 0
            : ids.findIndex((id) => position(id) === request.cursor) + 1
        if (request.cursor !== undefined && !start)
          return yield* Effect.fail(refused())
        const work: Array<{ taskId: string; state: string }> = []
        const limit = request.limit ?? 24
        for (let i = start; i < ids.length; i++) {
          const id = ids[i]!
          const child = yield* queries.getTask(id)
          if (Option.isNone(child) || !directChild(child.value, parent.value))
            continue
          if (work.length === limit) {
            yield* check
            return { work, nextCursor: position(work[work.length - 1]!.taskId) }
          }
          work.push({
            taskId: id,
            state: childTaskState(child.value, taskId),
          })
        }
        yield* check
        return { work }
      }).pipe(
        Effect.mapError(() =>
          jobFailure(
            "denied",
            "The requested child work is not available to this Task.",
          ),
        ),
      ),
  })
  const commandChildOf = async (parentTaskId: string, named: string) => {
    const queries = input.taskQueries
    if (queries === undefined) return undefined
    const parent = await runHostOperation(input, queries.getTask(parentTaskId))
    if (Option.isNone(parent)) return undefined
    for (const dependency of parent.value.dependsOn) {
      const child = await runHostOperation(
        input,
        queries.getTask(dependency.taskId),
      )
      if (
        Option.isSome(child) &&
        (child.value.taskId === named || child.value.shortId === named) &&
        isCommandChildOf(child.value, parentTaskId)
      )
        return child.value.taskId
    }
    return undefined
  }
  const commandChildView = async (childId: string) => {
    const queries = input.taskQueries
    if (queries === undefined) return undefined
    const found = await runHostOperation(input, queries.getTask(childId))
    if (Option.isNone(found)) return undefined
    const child = found.value
    return {
      ok: true as const,
      taskId: child.taskId,
      shortId: child.shortId,
      title: child.title ?? child.goalContent.statement,
      outputName: commandOutputName(child, 1),
    }
  }
  return async (
    method: RunnerRpcMethod,
    payload: unknown,
  ): Promise<RunnerRpcResponseResultByMethod[RunnerRpcMethod]> => {
    switch (method) {
      case "host.native_input.request": {
        const live = input.live
        if (live === undefined)
          throw new Error("Native questions require the asking Attempt.")
        const request = Schema.decodeUnknownSync(
          RunnerNativeInputRequestSchema,
        )(payload)
        if (!hostOperationContext || !input.hostEffects?.hostCrypto)
          throw new Error(
            "Native questions require the captured host services.",
          )
        return await runHostOperation(
          input,
          requestNativeInput({
            personId: input.personId,
            taskId: live.attempt.taskId,
            attemptId: live.attempt.attemptId,
            deadlineAt: null,
            request,
          }).pipe(
            Effect.provideService(Crypto.Crypto, input.hostEffects.hostCrypto),
            Effect.provide(hostOperationContext),
          ),
        )
      }
      case "host.tool_intent.record": {
        const live = input.live
        if (live === undefined)
          throw new Error("Recording a tool call requires the asking Attempt.")
        if (!hostOperationContext)
          throw new Error(
            "Recording a tool call requires the captured host services.",
          )
        const { placeId, ...request } = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.tool_intent.record"],
        )(payload, { onExcessProperty: "error" })
        const appPlaced =
          placeId === undefined
            ? await runHostOperation(
                input,
                holdAppPlaceIntent({
                  taskId: live.attempt.taskId,
                  attemptId: live.attempt.attemptId,
                  request,
                  crashedRun: input.crashedRun ?? Effect.succeed(null),
                }).pipe(Effect.provide(hostOperationContext)),
              )
            : Option.none()
        if (Option.isSome(appPlaced)) return appPlaced.value
        if (request.phase === "result" && input.places !== undefined)
          await runHostOperation(
            input,
            input.places.forgetShown(live.attempt.taskId, request.toolCallId),
          )
        const place =
          placeId === undefined
            ? undefined
            : await placeOf(live.attempt.taskId, placeId)
        return await runHostOperation(
          input,
          recordProgramToolIntent({
            taskId: live.attempt.taskId,
            attemptId: live.attempt.attemptId,
            request,
            ...(place === undefined
              ? {}
              : {
                  place: {
                    placeId: place.placeId,
                    computerId: place.computerId,
                  },
                }),
            crashedRun: input.crashedRun ?? Effect.succeed(null),
            keptRun: input.keptRun,
          }).pipe(Effect.provide(hostOperationContext)),
        )
      }
      case "host.job.invoke": {
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.job.invoke"],
          { onExcessProperty: "error" },
        )(payload)
        const held = heldProgram(input, request.executionId)
        if (
          (request.resourceScope !== undefined &&
            request.resourceScope !== held?.token) ||
          (request.input.kind === "tool" &&
            request.input.callableAddress !== invokingTool) ||
          (invokingTool !== undefined &&
            (!held ||
              request.resourceScope !== held.token ||
              (request.input.kind !== "tool" &&
                request.input.kind !== "wait") ||
              !input.committedPublishedCallables?.some(
                (tool) => tool.address === invokingTool,
              )))
        )
          return {
            ok: false as const,
            error: jobFailure(
              "denied",
              "This program's original resource access could not be verified. Check existing receipts before starting a fresh program.",
            ),
          }
        if (request.input.kind === "select_account") {
          const refused = {
            ok: false as const,
            error: jobFailure(
              "denied",
              "This Task cannot use that provider account.",
            ),
          }
          if (
            !hostOperationContext ||
            !input.live ||
            !input.jobHost ||
            !input.jobPhysical ||
            !input.jobSessionKey
          )
            return refused
          return await runHostOperation(
            input,
            selectProgramAccount(input, request.callId, {
              executionId: request.executionId,
              alias: request.input.accountAlias,
              address: request.input.callableAddress,
            }).pipe(
              Effect.provide(hostOperationContext),
              Effect.orElseSucceed(() => refused),
            ),
          )
        }
        const allowed =
          invokingTool !== undefined ||
          (isProgramResourceRead(request.input)
            ? input.resourceReading
            : input.commandPlanning)
        const live = input.live
        const jobHost = input.jobHost
        const physical = input.jobPhysical
        const sessionKey = input.jobSessionKey
        if (
          !live ||
          !jobHost ||
          !physical ||
          !sessionKey ||
          !allowed ||
          !hostOperationContext
        )
          return {
            ok: false,
            error: {
              _tag: "SpaceResourceFailure",
              code: "denied",
              message: "This Attempt cannot perform this program operation.",
              next: "stop",
            },
          }
        const { taskId, attemptId } = live.attempt
        const admitted =
          invokingTool === undefined
            ? Effect.succeed(true)
            : admitsTool(invokingTool)
        const withdrawn = {
          ok: false as const,
          error: jobFailure(
            "denied",
            "This Attempt no longer admits the selected tool.",
          ),
        }
        if (!(await runHostOperation(input, admitted))) return withdrawn
        const result = await runHostOperation(
          input,
          jobHost
            .invoke({
              personId: input.personId,
              spaceId: input.space.space.id,
              rootId: input.rootTaskId ?? taskId,
              taskId,
              attemptId,
              physical,
              sessionKey,
              payload: request,
              dispatch: programDispatch(
                taskId,
                attemptId,
                request.callId,
                held?.folders,
              ),
              authorize: (asked) =>
                Effect.tryPromise(async () => {
                  const scratch =
                    asked.permission === "bash" &&
                    asked.place !== undefined &&
                    input.places !== undefined
                      ? await runHostOperation(
                          input,
                          input.places.scratchScope({
                            taskId,
                            placeId: asked.place.placeId,
                          }),
                        )
                      : undefined
                  return await authorizeHostPermission(
                    {
                      permission: asked.permission,
                      patterns: [asked.pattern],
                      toolName: asked.tool?.toolName ?? "run",
                      metadata: {
                        toolName: asked.tool?.toolName ?? "run",
                        executionId: request.executionId,
                        callId: request.callId,
                        programCommand: {
                          executionId: request.executionId,
                          callId: request.callId,
                          inputDigest: asked.inputDigest,
                        },
                      },
                    },
                    asked.place,
                    asked.tool,
                    asked.message,
                    asked.reviewReceipt
                      ? {
                          full: true,
                          requirePerson: true,
                          context: { unconfirmedReceipt: asked.reviewReceipt },
                        }
                      : asked.permission === "edit" &&
                          asked.inputDigest &&
                          "alias" in request.input
                        ? {
                            full: true,
                            context: {
                              fileOperation: request.input.kind,
                              approvalId: asked.inputDigest,
                            },
                          }
                        : undefined,
                    scratch,
                  )
                }).pipe(
                  Effect.flatMap((decision) =>
                    decision.allowed ? admitted : Effect.succeed(false),
                  ),
                  Effect.orElseSucceed(() => false),
                ),
            })
            .pipe(
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, error }),
              ),
            ),
        )
        return (await runHostOperation(input, admitted)) ? result : withdrawn
      }
      case "host.program.catalog": {
        Schema.decodeUnknownSync(RunnerRpcRequestPayloadSchemaByMethod[method])(
          payload,
        )
        if (
          !input.live ||
          !hostOperationContext ||
          !input.committedPublishedCallables
        )
          throw new Error("Tool discovery requires the current Attempt.")
        return await runHostOperation(
          input,
          withdrawnProgramTools(input, input.live.attempt.taskId).pipe(
            Effect.provide(hostOperationContext),
          ),
        )
      }
      case "host.task.wait": {
        const taskId = input.live?.attempt.taskId
        const queries = input.taskQueries
        const waitRequest = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.task.wait"],
        )(payload)
        const ids = "taskIds" in waitRequest ? waitRequest.taskIds : waitRequest
        const boundedMs =
          "taskIds" in waitRequest ? waitRequest.timeoutMs : undefined
        const reader = input.committedPublishedCallables?.find(
          (c) =>
            c.address === outerTaskToolAddress(OuterTaskToolNames.readTask),
        )
        if (!taskId || !queries || !reader || !hostOperationContext)
          throw new Error("This Attempt cannot read child Tasks.")
        return await runHostOperation(
          input,
          Effect.gen(function* () {
            const canRead = withdrawnProgramTools(
              { ...input, committedPublishedCallables: [reader] },
              taskId,
            ).pipe(
              Effect.provide(hostOperationContext),
              Effect.flatMap((withdrawn) =>
                withdrawn.length
                  ? Effect.fail(
                      new Error("This Attempt can no longer read child Tasks."),
                    )
                  : Effect.void,
              ),
            )
            yield* canRead
            const sliceMs =
              boundedMs === undefined
                ? undefined
                : Math.min(4_800, Math.max(0, Math.ceil(boundedMs)))
            const deadline =
              sliceMs === undefined
                ? undefined
                : (yield* Clock.currentTimeMillis) + sliceMs
            for (let poll = 0; ; poll++) {
              if (deadline === undefined && poll >= 24) return null
              const parent: Effect.Success<ReturnType<typeof queries.getTask>> =
                yield* queries.getTask(taskId)
              if (Option.isNone(parent))
                return yield* Effect.fail(new Error("Task unavailable."))
              const outcomes = []
              let firstChild: TaskView | undefined
              for (const id of new Set(ids)) {
                const found = yield* queries.getTask(id)
                if (
                  Option.isNone(found) ||
                  !directChild(found.value, parent.value)
                )
                  return yield* Effect.fail(
                    new Error("This child is not available to this Task."),
                  )
                if (id === ids[0]) firstChild = found.value
                const settled = upstreamOf(found.value, taskId).settlement
                  ?.terminalOutcome
                if (settled)
                  outcomes.push({
                    taskId: id,
                    outcome: settled.kind,
                    recordedAt: settled.recordedAt,
                  })
              }
              if (outcomes.length > 0) {
                yield* canRead
                return outcomes.sort(
                  (a, b) =>
                    a.recordedAt.localeCompare(b.recordedAt) ||
                    a.taskId.localeCompare(b.taskId),
                )[0]!
              }
              if (deadline !== undefined) {
                const remaining = deadline - (yield* Clock.currentTimeMillis)
                if (remaining <= 0) {
                  yield* canRead
                  if (!firstChild)
                    return yield* Effect.fail(
                      new Error("This child is not available to this Task."),
                    )
                  return {
                    timedOut: true as const,
                    taskId: ids[0],
                    state: childTaskState(firstChild, taskId),
                  }
                }
                yield* Effect.sleep(Math.min(200, remaining))
              } else {
                yield* Effect.sleep(200)
              }
            }
          }),
        )
      }
      case "host.command": {
        const live = input.live
        if (live === undefined)
          throw new Error("A command child is made only by a live Attempt.")
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.command"],
        )(payload, { onExcessProperty: "error" })
        const taskId = live.attempt.taskId
        const named = (name: OuterTaskToolName) =>
          input.committedPublishedCallables?.find(
            (callable) => callable.address === outerTaskToolAddress(name),
          )
        const invoke = async (
          name: OuterTaskToolName,
          args: Schema.JsonObject,
        ) => {
          const callable = named(name)
          if (callable === undefined)
            return {
              ok: false as const,
              message: `This Task has no ${name}, so its command could not be its own Task.`,
            }
          const invoked = invokeSelectedRunnerCallable(
            input,
            {
              callable,
              arguments: args,
              taskId,
              attemptId: live.attempt.attemptId,
              toolCallId: `${request.toolCallId}:${name}`,
            },
            hostOperationContext,
            "native_command",
          )
          const result = await Effect.runPromise(
            hostOperationContext === undefined
              ? invoked
              : invoked.pipe(Effect.provide(hostOperationContext)),
            input.hostOperationSignal
              ? { signal: input.hostOperationSignal }
              : undefined,
          )
          return result.status === "completed" && result.isError !== true
            ? { ok: true as const, result }
            : { ok: false as const, message: toolFailureOf(result) }
        }
        if (request.action === "stop") {
          const child = await commandChildOf(taskId, request.taskId)
          if (child === undefined)
            return {
              ok: false,
              message: `${request.taskId} is not a command this Task started.`,
            }
          const stopped = await invoke(OuterTaskToolNames.updateTask, {
            taskId: child,
            action: "cancel",
            reason: "Stopped by the agent that started it.",
          })
          if (!stopped.ok) return stopped
          const view = await commandChildView(child)
          return view ?? { ok: false, message: `${child} is not a Task.` }
        }
        if (parsePlaceName(request.placeId).vm !== undefined)
          return request.action === "check"
            ? { ok: true, checked: false }
            : {
                ok: false,
                message:
                  "A detached command shares the Task's working copy. Start it in that copy or use a foreground command to target a specific VM.",
              }
        const placeId = request.placeId
        const ranOn =
          hostOperationContext === undefined
            ? undefined
            : await runHostOperation(
                input,
                TaskPlaceAuthority.use((authority) =>
                  authority.attemptRunsOn(live.attempt.attemptId),
                ).pipe(
                  Effect.orElseSucceed(() => undefined),
                  Effect.provide(hostOperationContext),
                ),
              )
        const target = await placeOf(taskId, placeId)
        const runsOn =
          ranOn ??
          (live.attempt.placeId === null
            ? undefined
            : {
                placeId: live.attempt.placeId,
                computerId: live.attempt.computerId,
              })
        const copy =
          runsOn === undefined
            ? undefined
            : await workingCopyOf(taskId, live.attempt.attemptId, runsOn)
        const inCopy =
          copy !== undefined &&
          target !== undefined &&
          target.placeId === copy.placeId &&
          target.computerId === copy.computerId
        if (request.action === "check") return { ok: true, checked: inCopy }
        if (!target || (!inCopy && request.action !== "hand_over"))
          return {
            ok: false,
            message: `${placeId} is not where this Task's working copy is, so its command stays the Task's own.`,
          }
        let adoptionKey: string | undefined
        if (request.action === "hand_over") {
          const places = input.places
          if (places === undefined)
            return {
              ok: false,
              message:
                "This computer runs no places, so nothing was handed over.",
            }
          adoptionKey = `command-adopt:${leadDigest(canonicalJson([taskId, live.attempt.attemptId, request.toolCallId, request.processId, target.placeId, target.computerId]))}`
          const earlier = Base64.decode(request.earlier)
          const handed = await runHostOperation(
            input,
            places.handOver({
              taskId,
              attemptId: live.attempt.attemptId,
              place: target,
              key: adoptionKey,
              toolCallId: request.toolCallId,
              processId: request.processId,
              command: request.command,
              earlier: Result.isSuccess(earlier)
                ? earlier.success
                : new Uint8Array(0),
              from: { stdout: request.stdoutFrom, stderr: request.stderrFrom },
            }),
          )
          if (handed === undefined)
            return {
              ok: false,
              message: `${request.processId} is not a command this Task runs now, so nothing was handed over.`,
            }
          adoptionKey = handed
        }
        let launchRequestTaskId: string | undefined
        if (request.action === "start") {
          const launchKey = commandLaunchKey(request.toolCallId)
          const preAuthorized = authorizedCommandLaunches.get(launchKey)
          authorizedCommandLaunches.delete(launchKey)
          const preAuthorizedMatches =
            preAuthorized !== undefined &&
            (preAuthorized.placeId === undefined ||
              preAuthorized.placeId === target.placeId) &&
            preAuthorized.command.trim() === request.command.trim()
          if (preAuthorizedMatches) {
            launchRequestTaskId = preAuthorized.requestTaskId
          } else {
            const beyond =
              input.places === undefined
                ? null
                : await runHostOperation(
                    input,
                    input.places.beyondReach({
                      taskId,
                      placeId: target.placeId,
                      computerId: target.computerId,
                      permission: "bash",
                      patterns: [request.command],
                    }),
                  )
            if (beyond !== null) return { ok: false, message: beyond }
            const scratch =
              input.places === undefined
                ? undefined
                : await runHostOperation(
                    input,
                    input.places.scratchScope({
                      taskId,
                      placeId: target.placeId,
                    }),
                  )
            const authorized = await authorizeHostPermission(
              {
                permission: "bash",
                patterns: [request.command],
                toolName: "run",
                metadata: {
                  toolName: "run",
                  commandChild: true,
                  toolCallId: request.toolCallId,
                },
              },
              target,
              undefined,
              undefined,
              undefined,
              scratch,
            )
            const recordedKey = commandLaunchKey(request.toolCallId)
            const recorded = authorizedCommandLaunches.get(recordedKey)
            authorizedCommandLaunches.delete(recordedKey)
            if (!authorized.allowed)
              return {
                ok: false,
                message:
                  authorized.message ??
                  "The place did not approve this command.",
              }
            launchRequestTaskId = recorded?.requestTaskId
          }
        }
        let reservationToken: string | undefined
        if (
          request.action === "start" &&
          launchRequestTaskId !== undefined &&
          hostOperationContext !== undefined
        ) {
          const requestTaskId = launchRequestTaskId
          reservationToken = await runHostOperation(
            input,
            Effect.gen(function* () {
              const requests = yield* RequestTaskService
              return yield* requests.reserveCommandChildApproval({
                requestTaskId,
                parentTaskId: taskId,
                childKey: adoptionKey ?? "command",
                spaceId: input.space.space.id,
                rootId: input.rootTaskId ?? taskId,
                personId: input.personId,
                placeId: target.placeId,
                computerId: target.computerId,
                command: request.command,
              })
            }).pipe(Effect.provide(hostOperationContext)),
          )
        }
        let created: Awaited<ReturnType<typeof invoke>>
        try {
          created = await invoke(
            OuterTaskToolNames.createTask,
            commandChildNode({
              toolCallId: request.toolCallId,
              placeId: adoptionKey
                ? `${target.placeId}@${target.computerId}`
                : target.named,
              adoptionKey,
              command: request.command,
              title: request.title,
            }),
          )
          const boundChildId = created.ok
            ? createdTaskIdOf(created.result)
            : undefined
          if (
            boundChildId !== undefined &&
            reservationToken !== undefined &&
            launchRequestTaskId !== undefined &&
            hostOperationContext !== undefined
          ) {
            const boundToken = reservationToken
            const boundRequestTaskId = launchRequestTaskId
            await runHostOperation(
              input,
              Effect.gen(function* () {
                const requests = yield* RequestTaskService
                yield* requests.bindCommandChildApproval({
                  reservationToken: boundToken,
                  requestTaskId: boundRequestTaskId,
                  childTaskId: boundChildId,
                })
              }).pipe(Effect.provide(hostOperationContext)),
            )
          }
        } finally {
          if (
            reservationToken !== undefined &&
            hostOperationContext !== undefined
          ) {
            const tokenToRelease = reservationToken
            await runHostOperation(
              input,
              Effect.gen(function* () {
                const requests = yield* RequestTaskService
                yield* requests.releaseCommandChildReservation(tokenToRelease)
              }).pipe(Effect.provide(hostOperationContext)),
            )
          }
        }
        const childId = created.ok ? createdTaskIdOf(created.result) : undefined
        if (childId === undefined) {
          if (adoptionKey && input.places !== undefined)
            await runHostOperation(
              input,
              input.places.adopt({
                taskId,
                key: adoptionKey,
                holderTaskId: taskId,
                command: request.command,
              }),
            )
          return created.ok
            ? {
                ok: false,
                message:
                  "Outer made no Task for the command, so it did not start.",
              }
            : created
        }
        return (
          (await commandChildView(childId)) ?? {
            ok: false,
            message: `${childId} is not a Task.`,
          }
        )
      }
      case "host.place.list": {
        const live = input.live
        if (live === undefined)
          throw new Error(
            "Listing a Task's places requires the asking Attempt.",
          )
        if (!hostOperationContext)
          throw new Error(
            "Listing a Task's places requires the captured host services.",
          )
        const { compute, resources, scope } = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.place.list"],
        )(payload, { onExcessProperty: "error" })
        if (resources) {
          const physical = input.jobPhysical
          const sessionKey = input.jobSessionKey
          if (!input.jobHost || compute || !physical || !sessionKey)
            return { places: [] }
          const { taskId, attemptId } = live.attempt
          const original = scope && heldProgram(input, scope.executionId)
          const bindings =
            (input.resourceReading || input.commandPlanning) &&
            original?.folders.size !== 0
              ? await runHostOperation(
                  input,
                  input.jobHost
                    .resources({
                      personId: input.personId,
                      spaceId: input.space.space.id,
                      rootId: input.rootTaskId ?? taskId,
                      taskId,
                      attemptId,
                      physical,
                      sessionKey,
                      commandPlanning: input.commandPlanning === true,
                    })
                    .pipe(
                      Effect.timeout("2 seconds"),
                      Effect.retry({
                        times: scope ? 3 : 0,
                        schedule: Schedule.exponential("125 millis"),
                        while: (error) =>
                          error._tag === "TimeoutError" ||
                          error.code === "unavailable",
                      }),
                      Effect.timeout(scope ? "6 seconds" : "2 seconds"),
                      Effect.orElseSucceed(() => undefined),
                    ),
                )
              : { rows: [], folders: [] }
          if (!scope)
            return bindings
              ? { places: [], resources: bindings.rows }
              : { places: [] }
          const visible = await runHostOperation(
            input,
            bindProgram(input, scope, bindings?.folders ?? []).pipe(
              Effect.provide(hostOperationContext),
              Effect.orElseSucceed(() => undefined),
            ),
          )
          return visible ? { places: [], ...visible } : { places: [] }
        }
        const places = input.places
        if (places === undefined) return { places: [] }
        if (compute) {
          const plan = input.selection?.prepareTask
          if (!plan || !input.hostEffects?.hostCrypto || !input.commandPlanning)
            return { places: [] }
          const taskId = live.attempt.taskId
          const [current] = await runHostOperation(
            input,
            places.describe(taskId, { only: compute.place }),
          )
          if (
            !current?.inUse ||
            current.refusal !== null ||
            current.state === "unreachable" ||
            current.app !== undefined
          )
            return { places: [] }
          const planned = await runHostOperation(
            input,
            planProgramCommand({
              plan,
              compute,
              taskRef: { taskId, rootId: input.rootTaskId ?? taskId },
              spaceId: input.space.space.id,
              placeId: current.bareId,
              computerId: current.computerId,
            }).pipe(
              Effect.provideService(
                Crypto.Crypto,
                input.hostEffects.hostCrypto,
              ),
            ),
          )
          if (!planned) return { places: [] }
          const executable = await runHostOperation(
            input,
            places.lookupExecutable({
              taskId,
              placeId: current.bareId,
              computerId: current.computerId,
              name: compute.command[0],
            }),
          )
          return { places: [], planned: { ...planned, executable } }
        }
        const own =
          input.placesOnly === true
            ? undefined
            : await ownPlaceOf(live.attempt.attemptId)
        const described = await runHostOperation(
          input,
          places.describe(live.attempt.taskId),
        )
        return {
          places: await Promise.all(
            described
              .filter((place) => place.refusal === null)
              .map(async (place) => {
                const placeId =
                  place.app === undefined
                    ? await runHostOperation(
                        input,
                        places.giveName(
                          live.attempt.taskId,
                          placeKey(place.bareId, place.computerId),
                        ),
                      )
                    : place.placeId
                return {
                  placeId,
                  name: placeId,
                  os: place.os,
                  architecture: place.architecture,
                  default: place.inUse,
                  own:
                    own !== undefined &&
                    placeKey(place.bareId, place.computerId) ===
                      places.ownPlace(own),
                  reachable: place.state !== "unreachable",
                }
              }),
          ),
        }
      }
      case "host.tool_call.hook": {
        const live = input.live
        if (live === undefined)
          throw new Error("A tool-call hook requires the asking Attempt.")
        if (!hostOperationContext || !input.hostEffects?.hostCrypto)
          throw new Error("Tool-call hooks require the captured host services.")
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.tool_call.hook"],
        )(payload, { onExcessProperty: "error" })
        return await runHostOperation(
          input,
          answerToolCallHook({
            scope: {
              taskId: live.attempt.taskId,
              attemptId: live.attempt.attemptId,
              personId: input.personId,
            },
            request,
          }).pipe(
            Effect.provideService(Crypto.Crypto, input.hostEffects.hostCrypto),
            Effect.provide(hostOperationContext),
          ),
        )
      }
      case "host.mcp.request":
      case "host.mcp.listed": {
        const placeMcp = input.placeMcp
        const live = input.live
        if (placeMcp === undefined || live === undefined)
          throw new Error(
            "An MCP server reaches the Gateway only for a live Attempt.",
          )
        const attempt = {
          attemptId: live.attempt.attemptId,
          grantId: live.grant.grantId,
        }
        if (method === "host.mcp.listed")
          return await runHostOperation(
            input,
            placeMcp.listed({
              ...Schema.decodeUnknownSync(
                RunnerRpcRequestPayloadSchemaByMethod["host.mcp.listed"],
              )(payload, { onExcessProperty: "error" }),
              attempt,
            }),
          )
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.mcp.request"],
        )(payload, { onExcessProperty: "error" })
        if (input.mcpCalls?.inFlight(request.callId) !== true) {
          const refused: RunnerHostMcpRequestResult = {
            ok: false,
            code: "call_not_in_flight",
            message: `The MCP call ${request.callId} is not one this Task has in flight.`,
          }
          return refused
        }
        return await runHostOperation(
          input,
          placeMcp.request({ ...request, attempt }),
        )
      }
      case "host.place.call": {
        const live = input.live
        if (live === undefined)
          throw new Error(
            "A call to another place requires the asking Attempt.",
          )
        if (!hostOperationContext)
          throw new Error(
            "A call to another place requires the captured host services.",
          )
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.place.call"],
        )(payload, { onExcessProperty: "error" })
        const places = input.places
        if (places === undefined)
          return {
            ok: false,
            code: "refused",
            message: `This Gateway cannot reach the ${request.placeId ?? "Task's own"} place from a Task's call.`,
          }
        const taskId = live.attempt.taskId
        const attemptId = live.attempt.attemptId
        const contextRead = request.operation
        const folders = input.spaceFolderRuntime
        if (
          request.context === true &&
          contextRead.kind === "file.read" &&
          !contextRead.path.startsWith("/") &&
          folders !== undefined &&
          input.taskQueries !== undefined
        ) {
          const queries = input.taskQueries
          const read = await runHostOperation(
            input,
            Effect.gen(function* () {
              const task = yield* queries.getTask(taskId)
              if (Option.isNone(task)) return null
              return yield* taskFileStartBytes({
                task: task.value,
                path: contextRead.path,
                length: contextRead.length ?? PLACE_CONTEXT_READ_BYTES,
                originFolder: (folderId) =>
                  Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
                    folderId,
                  ).pipe(
                    Effect.flatMap(folders.originAt),
                    Effect.mapError(
                      (cause) =>
                        new Error(
                          cause instanceof Error
                            ? cause.message
                            : "The Space folder could not be read.",
                        ),
                    ),
                  ),
                heldFiles: (holder) => folders.heldFiles(holder),
                liveCopies: (holder) =>
                  liveCopiesOf(holder).pipe(
                    Effect.provideService(
                      SqliteGatewayDatabase,
                      input.sqliteGatewayDatabase,
                    ),
                    Effect.mapError((cause) => new Error(cause.message)),
                  ),
              })
            }).pipe(Effect.orElseSucceed(() => null)),
          )
          return read === null
            ? {
                ok: false,
                code: "failed",
                message: `${contextRead.path} is not in this Task's files.`,
              }
            : {
                ok: true,
                answer: {
                  kind: "file.read",
                  content: Base64.encode(read.content),
                  size: read.size,
                },
              }
        }
        const local =
          input.placesOnly === true
            ? undefined
            : await runHostOperation(
                input,
                TaskPlaceAuthority.use((authority) =>
                  authority.attemptRunsOn(attemptId),
                ).pipe(
                  Effect.map((ranOn) => ranOn?.placeId),
                  Effect.orElseSucceed(() => undefined),
                  Effect.provide(hostOperationContext),
                ),
              )
        const digest =
          request.operation.kind === "mcp.call" &&
          !("spec" in request.operation.server)
            ? leadDigest(
                canonicalJson([
                  request.operation.server,
                  request.operation.name,
                  request.operation.arguments ?? {},
                ]),
              )
            : request.inputDigest
        const intent = (
          phase: "intent" | "result",
          place: {
            readonly placeId: string
            readonly computerId: string
          },
        ) =>
          Effect.gen(function* () {
            if (request.context === true)
              return { disposition: "recorded" as const }
            return yield* recordProgramToolIntent({
              keptRun: phase === "intent" ? input.keptRun : undefined,
              taskId,
              attemptId,
              request: {
                toolCallId: request.toolCallId,
                toolName: request.toolName,
                phase,
                ...(digest === undefined ? {} : { inputDigest: digest }),
              },
              place: {
                placeId: place.placeId,
                computerId: place.computerId,
              },
              crashedRun: input.crashedRun ?? Effect.succeed(null),
            }).pipe(Effect.provide(hostOperationContext))
          })
        const asks = request.placeId
        const inUse =
          asks === undefined
            ? await runHostOperation(input, places.inUse(taskId))
            : undefined
        const current =
          inUse === undefined
            ? undefined
            : inUse.includes("@")
              ? inUse
              : places.ownPlace(inUse)
        const today =
          asks ??
          current ??
          (local === undefined ? undefined : places.ownPlace(local))
        const askedRaw = request.operation
        const admittedToolServer = input.placeHosted?.toolServer
        if (
          request.context === true &&
          askedRaw.kind !== "file.read" &&
          askedRaw.kind !== "file.stat" &&
          askedRaw.kind !== "file.list" &&
          askedRaw.kind !== "file.realpath" &&
          askedRaw.kind !== "session" &&
          !isCodexExecServerStart(askedRaw, input.placeHosted) &&
          !isAdmittedToolServerWarmup(askedRaw, admittedToolServer)
        )
          return {
            ok: false,
            code: "refused",
            message:
              "Context reads may only perform read-only file or session inspections.",
          }
        if (
          (askedRaw.kind === "mcp.call" || askedRaw.kind === "mcp.watch") &&
          "spec" in askedRaw.server &&
          (admittedToolServer === undefined ||
            askedRaw.server.spec.key !== admittedToolServer.key)
        )
          return {
            ok: false,
            code: "refused",
            message:
              "Tool server calls from a Task must reference an admitted server, not a raw server spec.",
          }
        const asked: PlaceOperation =
          askedRaw.kind === "mcp.call"
            ? (() => {
                const { judge: _ignoredJudge, ...rest } = askedRaw
                if (
                  !("spec" in rest.server) ||
                  admittedToolServer === undefined
                )
                  return rest
                const derivedJudge = deriveHarnessToolServerJudge(
                  admittedToolServer,
                  askedRaw,
                )
                return {
                  ...rest,
                  server: { spec: admittedToolServer },
                  ...(derivedJudge === undefined
                    ? {}
                    : { judge: derivedJudge }),
                }
              })()
            : askedRaw.kind === "mcp.watch" &&
                "spec" in askedRaw.server &&
                admittedToolServer !== undefined
              ? { ...askedRaw, server: { spec: admittedToolServer } }
              : askedRaw.kind === "process.start"
                ? (() => {
                    const { judge: _ignoredJudge, ...rest } = askedRaw
                    return rest
                  })()
                : askedRaw
        const handle =
          asked.kind === "mcp.call" &&
          !("spec" in asked.server) &&
          request.context !== true
            ? await runHostOperation(
                input,
                places.handleOf({
                  taskId,
                  attemptId,
                  server: asked.server,
                  name: asked.name,
                  arguments: asked.arguments ?? {},
                  named:
                    request.placeInUse === true ? undefined : request.placeId,
                  today,
                }),
              )
            : undefined
        if (handle?.kind === "refused")
          return { ok: false, code: "refused", message: handle.message }
        const held = handle?.kind === "held" ? handle : undefined
        const placeId =
          held?.place ??
          today ??
          (handle?.kind === "list" ? handle.places[0]?.place : undefined)
        if (placeId === undefined)
          return {
            ok: false,
            code: "refused",
            message:
              "This call names no place and the Task's own place is not known here, so nothing ran.",
          }
        const intendCall = (place: PlaceCallAt) =>
          intent("intent", place).pipe(
            Effect.catchCause(() =>
              Effect.succeed({
                disposition: "interrupted" as const,
                message:
                  "Outer could not record this call before it runs, so it does not run.",
              }),
            ),
          )
        const finishCall = (place: PlaceCallAt) =>
          intent("result", place).pipe(Effect.ignore)
        const callIn = async (
          placeId: string,
          named: string,
          shown: string | undefined,
          journal: PlaceCallJournal,
        ): Promise<PlaceCallResult> => {
          const hosted = input.placeHosted
          const hostedCall =
            hosted !== undefined &&
            !(asked.kind === "mcp.call" && !("spec" in asked.server))
          if (hostedCall) {
            const notHosted = await runHostOperation(
              input,
              hostedCallRefusal({
                places,
                taskId,
                placeId,
                shown,
                tool: request.toolName,
                hosted,
              }),
            )
            if (notHosted !== undefined)
              return { ok: false, code: "refused", message: notHosted }
          }
          let operation = asked
          let pluginServer: PlacePluginServer | undefined
          let pluginPack: PlacePluginPack | undefined
          let pluginData: PlacePluginData | undefined
          let placeTool: PlaceToolCall | undefined
          if (
            asked.kind === "mcp.call" &&
            !("spec" in asked.server) &&
            !(await runHostOperation(input, places.appPlace(taskId, placeId)))
          ) {
            const placeMcp = input.placeMcp
            const declaration = await runHostOperation(
              input,
              places.declarationOf(taskId, placeId),
            )
            if (placeMcp === undefined)
              return {
                ok: false,
                code: "refused",
                message: `This Task's session reaches no tool servers, so nothing ran in ${named}.`,
              }
            if (declaration === null)
              return {
                ok: false,
                code: "refused",
                message: `${named} could not be read for this Task, so nothing ran there.`,
              }
            const offered = await runHostOperation(
              input,
              placeMcp.servers({
                spaceSlug: input.space.space.slug,
                spaceId: input.space.space.id,
                taskId,
                serving: "place",
                off: await runHostOperation(
                  input,
                  places.toolServersOffIn(taskId, placeId),
                ),
                webAccess: await runHostOperation(
                  input,
                  places.webAccessIn(taskId, placeId),
                ),
                place: declaration,
              }),
            )
            const found = placeToolSpecOf({
              server: asked.server,
              name: asked.name,
              executions: offered.executions,
              learned: offered.learned,
              unavailable: offered.unavailable,
              place: named,
            })
            const askedServer =
              "serverId" in asked.server ? asked.server.serverId : undefined
            const elsewhere = (toolName: string) =>
              askedServer === undefined
                ? Promise.resolve("")
                : runHostOperation(
                    input,
                    placesWithTool({
                      places,
                      placeMcp,
                      space: input.space.space,
                      taskId,
                      except: placeId,
                      serverId: askedServer,
                      toolName,
                    }),
                  ).then((having) =>
                    having.length === 0
                      ? " No other place of this Task runs it now."
                      : ` It runs in ${having.join(", ")} now; name one with place.`,
                  )
            if (found.kind === "refused")
              return {
                ok: false,
                code: "refused",
                message: `${found.message}${await elsewhere(asked.name)}`,
              }
            if (found.kind === "plugin" || found.kind === "found") {
              const serverId =
                found.kind === "plugin" ? found.server.serverId : found.spec.key
              const serverName =
                offered.executions.find(
                  (execution) => execution.serverId === serverId,
                )?.serverName ?? serverId
              const listed =
                offered.learned.find((entry) => entry.serverId === serverId)
                  ?.tools ?? []
              const definition = listed.find((tool) => tool.name === found.name)
              placeTool = {
                serverId,
                toolName: found.name,
                listed: definition,
              }
              if (listed.length > 0 && definition === undefined)
                return {
                  ok: false,
                  code: "refused",
                  message: `${serverName} has no tool ${found.name} in ${named}, so nothing ran.${await elsewhere(found.name)}`,
                }
              const targetSchema =
                definition === undefined
                  ? undefined
                  : Option.getOrElse(
                      decodePlaceToolJsonObject(definition.inputSchema),
                      () => ({}),
                    )
              const problems =
                targetSchema === undefined
                  ? []
                  : placeToolArgumentProblems({
                      inputSchema: targetSchema,
                      arguments: asked.arguments ?? {},
                    })
              if (problems.length > 0) {
                const system = systemLabelOfTarget(declaration.target)
                const accepted =
                  targetSchema === undefined
                    ? undefined
                    : acceptedArgumentsSummary(targetSchema)
                const acceptedLine =
                  accepted === undefined
                    ? ""
                    : ` Accepted arguments on ${system}: ${accepted}.`
                return {
                  ok: false,
                  code: "refused",
                  message: `${serverName}'s ${found.name} in ${named} (${system}) does not take these arguments: ${problems.join("; ")}.${acceptedLine} Nothing ran; call it as its definition there says.`,
                }
              }
            }
            operation = {
              ...asked,
              name: found.name,
              server:
                found.kind === "plugin"
                  ? { serverId: found.server.serverId }
                  : { spec: found.spec },
              callId: asked.callId ?? request.toolCallId,
            }
            if (found.kind === "plugin") {
              const serverId = found.server.serverId
              pluginServer = found.server
              pluginPack = (pack, use) =>
                placeMcp.placePack({
                  use,
                  serverId,
                  spaceId: input.space.space.id,
                  taskId,
                  packId: pack.packId,
                  entrypoint: pack.entrypoint,
                })
              const answerData = await runHostOperation(
                input,
                placePluginDataAnswer({
                  personId: input.personId,
                  serverId,
                  taskId,
                }).pipe(Effect.provide(hostOperationContext)),
              )
              pluginData = (callId, params) =>
                Effect.promise(() =>
                  runHostOperation(
                    input,
                    answerData(callId, params).pipe(
                      Effect.provide(hostOperationContext),
                    ),
                  ),
                ).pipe(
                  Effect.flatMap((answered) =>
                    answered.ok
                      ? Effect.succeed(answered.result)
                      : Effect.fail(new Error(answered.message)),
                  ),
                )
            }
          }
          const target =
            placeTool ??
            (asked.kind === "mcp.call" && "serverId" in asked.server
              ? { serverId: asked.server.serverId, toolName: asked.name }
              : undefined)
          const execution =
            target &&
            managedToolExecution(
              input.pluginRuntimeSources ?? [],
              target.serverId,
              target.toolName,
            )
          const route = execution?.route
          if (
            route === "refused" ||
            (route &&
              route !== "device" &&
              request.placeId !== undefined &&
              !request.placeInUse)
          )
            return {
              ok: false,
              code: "refused",
              message:
                "Use this tool in its declared environment through Code Mode.",
            }
          if (route && route !== "device" && route !== "current")
            return {
              ok: false,
              code: "local",
              message: "Use this tool's admitted execution route.",
            }
          const isCurrent = target
            ? currentDynamicTool(input, target.serverId, target.toolName).pipe(
                Effect.provide(hostOperationContext),
              )
            : undefined
          const unavailable =
            "This tool is no longer available to the current Task."
          if (isCurrent && !(await runHostOperation(input, isCurrent)))
            return { ok: false, code: "refused", message: unavailable }
          input.placeCallHanded?.()
          const approvalWait =
            request.toolName === "run" &&
            request.toolCallId.includes(":bridge:")
              ? input.placeSetupWait
              : undefined
          const duringPermission = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            approvalWait
              ? approvalWait("Waiting for command permission").pipe(
                  Effect.andThen(effect),
                  Effect.ensuring(approvalWait(null)),
                )
              : effect
          const answered = await runHostOperation(
            input,
            places.call({
              taskId,
              toolCallId: request.toolCallId,
              placeId,
              localOnly: execution?.localOnly,
              operation,
              pluginServer,
              pluginPack,
              pluginData,
              services: input.placeServices,
              attemptId,
              approvedBy: request.approvedBy,
              context: request.context,
              waiting: input.placeSetupWait,
              judge: {
                local,
                intend: journal.intend,
                authorize: (asked) =>
                  Effect.tryPromise(() =>
                    authorizeHostPermission(
                      {
                        permission: asked.permission,
                        patterns: [...asked.patterns],
                        toolName: request.toolName,
                        metadata: {
                          toolName: request.toolName,
                          ...(asked.permission === "bash"
                            ? { commandChild: true }
                            : {}),
                          programCommand: {
                            callId: request.toolCallId,
                            inputDigest:
                              asked.commandContext && request.inputDigest
                                ? leadDigest(
                                    canonicalJson([
                                      asked.commandContext,
                                      request.inputDigest,
                                    ]),
                                  )
                                : undefined,
                          },
                        },
                      },
                      {
                        placeId: asked.place.placeId,
                        computerId: asked.place.computerId,
                        name: asked.place.spoken,
                        ...(asked.asks === undefined
                          ? {}
                          : { asks: asked.asks }),
                      },
                      placeTool,
                      asked.say,
                      asked.review,
                      asked.scratch,
                    ),
                  ).pipe(
                    duringPermission,
                    Effect.flatMap((decision) =>
                      decision.allowed && isCurrent
                        ? isCurrent.pipe(
                            Effect.map((allowed) =>
                              allowed
                                ? decision
                                : { allowed: false, message: unavailable },
                            ),
                          )
                        : Effect.succeed(decision),
                    ),
                    Effect.orElseSucceed(() => ({
                      allowed: false,
                      message: `${asked.place.name}'s rules could not decide on this call.`,
                    })),
                  ),
                finish: journal.finish,
              },
            }),
          )
          if (hostedCall && !answered.ok)
            await runHostOperation(
              input,
              noteCounterpartFailure({
                places,
                taskId,
                placeId,
                hosted,
                message: answered.message,
              }),
            )
          return answered
        }
        const eachCall: PlaceCallJournal = {
          intend: intendCall,
          finish: finishCall,
        }
        if (handle?.kind !== "list" || handle.places.length < 2) {
          const only = handle?.kind === "list" ? handle.places[0] : undefined
          return withEnded(
            withRecorded(
              await callIn(
                only?.place ?? placeId,
                only?.name ?? held?.name ?? asks ?? inUse ?? local ?? placeId,
                only?.place ?? held?.place ?? asks,
                eachCall,
              ),
              only?.recorded ?? (held === undefined ? [] : [held.recorded]),
            ),
            handle?.kind === "list" ? handle.ended : [],
          )
        }
        const once: PlaceCallOnce = { at: undefined, intended: undefined }
        const sharedCall: PlaceCallJournal = {
          intend: (place) =>
            once.intended === undefined
              ? intendCall(place).pipe(
                  Effect.tap((intended) =>
                    Effect.sync(() => {
                      once.at = place
                      once.intended = intended
                    }),
                  ),
                )
              : Effect.succeed(once.intended),
          finish: () => Effect.void,
        }
        const listed: Array<{
          readonly name: string
          readonly answered: PlaceCallResult
        }> = []
        for (const target of handle.places)
          listed.push({
            name: target.name,
            answered: withRecorded(
              await callIn(target.place, target.name, target.place, sharedCall),
              target.recorded,
            ),
          })
        if (once.at !== undefined)
          await runHostOperation(input, finishCall(once.at))
        return withEnded(
          listedAnswer({ tool: request.toolName, listed }),
          handle.ended,
        )
      }
      case "host.permission.authorize": {
        const { placeId, ...request } = Schema.decodeUnknownSync(
          HostPermissionRequestSchema,
        )(payload)
        if (placeId === undefined) {
          const decided = await authorizeHostPermission(request)
          return decided.message === undefined
            ? { allowed: decided.allowed }
            : { allowed: decided.allowed, message: decided.message }
        }
        const live = input.live
        if (live === undefined)
          return {
            allowed: false,
            message: `A call in ${placeId} is checked only with its Attempt.`,
          }
        const place = await placeOf(live.attempt.taskId, placeId)
        if (place === undefined)
          return {
            allowed: false,
            message: `${placeId} is not a place this Task can use, so the call was refused.`,
          }
        const beyond =
          input.places === undefined
            ? null
            : await runHostOperation(
                input,
                input.places.beyondReach({
                  taskId: live.attempt.taskId,
                  placeId: place.placeId,
                  computerId: place.computerId,
                  permission: request.permission ?? "",
                  patterns: request.patterns ?? [],
                }),
              )
        if (beyond !== null) return { allowed: false, message: beyond }
        const scratch =
          request.permission === "bash" && input.places !== undefined
            ? await runHostOperation(
                input,
                input.places.scratchScope({
                  taskId: live.attempt.taskId,
                  placeId: place.placeId,
                }),
              )
            : undefined
        const decided = await authorizeHostPermission(
          request,
          place,
          undefined,
          undefined,
          undefined,
          scratch,
        )
        const shownBy = request.metadata?.toolCallId
        if (
          decided.allowed &&
          request.permission === "edit" &&
          typeof shownBy === "string" &&
          input.places !== undefined
        )
          await runHostOperation(
            input,
            input.places.admitShown({
              taskId: live.attempt.taskId,
              toolCallId: shownBy,
              placeId: place.placeId,
              patterns: request.patterns ?? [],
            }),
          )
        return decided.message === undefined
          ? { allowed: decided.allowed }
          : { allowed: decided.allowed, message: decided.message }
      }
      case "host.llm.admit":
        if (!hostOperationContext)
          throw new Error("The model authority is unavailable.")
        return await runHostOperation(
          input,
          handleRunnerLlmRpc(input, payload).pipe(
            Effect.provide(hostOperationContext),
            Effect.mapError((refusal) => new Error(refusal.message)),
          ),
        )
      case "host.task_values.invoke":
        return await Effect.runPromise(
          handleRunnerTaskValuesRpc(input, payload),
          input.hostOperationSignal
            ? { signal: input.hostOperationSignal }
            : undefined,
        )
      case "host.program_replay.invoke":
        return await Effect.runPromise(
          handleRunnerProgramReplayRpc(input, payload),
          input.hostOperationSignal
            ? { signal: input.hostOperationSignal }
            : undefined,
        )
      case "host.tool_program.lifecycle.lookup": {
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod[
            "host.tool_program.lifecycle.lookup"
          ],
        )(payload, { onExcessProperty: "error" })
        const expectedOwner = {
          taskId: input.live?.attempt.taskId,
          attemptId: input.live?.attempt.attemptId,
          surfaceId: input.executionSurfaceId,
          runtimeManifestFingerprint:
            input.executionSurfaceRuntimeManifestFingerprint,
        }
        if (
          !input.toolProgramLifecycle ||
          (
            [
              "taskId",
              "attemptId",
              "surfaceId",
              "runtimeManifestFingerprint",
            ] as const
          ).some(
            (key) =>
              !expectedOwner[key] || request.owner[key] !== expectedOwner[key],
          )
        ) {
          return Schema.decodeUnknownSync(
            RunnerRpcResponseResultSchemaByMethod[
              "host.tool_program.lifecycle.lookup"
            ],
          )({
            status: "not_found",
            executionId: request.executionId,
          })
        }
        const execution = await runHostOperation(
          input,
          input.toolProgramLifecycle.get(request.executionId),
        )
        const ownerMatches =
          execution &&
          execution.executionId === request.executionId &&
          execution.owner.taskId === request.owner.taskId &&
          execution.owner.surfaceId === request.owner.surfaceId &&
          execution.owner.runtimeManifestFingerprint ===
            request.owner.runtimeManifestFingerprint
        return Schema.decodeUnknownSync(
          RunnerRpcResponseResultSchemaByMethod[
            "host.tool_program.lifecycle.lookup"
          ],
        )(
          ownerMatches
            ? { status: "found", execution }
            : { status: "not_found", executionId: request.executionId },
          { onExcessProperty: "error" },
        )
      }
      case "host.service-operations.invoke":
        await runHostOperation(
          input,
          assertProcessorHostBridgeIsStaged({
            context: input,
            route: "service_operation",
          }),
        )
        return await handleRunnerProviderRuntimeOperationRpc({
          context: input,
          payload,
          createRpcHandler: createDistributionRunnerRpcHandler,
        })
      case "host.callable.invoke":
        return await Effect.runPromise(
          invokeSelectedRunnerCallable(input, payload, hostOperationContext),
          input.hostOperationSignal
            ? { signal: input.hostOperationSignal }
            : undefined,
        )
      case "host.provider.call":
        await runHostOperation(
          input,
          assertProcessorHostBridgeIsStaged({
            context: input,
            route: "service_operation",
          }),
        )
        return await handleHostProviderCallRpc(input, payload)
      case "host.runtime_pack.call": {
        if (!input.runtimePackBroker) {
          throw new Error(
            "Runtime-pack redemption requires the broker bound to the active Attempt.",
          )
        }
        const request = Schema.decodeUnknownSync(
          RunnerRpcRequestPayloadSchemaByMethod["host.runtime_pack.call"],
        )(payload, { onExcessProperty: "error" })
        return await Effect.runPromise(
          input.runtimePackBroker.handle({
            requestId: request.requestId,
            operation: request.operation,
            request: request.request,
          }),
        )
      }
      default:
        throw new Error(`Unsupported runner host RPC method: ${method}`)
    }
  }
}

type PlacesListed = {
  readonly described: ReadonlyArray<PlaceDescription>
  readonly excepted: ReadonlyArray<PlaceDescription>
}

function placesWithTool(input: {
  readonly places: TaskPlacesApi
  readonly placeMcp: PlaceMcpHost
  readonly space: { readonly slug: string; readonly id: string }
  readonly taskId: string
  readonly except: string
  readonly serverId: string
  readonly toolName: string
}) {
  return Effect.all({
    described: input.places.describe(input.taskId, { machinesOnly: true }),
    excepted: input.places.describe(input.taskId, {
      only: input.except,
      machinesOnly: true,
    }),
  }).pipe(
    Effect.orElseSucceed((): PlacesListed => ({ described: [], excepted: [] })),
    Effect.flatMap(({ described, excepted: [except] }) =>
      Effect.forEach(
        described.filter(
          (place) =>
            place.app === undefined &&
            place.refusal === null &&
            place.placeId !== except?.placeId,
        ),
        (place) =>
          Effect.gen(function* () {
            const declaration = yield* input.places.declarationOf(
              input.taskId,
              place.placeId,
            )
            if (declaration === null) return []
            const there = yield* input.placeMcp.servers({
              spaceSlug: input.space.slug,
              spaceId: input.space.id,
              taskId: input.taskId,
              serving: "place",
              off: yield* input.places.toolServersOffIn(
                input.taskId,
                place.placeId,
              ),
              webAccess: place.webAccess,
              place: declaration,
            })
            if (
              !there.executions.some(
                (execution) => execution.serverId === input.serverId,
              )
            )
              return []
            const listed =
              there.learned.find((entry) => entry.serverId === input.serverId)
                ?.tools ?? []
            return listed.length === 0 ||
              listed.some((tool) => tool.name === input.toolName)
              ? [place.placeId]
              : []
          }).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])),
        { concurrency: "unbounded" },
      ),
    ),
    Effect.map((found) => found.flat()),
    Effect.provideService(HeldMcpPreparations, new Map()),
  )
}

function childTaskState(child: TaskView, parentTaskId: string) {
  const settled = upstreamOf(child, parentTaskId).settlement?.terminalOutcome
  if (settled) return settled.kind
  if (
    child.status === "stopped" &&
    commandAdoptionKey(child.origin.metadata?.taskLabel)
  )
    return "cancel_pending"
  return child.attempts.at(-1)?.status ?? "queued"
}
