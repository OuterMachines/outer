import type { ExecutionSurfaceRuntimePackSupplyBoundary } from "@outer/gate/contracts/execution-surface-placement"
import {
  refreshSpacePluginAccountBearer,
  spacePluginAccountBearer,
} from "#outer/plugins/plugin-accounts"
import { spaceIdOrMain } from "#outer/spaces/designations"
import { spaceAvatarForScreen } from "#outer/spaces/space-avatar"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { personRef } from "@outer/gate/contracts/context-identity"
import { accountSpaceIdOf } from "@outer/gate/contracts/space-rules"
import { OUTER_IDENTITY_PALETTE } from "@outer/gate/contracts/identity-palette"
import {
  VM_SCREEN_ACCENT_VARIABLE,
  VM_SCREEN_AVATAR_VARIABLE,
  VM_SCREEN_PERSON_VARIABLE,
  VM_SCREEN_TIME_ZONE_VARIABLE,
} from "@outer/gate/contracts/vm-setup"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import {
  GatewayEventBus,
  GatewayRequestAuth,
  type GatewayRuntimePlan,
  McpCapabilitiesInputSchema,
  type McpGetPromptInput,
  McpGetPromptInputSchema,
  McpNotificationInputSchema,
  type McpPreflightResult,
  type McpReadResourceInput,
  McpReadResourceInputSchema,
  type McpServerCapabilities,
  McpService,
  type McpServiceApi,
  type McpToolCallInput,
  McpToolCallInputSchema,
  type McpToolCallResult,
  type McpToolContent,
  UsersAuthService,
} from "@outer/gate"
import type { ToolAnnotations } from "@outer/gate/contracts/callable-admission"
import {
  type ManagedMcpServerTool,
  type McpCallingAttempt,
  MCP_SERVER_STOPPED_METHOD,
  type McpRuntimePackResult,
  McpRuntimePackRequestSchema,
  McpServerStoppedRequestSchema,
  RUNTIME_PACK_MCP_METHOD,
} from "@outer/gate/contracts/mcp"
import {
  capturedServices,
  type ServiceOperations,
} from "#outer/effect/captured-services"
import { redactCredentialText } from "#outer/redaction/shared"
import { hostPlaceTarget } from "@outer/services/host-process"
import type { PluginRuntimePackLocator } from "#outer/runtime-packs/plugin-runtime-pack-locator"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { type McpCaller, mcpCallerOf } from "#outer/apps/mcp-caller"
import { callAppPlaceTool } from "#outer/app-places/app-places"
import { HandleService } from "#outer/handles/service"
import type {
  RunnerHostMcpListedPayload,
  RunnerHostMcpListedResult,
  RunnerHostMcpReadPayload,
  RunnerHostMcpReadResult,
  RunnerHostMcpRequestPayload,
  RunnerHostMcpRequestResult,
  SandboxMcpServerExecution,
} from "@outer/services/sandbox"
import type { PlaceDeclaration, PlaceTarget } from "@outer/gate/contracts/place"
import type { UnavailableMcpServer } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import {
  noBuildSentence,
  placeCannot,
  placeHostRefusal,
} from "@outer/gate/contracts/space-places"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { pluginVmSetupRunsOn } from "#outer/vm-setup/plugin-sources"
import { questionFromElicitation } from "@outer/gate/contracts/question"
import { RequestTaskService } from "#outer/task/core/request-task"
import { makeOuterMcpElicitationHost } from "#outer/apps/mcp-elicitation"
import { McpServerHostRequests } from "#outer/apps/mcp-host-requests"
import type {
  GatewayPlaceMcpServer,
  GatewayMcpServerRecord,
} from "#outer/gateway/http/types"
import { listOwnPlaceMcpTools } from "#outer/processor-setup/own-place-mcp"
import {
  McpServerSecrets,
  type McpServerSecretSwap,
} from "#outer/egress/mcp-server-secrets"
import { PLUGIN_DATA_MCP_METHOD } from "@outer/gate/contracts/plugin-data"
import { TRANSCRIPTION_MCP_METHOD } from "@outer/gate/contracts/dictation-transcription"
import { CLASSIFIER_MCP_METHOD } from "@outer/gate/contracts/classifier"
import { IMAGE_MCP_METHOD } from "@outer/gate/contracts/images"
import { answerClassifyRequest } from "#outer/apps/services/classifier-service"
import { answerImageRequest } from "#outer/apps/services/image-service"
import { answerTranscriptionRequest } from "#outer/apps/services/transcription-service"
import { answerPluginDataRequest } from "#outer/plugins/plugin-data"
import { SpaceRuntimeContextMap } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { mcpElicitationResult } from "#outer/apps/mcp-runtime"
import type { PluginScope } from "#outer/plugins/plugin-scope"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { sourceProviderCapabilities } from "#outer/plugins/runtime-source-schema"
import {
  publishedCallableAnnotations,
  TOOL_DISPATCH_PREFIX,
  TOOL_RESULT_MAX_BYTES,
} from "@outer/services/tool"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  Cause,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schedule,
  Schema,
  Scope,
  type Types,
} from "effect"
import { recordTaskArtifact } from "#outer/task/artifacts/record-task-artifact"
import { withinMcpListingDeadline } from "#outer/task/invocation/runtime/sandbox-mcp-run-fields"
import { mcpListingReached } from "#outer/apps/services/mcp-listing-progress"
import { taskArtifactAddress } from "#outer/task/artifacts/task-artifacts"
import { placeInTaskFolder } from "#outer/task/composition/task-folder-file"
import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import { nullableStringField, stringField } from "#outer/gateway/http/fields"
import { openNamedSecret } from "#outer/passwords/vault-service"
import { passwordSiteMatches } from "@outer/gate/contracts/passwords"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { activeRuntimePlanForSpace } from "#outer/runtime/effective-plan"
import { authorizeOuterPermission } from "#outer/runtime/services/permission-authorization"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"
import {
  type McpServerConfig,
  OuterMcpRuntime,
  type OuterMcpRuntimeApi,
} from "#outer/apps/mcp-runtime"
import type {
  CellEgressRemoteMcpServer,
  RemoteMcpCredential,
} from "#outer/egress/cell-egress-remote-mcp"
import { mcpCallPattern } from "#outer/apps/mcp-call-pattern"
import { managedToolExecution } from "#outer/apps/services/managed-tool-execution"
import type { McpInThePlace, McpRequest } from "#outer/apps/services/mcp-calls"
import { OuterAppToolProviderRegistry } from "#outer/apps/tool-provider-registry"
import { listAppToolProviderServersWithPreflightRetry } from "#outer/apps/services/mcp-app-provider-preflight"
import {
  attemptPlannedWithoutMcpServer,
  mcpReviewIsReused,
  requireAdmittedMcpTool,
  untilAttemptEnds,
  watchedByGrant,
} from "#outer/apps/services/mcp-tool-admission"
import {
  emptyMcpServerCapabilities,
  prepareMcpServers,
  spaceMcpPreparationFreshness,
  prepareUserMcpServers,
  runsInPlace,
  remoteMcpServerConfig,
  runtimeMcpServerResponse,
  spaceConfiguresMcp,
} from "#outer/apps/services/mcp-runtime-preparation"

const decodeMcpCapabilitiesInput = Schema.decodeUnknownSync(
  McpCapabilitiesInputSchema,
)
const decodeMcpGetPromptInput = Schema.decodeUnknownSync(
  McpGetPromptInputSchema,
)
const decodeMcpNotificationInput = Schema.decodeUnknownEffect(
  McpNotificationInputSchema,
)
const decodeMcpReadResourceInput = Schema.decodeUnknownSync(
  McpReadResourceInputSchema,
)
const decodeMcpToolCallInput = Schema.decodeUnknownEffect(
  McpToolCallInputSchema,
)
const McpRuntimePlainObjectInputSchema = Schema.Unknown.check(
  Schema.makeFilter((value) => {
    if (!Predicate.isObject(value) || Array.isArray(value)) {
      return "Expected an MCP JSON object"
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      return "Expected a plain MCP JSON object"
    }
    return Object.getOwnPropertySymbols(value).length === 0
      ? undefined
      : "MCP JSON objects cannot contain symbol-keyed fields"
  }),
)
const decodeMcpRuntimePlainObjectInput = Schema.decodeUnknownEffect(
  McpRuntimePlainObjectInputSchema,
)
const decodeMcpRuntimeJsonRecord = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Json),
)
const MCP_TOOL_RESULT_INLINE_BYTE_LIMIT = 64 * 1024
const ImageMimeTypeSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isPattern(/^image\//i),
)
const McpInlineImageContentSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.NonEmptyString,
  mimeType: ImageMimeTypeSchema,
})
const decodeMcpInlineImageContentOption = Schema.decodeUnknownOption(
  McpInlineImageContentSchema,
)
const McpBoundaryRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type McpBoundaryRecord = Schema.Schema.Type<typeof McpBoundaryRecordSchema>
type McpBoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

function decodeMcpRuntimeJsonObject(value: McpBoundaryValue) {
  return Effect.gen(function* () {
    const plainObject = yield* decodeMcpRuntimePlainObjectInput(value)
    return yield* decodeMcpRuntimeJsonRecord(plainObject, {
      onExcessProperty: "error",
    })
  })
}

function decodeMcpToolArguments(input: McpBoundaryValue) {
  if (
    Predicate.hasProperty(input, "arguments") &&
    Object.hasOwn(input, "arguments")
  ) {
    return decodeMcpRuntimeJsonObject(input.arguments)
  }
  if (Predicate.hasProperty(input, "args") && Object.hasOwn(input, "args")) {
    return decodeMcpRuntimeJsonObject(input.args)
  }
  return Effect.succeed({})
}

function decodeMcpNotificationParams(input: McpBoundaryValue) {
  if (
    Predicate.hasProperty(input, "params") &&
    Object.hasOwn(input, "params")
  ) {
    return decodeMcpRuntimeJsonObject(input.params).pipe(Effect.asSome)
  }
  return Effect.succeed(Option.none())
}
type McpStructuredArtifact = {
  type: "task_artifact"
  kind: "tool_output"
  taskId: string
  address: string
  mediaType: string
  contentAddress: string
  sizeBytes: number
  serverId: string
  toolName: string
  runId?: string
  toolCallId?: string
}
type MutableMcpToolContent = {
  type: string
  text?: string
  data?: string
  mimeType?: string
  resource?: McpBoundaryRecord
}
const decodeMcpBoundaryRecordOption = Schema.decodeUnknownOption(
  McpBoundaryRecordSchema,
)
const decodeMcpBoundaryArrayOption = Schema.decodeUnknownOption(
  Schema.Array(Schema.Unknown),
)
const decodeMcpBoundaryStringOption = Schema.decodeUnknownOption(Schema.String)
const emptyMcpBoundaryRecord: McpBoundaryRecord = {}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function compactMcpToolResultContent(input: {
  readonly artifactPath: string
  readonly inTaskFolder: boolean
  readonly sizeBytes: number
  readonly toolName: string
}) {
  return [
    {
      type: "text",
      text: [
        `MCP tool output for "${input.toolName}" exceeded the inline transcript limit.`,
        input.inTaskFolder
          ? `The full result was written to ${input.artifactPath}.`
          : `The full result was kept as the Task artifact ${input.artifactPath}; this place has no Task folder to write it to.`,
        `Size: ${input.sizeBytes} bytes.`,
      ].join(" "),
    },
  ] satisfies McpToolContent[]
}

function mcpResultFileName(input: {
  readonly serverId: string
  readonly toolName: string
  readonly contentAddress: string
}) {
  const part = (value: string) => value.replace(/[^A-Za-z0-9._-]/gu, "_")
  return `${part(input.serverId)}-${part(input.toolName)}-${input.contentAddress.replace(/^sha256:/u, "").slice(0, 12)}.json`
}

function splitMcpToolResultContent(content: ReadonlyArray<McpToolContent>) {
  const inlineImages: McpToolContent[] = []
  const compactableContent: McpToolContent[] = []

  for (const item of content) {
    const image = decodeMcpInlineImageContentOption(item)
    if (Option.isSome(image)) {
      inlineImages.push(image.value)
      continue
    }
    compactableContent.push(item)
  }

  return {
    inlineImages,
    compactableContent,
  }
}

function serializedMcpToolResult(input: {
  readonly result: McpToolCallResult
  readonly content?: ReadonlyArray<McpToolContent>
}) {
  return JSON.stringify(
    {
      serverId: input.result.serverId,
      toolName: input.result.toolName,
      content: input.content ?? input.result.content,
      isError: input.result.isError,
      ...(input.result.structuredContent
        ? { structuredContent: input.result.structuredContent }
        : {}),
    },
    null,
    2,
  )
}

function normalizeMcpToolResult(input: {
  readonly spaceSlug: string
  readonly taskId: string
  readonly runId: string | undefined
  readonly attemptId: string | undefined
  readonly toolCallId: string | undefined
  readonly result: McpToolCallResult
}) {
  return Effect.gen(function* () {
    const { inlineImages, compactableContent } = splitMcpToolResultContent(
      input.result.content,
    )
    const compactableSerialized = serializedMcpToolResult({
      result: input.result,
      content: compactableContent,
    })
    const compactableSerializedBytes = byteLength(compactableSerialized)
    if (compactableSerializedBytes <= MCP_TOOL_RESULT_INLINE_BYTE_LIMIT) {
      return input.result
    }
    const isProgramCall =
      input.toolCallId !== undefined &&
      input.toolCallId.startsWith(`${TOOL_DISPATCH_PREFIX}:`)
    if (isProgramCall) {
      if (
        input.result.structuredContent !== undefined &&
        inlineImages.length === 0 &&
        compactableContent.length === input.result.content.length &&
        compactableContent.every((item) => item.type === "text") &&
        byteLength(serializedMcpToolResult({ result: input.result })) >
          Math.floor(TOOL_RESULT_MAX_BYTES / 2)
      ) {
        return {
          ...input.result,
          content: [],
        } satisfies McpToolCallResult
      }
      return input.result
    }

    const serialized = serializedMcpToolResult({ result: input.result })
    const bytes = new TextEncoder().encode(serialized)
    const artifact = yield* recordTaskArtifact({
      taskId: input.taskId,
      attemptId: input.attemptId,
      mediaType: "application/json",
      bytes,
      summary: `MCP tool output for ${input.result.serverId}.${input.result.toolName}.`,
      role: "tool_output",
    })
    const artifactAddress = taskArtifactAddress(artifact)
    const resultFile = `${MESSAGE_FILES_DIRECTORY}/artifacts/${mcpResultFileName(
      {
        serverId: input.result.serverId,
        toolName: input.result.toolName,
        contentAddress: artifact.contentAddress,
      },
    )}`
    const inTaskFolder = yield* placeInTaskFolder({
      taskId: input.taskId,
      attemptId: input.attemptId,
      path: resultFile,
      bytes,
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "A large MCP result could not be written into the Task's folder; the agent is given its artifact instead.",
          { taskId: input.taskId, cause: cause.message },
        ).pipe(Effect.as(false)),
      ),
    )

    const structuredArtifact: McpStructuredArtifact = {
      type: "task_artifact",
      kind: "tool_output",
      taskId: artifact.taskId,
      address: artifactAddress,
      mediaType: artifact.mediaType,
      contentAddress: artifact.contentAddress,
      sizeBytes: bytes.byteLength,
      serverId: input.result.serverId,
      toolName: input.result.toolName,
    }
    if (input.runId) structuredArtifact.runId = input.runId
    if (input.toolCallId) structuredArtifact.toolCallId = input.toolCallId
    return {
      serverId: input.result.serverId,
      toolName: input.result.toolName,
      content: [
        ...compactMcpToolResultContent({
          artifactPath: inTaskFolder ? resultFile : artifactAddress,
          inTaskFolder,
          sizeBytes: bytes.byteLength,
          toolName: input.result.toolName,
        }),
        ...inlineImages,
      ],
      isError: input.result.isError,
      structuredContent: {
        artifact: structuredArtifact,
      },
    } satisfies McpToolCallResult
  })
}

function spaceModuleDeclaresMcpServer(
  module: GatewayRuntimePlan["spaceModules"][number],
) {
  const composition = resolvedSpaceCompositionFromManifest(
    module.space.manifest,
  )
  return (
    Option.getOrElse(
      decodeMcpBoundaryArrayOption(composition?.mcpServers),
      () => [],
    ).length > 0 ||
    Option.getOrElse(
      decodeMcpBoundaryArrayOption(composition?.managedMcpServers),
      () => [],
    ).length > 0
  )
}

function runtimePlanDeclaresMcpForSpace(input: {
  readonly plan: GatewayRuntimePlan
  readonly spaceSlug: string
}) {
  return input.plan.spaceModules
    .filter((module) => module.space.slug === input.spaceSlug)
    .some(spaceModuleDeclaresMcpServer)
}

function requireFolderBindingsForServerAccess<
  T extends {
    readonly serverId: string
    readonly capabilities: McpServerCapabilities
  },
>(server: T): T {
  const capabilities = server.capabilities
  return {
    ...server,
    capabilities: {
      ...capabilities,
      resources: capabilities.resources.map((resource) => ({
        ...resource,
        folderBindingRequired: true,
      })),
      prompts: capabilities.prompts.map((prompt) => ({
        ...prompt,
        folderBindingRequired: true,
      })),
    },
  }
}

function selectedAppToolProviderServersForSpace(input: {
  readonly personId: string
  readonly spaceId: string
  readonly spaceSlug: string
  readonly waitForProviders: boolean
  readonly mcpCapabilities: ReadonlyArray<McpServerCapabilities>
}) {
  return listAppToolProviderServersWithPreflightRetry(input)
}

function textFromMcpBoundaryValue(value: McpBoundaryValue): string {
  const decodedString = decodeMcpBoundaryStringOption(value)
  if (Option.isSome(decodedString)) return decodedString.value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function mcpToolContent(value: McpBoundaryValue): McpToolContent {
  const source = Option.getOrElse(
    decodeMcpBoundaryRecordOption(value),
    () => emptyMcpBoundaryRecord,
  )
  const type = stringField(source, "type", "text") || "text"
  const content: MutableMcpToolContent = { type }
  const text = decodeMcpBoundaryStringOption(source.text)
  if (Option.isSome(text)) content.text = text.value
  const data = decodeMcpBoundaryStringOption(source.data)
  if (Option.isSome(data)) content.data = data.value
  const mimeType = decodeMcpBoundaryStringOption(source.mimeType)
  if (Option.isSome(mimeType)) content.mimeType = mimeType.value
  const resource = decodeMcpBoundaryRecordOption(source.resource)
  if (Option.isSome(resource)) content.resource = resource.value
  if (
    !Object.hasOwn(source, "text") &&
    !Object.hasOwn(source, "data") &&
    !Object.hasOwn(source, "resource") &&
    type === "text"
  ) {
    content.text = textFromMcpBoundaryValue(value)
  }
  return content
}

export class McpRequestRefused extends Data.TaggedError("McpRequestRefused")<{
  readonly code: "task_required" | "call_not_approved" | "read_not_offered"
  readonly message: string
}> {}

type McpCallPermissionMetadata = {
  readonly taskId: string
  readonly attemptId: string
  readonly toolName: string
  toolCallId?: string
}

function authorizeMcpCall(input: {
  readonly caller: McpCaller
  readonly serverId: string
  readonly toolName: string
  readonly args: McpBoundaryRecord
  readonly toolCallId: string | undefined
  readonly annotations: ToolAnnotations
}) {
  return Effect.gen(function* () {
    const reused = yield* mcpReviewIsReused({
      personId: input.caller.personId,
      serverId: input.serverId,
    })
    const metadata: McpCallPermissionMetadata = {
      taskId: input.caller.taskId,
      attemptId: input.caller.attemptId,
      toolName: `mcp:${input.serverId}.${input.toolName}`,
    }
    if (input.toolCallId !== undefined) metadata.toolCallId = input.toolCallId
    const authorization = yield* authorizeOuterPermission({
      eventBus: yield* GatewayEventBus,
      request: {
        personId: input.caller.personId,
        permission: "mcp",
        patterns: [
          mcpCallPattern({
            serverId: input.serverId,
            toolName: input.toolName,
            arguments: input.args,
          }),
        ],
        title: "MCP call",
        message: `${input.serverId}: ${input.toolName}`,
        source: "mcp_call",
        metadata,
      },
      annotations: input.annotations,
      ...(reused ? { reusesReviewsOf: input.serverId } : {}),
    })
    if (!authorization.allowed)
      return yield* new McpRequestRefused({
        code: "call_not_approved",
        message:
          authorization.message ?? "The place did not approve this MCP call.",
      })
    return yield* Effect.void
  })
}

const McpServerToolResultSchema = Schema.Struct({
  content: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
})
const isKnownMcpContent = Schema.is(
  Schema.Struct({
    type: Schema.Literals(["text", "image", "audio", "resource"]),
  }),
)

function serverToolContent(item: { readonly [key: string]: Schema.Json }) {
  return isKnownMcpContent(item)
    ? item
    : { type: "text", text: JSON.stringify(item) }
}

function fromPlace<S extends Schema.Top>(
  place: McpInThePlace | undefined,
  request: McpRequest,
  schema: S,
) {
  return Effect.gen(function* () {
    if (place === undefined || !(yield* place.serves(request.serverId)))
      return Option.none<S["Type"]>()
    const answered = yield* place.perform(request)
    return Option.some(
      yield* Schema.decodeUnknownEffect(schema)(answered).pipe(
        Effect.mapError(
          () =>
            new Error(
              `The MCP server ${request.serverId} answered ${request.method} with a result Outer does not read.`,
            ),
        ),
      ),
    )
  })
}

export function callMcpTool(input: McpToolCallInput, place?: McpInThePlace) {
  return Effect.gen(function* () {
    const args = yield* decodeMcpToolArguments(input)
    const decoded = yield* decodeMcpToolCallInput(input)
    const caller = yield* mcpCallerOf(decoded.attempt)
    const serverId = stringField(decoded, "serverId")
    const toolName = stringField(decoded, "toolName")
    const spaceSlug = stringField(decoded, "spaceSlug", caller.spaceId)
    const taskId = caller.taskId
    const attemptId = caller.attemptId
    const runId = nullableStringField(decoded, "runId") ?? undefined
    const threadId = nullableStringField(decoded, "threadId") ?? undefined
    const chatJid = nullableStringField(decoded, "chatJid") ?? undefined
    const toolCallId = nullableStringField(decoded, "toolCallId") ?? undefined
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    const appTools = yield* OuterAppToolProviderRegistry
    const actor = personRef(personId)
    const spaceId = caller.spaceId
    const appTool = yield* appTools.hasServer({
      personId,
      serverId,
      spaceSlug,
      spaceId,
    })
    const execution = managedToolExecution(
      yield* listActiveGatewayPluginRuntimeSourcesForUser(personId, {
        scope: yield* pluginScopeForSpace({ personId, spaceId }),
      }),
      serverId,
      toolName,
    )
    const route = execution?.route
    const unavailable = () =>
      new McpRequestRefused({
        code: "call_not_approved",
        message:
          "This tool cannot run outside its admitted execution environment.",
      })
    if (route === "job" || route === "refused" || (route && appTool))
      return yield* unavailable()
    if (
      (execution?.route === "gateway" && !place?.hosts(serverId, true)) ||
      ((execution?.route === "current" || execution?.route === "device") &&
        !place?.hosts(serverId, execution.localOnly))
    )
      return yield* unavailable()
    const normalize = (result: {
      readonly content: ReadonlyArray<McpBoundaryValue>
      readonly isError?: boolean | undefined
      readonly structuredContent?: McpToolCallResult["structuredContent"]
    }) =>
      normalizeMcpToolResult({
        spaceSlug,
        taskId,
        runId,
        attemptId,
        toolCallId,
        result: {
          serverId,
          toolName,
          content: result.content.map(mcpToolContent),
          isError: result.isError ?? false,
          ...(result.structuredContent === undefined
            ? {}
            : { structuredContent: result.structuredContent }),
        },
      }).pipe(
        Effect.map((normalized) => ({
          normalized,
          isError: result.isError ?? false,
        })),
      )
    const callAppTool = appTools
      .callTool({
        personId,
        spaceSlug,
        spaceId,
        serverId,
        toolName,
        args,
        runId,
        threadId,
        chatJid,
      })
      .pipe(Effect.flatMap(normalize))
    const callServer = Effect.gen(function* () {
      const handleService = yield* Effect.serviceOption(HandleService)
      if ((!route || route === "handle") && Option.isSome(handleService)) {
        const handled = yield* handleService.value.callGatewayHandleTool({
          explicitHandle: route === "handle",
          personId: caller.personId,
          spaceId,
          taskId,
          attemptId,
          serverId,
          toolName,
          args,
          toolCallId,
        })
        if (Option.isSome(handled)) return yield* normalize(handled.value)
      }
      if (route === "handle") return yield* unavailable()
      const performed = yield* fromPlace(
        place,
        {
          serverId,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        },
        McpServerToolResultSchema,
      )
      if (Option.isSome(performed))
        return yield* normalize({
          ...performed.value,
          content: performed.value.content.map(serverToolContent),
        })
      if (route !== undefined) return yield* unavailable()
      const prepared = yield* prepareMcpServers(spaceSlug, { taskId, spaceId })
      return yield* normalize(
        yield* (yield* OuterMcpRuntime).callTool({
          personId,
          spaceId: prepared.spaceId,
          rulesVersion: prepared.rulesVersion,
          serverId,
          toolName,
          args,
          runId,
          threadId,
          chatJid,
          caller,
          addressee: { kind: "person", principals: [actor] },
        }),
      )
    })
    const authorize = (annotations: ToolAnnotations) =>
      authorizeMcpCall({
        caller,
        serverId,
        toolName,
        args,
        toolCallId,
        annotations,
      })
    const run = appTool ? callAppTool : callServer
    const admission = { caller, serverId, toolName }
    const admitted = yield* requireAdmittedMcpTool(admission).pipe(
      Effect.catch(() =>
        prepareSpaceMcpUnlessConfigured({
          personId: caller.personId,
          spaceId,
          taskId,
        }).pipe(Effect.andThen(requireAdmittedMcpTool(admission))),
      ),
    )
    return (yield* untilAttemptEnds(
      yield* watchedByGrant(caller.attemptId),
      Effect.gen(function* () {
        const appPlaced = yield* !route || route === "app"
          ? callAppPlaceTool({
              taskId,
              attemptId,
              localOnly: execution?.localOnly,
              serverId,
              toolName,
              args,
              toolCallId,
            })
          : Effect.succeed(Option.none())
        if (Option.isSome(appPlaced)) {
          const normalized = yield* normalizeMcpToolResult({
            spaceSlug,
            taskId,
            runId,
            attemptId,
            toolCallId,
            result: {
              serverId,
              toolName,
              content: appPlaced.value.content.map(mcpToolContent),
              isError: appPlaced.value.isError ?? false,
            },
          })
          return { normalized }
        }
        if (route === "app") return yield* unavailable()
        return yield* authorize(
          publishedCallableAnnotations(admitted.callable),
        ).pipe(Effect.andThen(run))
      }),
    )).normalized
  })
}

function refuseMcpRead(input: {
  readonly taskId?: string | undefined
  readonly attempt?: McpCallingAttempt | undefined
}) {
  return input.taskId === undefined && input.attempt === undefined
    ? Effect.fail(
        new McpRequestRefused({
          code: "task_required",
          message: "MCP reads require the calling Task and Attempt.",
        }),
      )
    : Effect.fail(
        new McpRequestRefused({
          code: "read_not_offered",
          message: "MCP resources and prompts are not offered to Tasks.",
        }),
      )
}

function readMcpResource(input: McpReadResourceInput) {
  return refuseMcpRead(decodeMcpReadResourceInput(input))
}

function getMcpPrompt(input: McpGetPromptInput) {
  return refuseMcpRead(decodeMcpGetPromptInput(input))
}
const PlaceMcpElicitParamsSchema = Schema.Struct({
  message: Schema.String,
  requestedSchema: Schema.Unknown,
  mode: Schema.optional(Schema.String),
  _meta: Schema.optional(Schema.Unknown),
})

function placeMcpServerOwner(input: {
  readonly personId: string
  readonly serverId: string
  readonly scope?: PluginScope
}) {
  return listActiveGatewayPluginRuntimeSourcesForUser(
    input.personId,
    input.scope === undefined ? {} : { scope: input.scope },
  ).pipe(
    Effect.map((sources) =>
      sources.find((source) =>
        sourceProviderCapabilities(source, "managed_mcp_server").some(
          (capability) =>
            Predicate.hasProperty(capability, "serverId") &&
            typeof capability.serverId === "string" &&
            capability.serverId.trim().toLowerCase() ===
              input.serverId.toLowerCase(),
        ),
      ),
    ),
  )
}

export function placePluginDataAnswer(input: {
  readonly personId: string
  readonly serverId: string
  readonly taskId: string
}) {
  return placeMcpServerOwner(input).pipe(
    Effect.map(
      (owner) => (callId: string, params: Schema.Json | undefined) =>
        answerPluginDataRequest({
          pluginId: owner?.pluginId,
          taskId: input.taskId,
          callId,
          params,
        }),
    ),
  )
}

type PlaceMcpRuntimePacks = {
  readonly target: PlaceTarget | undefined
  readonly supplyBoundary: ExecutionSurfaceRuntimePackSupplyBoundary
  readonly locate: PluginRuntimePackLocator
  readonly session?: Scope.Scope | undefined
}

type HeldPlacePacks = Map<string, Scope.Closeable>

function answerRuntimePackRequest(input: {
  readonly owner: GatewayPluginArtifactRuntimeSource | undefined
  readonly caller: McpCaller
  readonly callId: string
  readonly params: unknown
  readonly runtimePacks: PlaceMcpRuntimePacks
  readonly heldPacks: HeldPlacePacks
}) {
  return Effect.gen(function* () {
    const owner = input.owner
    if (owner === undefined)
      return yield* Effect.fail(
        new Error(
          "Only a plugin's own MCP server reaches its plugin's runtime packs.",
        ),
      )
    const request = yield* Schema.decodeUnknownEffect(
      McpRuntimePackRequestSchema,
    )(input.params, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        () =>
          new Error(
            "A runtime pack request names only its call, a pack and that pack's entrypoint.",
          ),
      ),
    )
    if (request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("A runtime pack request answers only its own call."),
      )
    const runtimePacks = input.runtimePacks
    if (runtimePacks.supplyBoundary !== "full_computer")
      return yield* Effect.fail(
        new Error(
          "This place is a VM or container, which runs no runtime pack of the Gateway's store: its plugins' pieces come from its own VM setup.",
        ),
      )
    if (runtimePacks.target !== hostPlaceTarget())
      return yield* Effect.fail(
        new Error(
          "This place is not on the Gateway's computer, so the Gateway's runtime packs do not reach it.",
        ),
      )
    if (runtimePacks.session === undefined)
      return yield* Effect.fail(
        new Error(
          "A runtime pack is kept for a server only while its Task's session is open.",
        ),
      )
    const use = yield* Scope.fork(runtimePacks.session)
    const location = yield* runtimePacks
      .locate(
        {
          pluginId: owner.pluginId,
          sources: [owner],
          spaceId: input.caller.spaceId,
          operationId: `mcp-runtime-pack.${owner.pluginId}.${input.callId}`,
        },
        { packId: request.packId, entrypoint: request.entrypoint },
        use,
      )
      .pipe(Effect.onError(() => Scope.close(use, Exit.void)))
    if (input.heldPacks.has(location.path)) yield* Scope.close(use, Exit.void)
    else input.heldPacks.set(location.path, use)
    const answered: RunnerHostMcpRequestResult = {
      ok: true,
      result: {
        path: location.path,
        version: location.version,
        readPaths: [...location.readPaths],
      },
    }
    return answered
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "runtime_pack_refused",
        message: cause.message,
      }),
    ),
  )
}

const STOPPED_REASON_LINES = 5
const STOPPED_REASON_LINE_LENGTH = 300

function answerServerStopped(input: {
  readonly serverId: string
  readonly personId: string
  readonly caller: McpCaller
  readonly callId: string
  readonly params: unknown
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      McpServerStoppedRequestSchema,
    )(input.params, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        () =>
          new Error(
            "A stopped server's report names only its call and what the server wrote.",
          ),
      ),
    )
    if (request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("A stopped server's report answers only its own call."),
      )
    const held = yield* Effect.serviceOption(McpServerSecrets)
    const swaps = Option.isNone(held)
      ? []
      : yield* held.value.swaps({
          personId: input.personId,
          spaceId: input.caller.spaceId,
        })
    const withoutSecrets = swaps.reduce(
      (text, swap) =>
        text
          .split(Redacted.value(swap.secret))
          .join("[redacted]")
          .split(swap.placeholder)
          .join("[redacted]"),
      redactCredentialText(request.output),
    )
    yield* Effect.logWarning("A place MCP server stopped before it answered.", {
      serverId: input.serverId,
      taskId: input.caller.taskId,
      output: withoutSecrets,
    })
    const reason = withoutSecrets
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .slice(-STOPPED_REASON_LINES)
      .map((line) =>
        line.length > STOPPED_REASON_LINE_LENGTH
          ? `${line.slice(0, STOPPED_REASON_LINE_LENGTH)}…`
          : line,
      )
      .join(" ")
    const answered: RunnerHostMcpRequestResult = {
      ok: true,
      result: { reason },
    }
    return answered
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "server_stopped_refused",
        message: cause.message,
      }),
    ),
  )
}

export function answerPlaceMcpRequest(
  input: RunnerHostMcpRequestPayload & {
    readonly attempt: McpCallingAttempt
  },
  runtimePacks: PlaceMcpRuntimePacks,
  heldPacks: HeldPlacePacks,
  runnerPlace?: string,
) {
  return Effect.gen(function* () {
    const caller = yield* mcpCallerOf(input.attempt)
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    if (input.method === "elicitation/create") {
      const params = yield* Schema.decodeUnknownEffect(
        PlaceMcpElicitParamsSchema,
      )(input.params)
      const asked = questionFromElicitation(params.requestedSchema)
      if (
        asked === undefined ||
        (params.mode !== undefined && params.mode !== "form")
      ) {
        const declined: RunnerHostMcpRequestResult = {
          ok: true,
          result: { action: "decline" },
        }
        return declined
      }
      const interactions = yield* RequestTaskService
      const reply = yield* makeOuterMcpElicitationHost(
        interactions,
        yield* GatewayEventBus,
      )
        .request({
          personId,
          serverId: input.serverId,
          serverName: input.serverName,
          message: params.message,
          fields: asked.fields,
          types: asked.types,
          caller,
          meta: params._meta,
          addressee: { kind: "person", principals: [personRef(personId)] },
        })
        .pipe(
          Effect.provideService(RequestTaskService, interactions),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.succeed({ decision: "cancel" as const }),
          ),
        )
      const answered: RunnerHostMcpRequestResult = {
        ok: true,
        result: yield* decodeMcpRuntimeJsonRecord(
          yield* mcpElicitationResult(reply),
        ),
      }
      return answered
    }
    const spaceScope = yield* pluginScopeForSpace({
      spaceId: caller.spaceId,
      personId,
    })
    const userServerOverride = yield* (yield* OuterMcpRepository)
      .listMcpServers({ personId })
      .pipe(
        Effect.map((servers) =>
          servers.some(
            (server) =>
              server.serverId === input.serverId &&
              server.ownerPluginId === undefined &&
              (server.source === undefined || server.source === "user"),
          ),
        ),
        Effect.orElseSucceed(() => false),
      )
    const owner = userServerOverride
      ? undefined
      : yield* placeMcpServerOwner({
          personId,
          serverId: input.serverId,
          scope: spaceScope,
        })
    const ownerPluginId = owner?.pluginId
    if (input.method === MCP_SERVER_STOPPED_METHOD)
      return yield* answerServerStopped({
        serverId: input.serverId,
        personId,
        caller,
        callId: input.callId,
        params: input.params,
      })
    if (input.method === RUNTIME_PACK_MCP_METHOD)
      return yield* answerRuntimePackRequest({
        owner,
        caller,
        callId: input.callId,
        params: input.params,
        runtimePacks,
        heldPacks,
      })
    if (input.method === PLUGIN_DATA_MCP_METHOD)
      return yield* answerPluginDataRequest({
        pluginId: ownerPluginId,
        taskId: caller.taskId,
        callId: input.callId,
        params: input.params,
      })
    if (input.method === TRANSCRIPTION_MCP_METHOD)
      return yield* answerTranscriptionRequest({
        personId,
        spaceId: caller.spaceId,
        taskId: caller.taskId,
        attemptId: caller.attemptId,
        runnerPlace,
        callId: input.callId,
        params: input.params,
      })
    if (input.method === IMAGE_MCP_METHOD)
      return yield* answerImageRequest({
        personId,
        spaceId: caller.spaceId,
        taskId: caller.taskId,
        attemptId: caller.attemptId,
        runnerPlace,
        callId: input.callId,
        params: input.params,
      })
    if (input.method === CLASSIFIER_MCP_METHOD)
      return yield* answerClassifyRequest({
        personId,
        spaceId: caller.spaceId,
        callId: input.callId,
        params: input.params,
      })
    const hostRequests = yield* Effect.serviceOption(McpServerHostRequests)
    if (Option.isNone(hostRequests)) {
      const missing: RunnerHostMcpRequestResult = {
        ok: false,
        code: "method_not_found",
        message: `Method not found: ${input.method}`,
      }
      return missing
    }
    return yield* hostRequests.value
      .handle({
        personId,
        serverId: input.serverId,
        ownerPluginId,
        callId: input.callId,
        caller,
        method: input.method,
        params: input.params,
      })
      .pipe(
        Effect.map(
          (result): RunnerHostMcpRequestResult => ({ ok: true, result }),
        ),
        Effect.catchTag("McpHostRequestRefused", (refused) =>
          Effect.succeed<RunnerHostMcpRequestResult>({
            ok: false,
            code: refused.code,
            message: refused.message,
          }),
        ),
      )
  })
}

function heldServerSecrets(input: {
  readonly servers: ReadonlyArray<GatewayMcpServerRecord>
  readonly personId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const held = yield* Effect.serviceOption(McpServerSecrets)
    if (Option.isNone(held)) return []
    const opened: Array<Omit<McpServerSecretSwap, "placeholder">> = []
    for (const server of input.servers)
      for (const entry of server.secretEnv ?? []) {
        const custody = server.custodySpaceId
        if (custody === undefined) {
          yield* Effect.logWarning(
            "An MCP server names a token, but the server belongs to no Space here; it starts without that variable.",
            { serverId: server.serverId, secret: entry.secret },
          )
          continue
        }
        const swap = yield* openNamedSecret({
          spaceId: custody,
          name: entry.secret,
          use: (saved, secret) =>
            Effect.succeed({
              serverId: server.serverId,
              name: entry.name,
              secret,
              hosts: (server.apiHosts ?? []).filter((host) =>
                passwordSiteMatches(host, saved.site),
              ),
            }),
        }).pipe(
          Effect.map(Option.some),
          Effect.catchTag("PasswordRefused", (refusal) =>
            Effect.logWarning(
              "An MCP server names a token the Passwords vault could not open; it starts without that variable.",
              {
                serverId: server.serverId,
                secret: entry.secret,
                reason: refusal.message,
              },
            ).pipe(
              Effect.as(
                Option.none<Omit<McpServerSecretSwap, "placeholder">>(),
              ),
            ),
          ),
        )
        if (Option.isNone(swap)) continue
        if (swap.value.hosts.length === 0) {
          yield* Effect.logWarning(
            "An MCP server names a token saved for a site none of its apiHosts is on; it starts without that variable.",
            { serverId: server.serverId, secret: entry.secret },
          )
          continue
        }
        opened.push(swap.value)
      }
    return yield* held.value.hold({
      personId: input.personId,
      spaceId: input.spaceId,
      swaps: opened,
    })
  })
}

const screenVariables = (input: {
  readonly spaceId: string
  readonly personId: string
}) =>
  Effect.gen(function* () {
    const rules = yield* SpaceRulesStore
    const space = yield* rules.current(input.spaceId)
    const person = yield* rules.current(
      accountSpaceIdOf(personRef(input.personId)),
    )
    const accent = OUTER_IDENTITY_PALETTE.find(
      (color) => color.id === space.file.color,
    )
    const known = [
      [VM_SCREEN_ACCENT_VARIABLE, accent?.value],
      [
        VM_SCREEN_AVATAR_VARIABLE,
        yield* spaceAvatarForScreen(space.file.avatar),
      ],
      [VM_SCREEN_PERSON_VARIABLE, person.file.person?.name],
      [
        VM_SCREEN_TIME_ZONE_VARIABLE,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ],
    ] as const
    return Object.fromEntries(
      known.flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value]],
      ),
    )
  }).pipe(Effect.orElseSucceed(() => ({})))

const ScreenServerSchema = Schema.Struct({
  name: Schema.String,
  targets: Schema.Array(Schema.Struct({ target: Schema.String })),
  needs: Schema.Array(Schema.String),
  screenLook: Schema.optional(Schema.Literal(true)),
})

function operatesScreen(
  place: GatewayPlaceMcpServer | undefined,
): place is GatewayPlaceMcpServer {
  return (
    place !== undefined &&
    place.screenLook !== true &&
    (place.needs ?? []).includes("screen")
  )
}

function screenToolsElsewhere(input: {
  readonly personId: string
  readonly target: PlaceTarget
  readonly inSpace: ReadonlySet<string>
}) {
  return listActiveGatewayPluginRuntimeSourcesForUser(input.personId).pipe(
    Effect.map((sources) => [
      ...new Set(
        sources.flatMap((source) =>
          sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
            (capability) =>
              Option.match(
                Schema.decodeUnknownOption(ScreenServerSchema)(capability),
                {
                  onNone: () => [],
                  onSome: (server) =>
                    server.screenLook !== true &&
                    server.needs.includes("screen") &&
                    server.targets.some(
                      ({ target }) => target === input.target,
                    ) &&
                    !input.inSpace.has(server.name)
                      ? [server.name]
                      : [],
                },
              ),
          ),
        ),
      ),
    ]),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )
}

function noScreenToolsLine(input: {
  readonly personId: string
  readonly place: Pick<PlaceDeclaration, "target" | "cannot" | "displayName">
  readonly spaceScreenServers: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const opening = `No tool in this Task can see or use the screen of ${input.place.displayName}.`
    const advice =
      "Do not ask your person to open, click or approve anything on that screen in its place: unless it is the computer in front of them, they cannot see it either. Tell them what would give you the tools."
    if (input.spaceScreenServers.length > 0) return `${opening} ${advice}`
    if (placeCannot(input.place, ["screen"]) !== undefined) return undefined
    const elsewhere = yield* screenToolsElsewhere({
      personId: input.personId,
      target: input.place.target,
      inSpace: new Set(input.spaceScreenServers),
    })
    const remedy =
      elsewhere.length === 0
        ? `No plugin installed for this Space's person offers computer use for ${input.place.target}.`
        : `${elsewhere.join(" or ")} would give them to this Space's next Task once your person turns it on in this Space's plugins.`
    return `${opening} ${remedy} ${advice}`
  })
}

type ServedPlace = Pick<
  PlaceDeclaration,
  "target" | "cannot" | "folders" | "displayName"
> & { readonly placeId?: string }

function runsSpaceVms(place: ServedPlace | undefined) {
  return Effect.gen(function* () {
    const placeId = place?.placeId
    if (placeId === undefined || !pluginVmSetupRunsOn(place?.target))
      return false
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isNone(attachments)) return false
    const offered = yield* attachments.value.declarations
    return [...offered.values()].some(
      (declared) =>
        declared.placeId === placeId && declared.confinement === "vm_confined",
    )
  }).pipe(Effect.orElseSucceed(() => false))
}

export function taskPlaceMcpServers(input: {
  readonly spaceSlug: string
  readonly spaceId: string
  readonly taskId: string | undefined
  readonly serving?: "place" | "gateway" | undefined
  readonly off?: ReadonlyArray<string>
  readonly webAccess?: boolean | undefined
  readonly place: ServedPlace | undefined
}) {
  return Effect.gen(function* () {
    const prepared = yield* prepareMcpServers(input.spaceSlug, {
      taskId: input.taskId,
      spaceId: input.spaceId,
    })
    const servers = prepared.servers.filter(
      (server) =>
        server.enabled &&
        runsInPlace(server) &&
        (input.serving === undefined ||
          (server.place?.gateway === true) === (input.serving === "gateway")),
    )
    const runtime = yield* OuterMcpRuntime
    const personId = yield* (yield* UsersAuthService).currentPersonId()
    const learnedFor = (serverId: string) =>
      Effect.gen(function* () {
        const at = {
          personId,
          spaceId: input.spaceId,
          serverId,
          target: input.place?.target ?? "",
        }
        const current = yield* runtime.placeTools(at)
        const offered = current ?? (yield* runtime.lastKnownPlaceTools(at))
        learned.push({ serverId, tools: offered ?? [] })
        return { known: current !== undefined, offered }
      })
    const placeholders = yield* heldServerSecrets({
      servers: servers.filter(
        (server) => server.place === undefined && server.command,
      ),
      personId,
      spaceId: input.spaceId,
    })
    const executions: Array<SandboxMcpServerExecution> = []
    const unavailable: Array<UnavailableMcpServer> = []
    const learned: Array<{
      readonly serverId: string
      readonly tools: ReadonlyArray<ManagedMcpServerTool>
    }> = []
    const off = new Set(input.off ?? [])
    const inSpaceVm = servers.some(
      (server) => server.place?.runsIn === "space-vms",
    )
      ? yield* runsSpaceVms(input.place)
      : false
    for (const server of servers) {
      const place = server.place
      if (place?.handles?.scope === "gateway") continue
      if (place?.runsIn === "space-vms" && !inSpaceVm) continue
      if (off.has(server.serverId)) {
        if (place?.screenLook !== true)
          unavailable.push({
            serverId: server.serverId,
            serverName: server.displayName,
            reason: `it is switched off in ${input.place?.displayName ?? "this place"} in this Space's settings.`,
          })
        continue
      }
      if (place === undefined) {
        if (!server.command) continue
        const execution: Types.Mutable<SandboxMcpServerExecution> = {
          serverId: server.serverId,
          serverName: server.displayName,
          command: server.command,
          arguments: [...server.args],
          environment: {
            ...server.env,
            ...Object.fromEntries(
              placeholders.flatMap((swap) =>
                swap.serverId === server.serverId
                  ? [[swap.name, swap.placeholder] as const]
                  : [],
              ),
            ),
          },
        }
        if (!(yield* learnedFor(server.serverId)).known) {
          execution.listTools = true
          execution.toolsUnknown = true
        }
        executions.push(execution)
        continue
      }
      const entry = place.targets.find(
        (candidate) => candidate.target === input.place?.target,
      )
      const notHosted =
        input.place === undefined
          ? noBuildSentence([], undefined)
          : placeHostRefusal(
              {
                targets: place.targets.map((candidate) => candidate.target),
                needs: place.needs ?? [],
              },
              input.place,
            )
      if (entry === undefined || notHosted !== undefined) {
        if (place.screenLook === true) continue
        unavailable.push({
          serverId: server.serverId,
          serverName: server.displayName,
          reason:
            notHosted ??
            noBuildSentence(
              place.targets.map((candidate) => candidate.target),
              input.place,
            ),
        })
        continue
      }
      const declaredTools = place.tools ?? []
      if (
        input.webAccess === false &&
        declaredTools.length > 0 &&
        declaredTools.every((tool) => tool.web === true)
      ) {
        unavailable.push({
          serverId: server.serverId,
          serverName: server.displayName,
          reason: `web access is off in ${input.place?.displayName ?? "this place"} (enable in Space settings).`,
        })
        continue
      }
      const execution: Types.Mutable<SandboxMcpServerExecution> = {
        serverId: server.serverId,
        serverName: server.displayName,
        entryPath: entry.entryHostPath,
        packageRootHostPath: place.packageRootHostPath,
        arguments: [...place.args],
        environment: {
          ...place.environment,
          ...(place.screenLook === true
            ? yield* screenVariables({ spaceId: input.spaceId, personId })
            : {}),
        },
      }
      if (place.serves !== undefined) execution.serves = place.serves
      if (place.describes !== undefined) execution.describes = place.describes
      if (place.wake !== undefined) execution.wake = place.wake
      if (place.handles !== undefined) execution.handles = place.handles
      if (
        place.runtimePacks !== undefined &&
        input.place?.target === hostPlaceTarget() &&
        input.place.folders.supports.includes("on_disk")
      )
        execution.runtimePacks = place.runtimePacks
      const offered =
        place.screenLook === true || place.tools !== undefined
          ? undefined
          : yield* learnedFor(server.serverId)
      if (place.screenLook === true) execution.listTools = true
      else if (offered !== undefined && !offered.known) {
        if (execution.runtimePacks === undefined) {
          execution.listTools = true
          execution.toolsUnknown = true
        } else {
          const listing = yield* learnOwnPlaceMcpTools({
            personId,
            spaceId: input.spaceId,
            serverId: server.serverId,
            target: input.place?.target ?? "",
            server: place,
          })
          if (!listing.learned && offered.offered === undefined) {
            unavailable.push({
              serverId: server.serverId,
              serverName: server.displayName,
              reason: `It did not list its tools for this run (${listing.reason}), so none are offered; a later run tries again.`,
            })
            continue
          }
          if (
            listing.learned &&
            !sameMcpTools(
              offered.offered,
              yield* runtime.placeTools({
                personId,
                spaceId: input.spaceId,
                serverId: server.serverId,
                target: input.place?.target ?? "",
              }),
            )
          )
            execution.toolsLearnedAfterAdmission = true
        }
      }
      executions.push(execution)
    }
    const screenServers = servers.filter((server) =>
      operatesScreen(server.place),
    )
    const offersScreen = executions.some((execution) =>
      screenServers.some((server) => server.serverId === execution.serverId),
    )
    const noScreen =
      input.place === undefined || offersScreen
        ? undefined
        : yield* noScreenToolsLine({
            personId,
            place: input.place,
            spaceScreenServers: screenServers.map(
              (server) => server.displayName,
            ),
          })
    const toolCounts = executions.map((execution) => {
      const listed = learned.find(
        (entry) => entry.serverId === execution.serverId,
      )
      const declared = servers.find(
        (server) => server.serverId === execution.serverId,
      )?.place?.tools
      const offered = (tools: ReadonlyArray<ManagedMcpServerTool>) =>
        input.webAccess === false
          ? tools.filter((tool) => tool.web !== true).length
          : tools.length
      return {
        serverId: execution.serverId,
        serverName: execution.serverName,
        tools:
          listed !== undefined && listed.tools.length > 0
            ? offered(listed.tools)
            : declared === undefined
              ? null
              : offered(declared),
      }
    })
    const gatewayServerIds = executions.flatMap((execution) =>
      servers.some(
        (server) =>
          server.serverId === execution.serverId &&
          server.place?.gateway === true,
      )
        ? [execution.serverId]
        : [],
    )
    return {
      executions,
      unavailable,
      learned,
      toolCounts,
      gatewayServerIds,
      ...(noScreen === undefined ? {} : { noScreen }),
    }
  })
}

type PlaceToolCount = {
  readonly serverId: string
  readonly serverName: string
  readonly tools: number | null
}

function asRuntimePerson<A, E>(
  effect: Effect.Effect<A, E, McpToolCallServices | GatewayRequestAuth>,
  input: {
    readonly personId: string
    readonly services: Context.Context<McpToolCallServices>
  },
): Effect.Effect<A, Error> {
  return effect.pipe(
    Effect.provideService(
      GatewayRequestAuth,
      GatewayRequestAuth.of({
        auth: {
          personId: input.personId,
          tokenId: null,
          authPrincipal: "runtime",
          tokenPrefix: "rt",
        },
      }),
    ),
    Effect.provide(input.services),
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(messageFromUnknown(cause)),
    ),
  )
}

export function gatewayToolServers(input: {
  readonly personId: string
  readonly services: Context.Context<McpToolCallServices>
  readonly spaceSlug: string
  readonly spaceId: string
  readonly taskId: string
}) {
  return asRuntimePerson(
    prepareMcpServers(input.spaceSlug, {
      taskId: input.taskId,
      spaceId: input.spaceId,
    }).pipe(
      Effect.map((prepared) =>
        prepared.servers.flatMap(
          (server): ReadonlyArray<PlaceToolCount> =>
            server.enabled &&
            server.hidden !== true &&
            (!runsInPlace(server) || server.place?.gateway === true)
              ? [
                  {
                    serverId: server.serverId,
                    serverName: server.displayName,
                    tools: server.place?.tools?.length ?? null,
                  },
                ]
              : [],
        ),
      ),
    ),
    input,
  )
}

export function placeToolServers(input: {
  readonly personId: string
  readonly services: Context.Context<McpToolCallServices>
  readonly spaceSlug: string
  readonly spaceId: string
  readonly taskId: string | undefined
  readonly off: ReadonlyArray<string>
  readonly webAccess?: boolean
  readonly place: ServedPlace
}) {
  return taskPlaceMcpServers({
    spaceSlug: input.spaceSlug,
    spaceId: input.spaceId,
    taskId: input.taskId,
    serving: "place",
    off: input.off,
    ...(input.webAccess === undefined ? {} : { webAccess: input.webAccess }),
    place: input.place,
  }).pipe(
    Effect.map((servers) => ({
      toolCounts: servers.toolCounts,
      unavailable: servers.unavailable,
    })),
    (listing) => asRuntimePerson(listing, input),
  )
}

function sameMcpTools(
  offered: ReadonlyArray<ManagedMcpServerTool> | undefined,
  listed: ReadonlyArray<ManagedMcpServerTool> | undefined,
) {
  const canonical = (tools: ReadonlyArray<ManagedMcpServerTool>) =>
    canonicalJson(
      [...tools].sort((left, right) =>
        compareCanonicalText(left.name, right.name),
      ),
    )
  return (
    offered !== undefined &&
    listed !== undefined &&
    canonical(offered) === canonical(listed)
  )
}

const OWN_PLACE_MCP_LISTING_DEADLINE = Duration.seconds(10)

type OwnPlaceListing =
  | { readonly learned: true }
  | { readonly learned: false; readonly reason: string }

const learningOwnPlaceTools = new Map<
  string,
  Deferred.Deferred<OwnPlaceListing>
>()

function learnOwnPlaceMcpTools(input: {
  readonly personId: string
  readonly spaceId: string
  readonly serverId: string
  readonly target: string
  readonly server: GatewayPlaceMcpServer
}) {
  const key = JSON.stringify([input.personId, input.serverId, input.target])
  return Effect.gen(function* () {
    const running = learningOwnPlaceTools.get(key)
    const listing = running ?? (yield* Deferred.make<OwnPlaceListing>())
    if (running === undefined) {
      learningOwnPlaceTools.set(key, listing)
      yield* Effect.gen(function* () {
        const owner = yield* placeMcpServerOwner(input)
        if (owner === undefined)
          return {
            learned: false,
            reason: "its plugin is not loaded here",
          } satisfies OwnPlaceListing
        const tools = yield* listOwnPlaceMcpTools({
          pluginId: owner.pluginId,
          serverId: input.serverId,
          server: input.server,
        })
        const kept = yield* keepPlaceMcpTools({ ...input, tools })
        return kept.kept
          ? ({ learned: true } satisfies OwnPlaceListing)
          : ({
              learned: false,
              reason: "Outer did not keep the tools it listed",
            } satisfies OwnPlaceListing)
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "An MCP server of this computer did not list its tools for the Tasks that run here.",
                Cause.squash(cause),
              ).pipe(
                Effect.as({
                  learned: false,
                  reason: messageFromUnknown(Cause.squash(cause)),
                } satisfies OwnPlaceListing),
              ),
        ),
        Effect.flatMap((outcome) => Deferred.succeed(listing, outcome)),
        Effect.ensuring(Effect.sync(() => learningOwnPlaceTools.delete(key))),
        Effect.forkDetach,
      )
    }
    return yield* Deferred.await(listing).pipe(
      Effect.timeoutOption(OWN_PLACE_MCP_LISTING_DEADLINE),
      Effect.map(
        Option.getOrElse(
          (): OwnPlaceListing => ({
            learned: false,
            reason: `it did not list its tools within ${Duration.format(OWN_PLACE_MCP_LISTING_DEADLINE)}`,
          }),
        ),
      ),
    )
  })
}

function keepPlaceMcpTools(input: {
  readonly personId: string
  readonly spaceId: string
  readonly serverId: string
  readonly target: string
  readonly tools: ReadonlyArray<ManagedMcpServerTool>
}) {
  return Effect.gen(function* () {
    const runtime = yield* OuterMcpRuntime
    const offered = yield* runtime.lastKnownPlaceTools(input)
    const changed = !sameMcpTools(offered, input.tools)
    if ((yield* runtime.placeTools(input)) !== undefined)
      return { kept: true, changed }
    const holders = yield* runtime.learnPlaceTools(input)
    const contexts = yield* Effect.serviceOption(SpaceRuntimeContextMap)
    for (const holder of holders) {
      yield* invalidateMcpRunPreflightCache({ personId: holder })
      if (Option.isSome(contexts))
        yield* contexts.value.invalidate({
          personId: holder,
          reason: "mcp-place-tools-learned",
        })
    }
    return { kept: holders.length > 0, changed }
  })
}

export function learnPlaceMcpTools(
  input: RunnerHostMcpListedPayload & {
    readonly attempt: McpCallingAttempt
    readonly target: string
  },
) {
  return Effect.gen(function* () {
    const caller = yield* mcpCallerOf(input.attempt)
    const kept = yield* keepPlaceMcpTools({
      personId: yield* (yield* UsersAuthService).currentPersonId(),
      spaceId: caller.spaceId,
      serverId: input.serverId,
      target: input.target,
      tools: input.tools,
    })
    const result: RunnerHostMcpListedResult = {
      kept:
        kept.kept &&
        (kept.changed ||
          (yield* attemptPlannedWithoutMcpServer({
            caller,
            serverId: input.serverId,
          }))),
    }
    return result
  })
}

export type PlaceMcpHost = {
  readonly placePack: (input: {
    readonly serverId: string
    readonly spaceId: string
    readonly taskId: string
    readonly packId: string
    readonly entrypoint: string
    readonly use: Scope.Scope
  }) => Effect.Effect<McpRuntimePackResult, Error>
  readonly request: (
    input: RunnerHostMcpRequestPayload & {
      readonly attempt: McpCallingAttempt
    },
  ) => Effect.Effect<RunnerHostMcpRequestResult, Error>
  readonly listed: (
    input: RunnerHostMcpListedPayload & {
      readonly attempt: McpCallingAttempt
    },
  ) => Effect.Effect<RunnerHostMcpListedResult, Error>
  readonly keep: (input: {
    readonly spaceId: string
    readonly serverId: string
    readonly tools: ReadonlyArray<ManagedMcpServerTool>
  }) => Effect.Effect<{ readonly kept: boolean }, Error>
  readonly learnedKeys: (input: {
    readonly spaceId: string
    readonly serverIds: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadonlyArray<{ readonly serverId: string; readonly serverKey: string }>,
    Error
  >
  readonly servers: (input: {
    readonly spaceSlug: string
    readonly spaceId: string
    readonly taskId: string
    readonly serving?: "place" | "gateway" | undefined
    readonly off?: ReadonlyArray<string>
    readonly webAccess?: boolean | undefined
    readonly place:
      | Pick<PlaceDeclaration, "target" | "cannot" | "folders" | "displayName">
      | undefined
  }) => Effect.Effect<
    {
      readonly executions: ReadonlyArray<SandboxMcpServerExecution>
      readonly unavailable: ReadonlyArray<UnavailableMcpServer>
      readonly gatewayServerIds: ReadonlyArray<string>
      readonly noScreen?: string
      readonly learned: ReadonlyArray<{
        readonly serverId: string
        readonly tools: ReadonlyArray<ManagedMcpServerTool>
      }>
    },
    Error
  >
}

export type McpToolCallServices =
  | Effect.Services<ReturnType<typeof callMcpTool>>
  | Effect.Services<ReturnType<typeof answerPlaceMcpRequest>>
  | Effect.Services<ReturnType<typeof taskPlaceMcpServers>>
  | Effect.Services<ReturnType<typeof learnPlaceMcpTools>>

export function placeMcpHostFor(input: {
  readonly personId: string
  readonly target: string
  readonly services: Context.Context<McpToolCallServices>
  readonly runtimePacks: PlaceMcpRuntimePacks
  readonly runnerPlace?: string | undefined
}): PlaceMcpHost {
  const auth = GatewayRequestAuth.of({
    auth: {
      personId: input.personId,
      tokenId: null,
      authPrincipal: "runtime",
      tokenPrefix: "rt",
    },
  })
  const heldPacks: HeldPlacePacks = new Map()
  const run = <A, E>(
    effect: Effect.Effect<A, E, McpToolCallServices | GatewayRequestAuth>,
  ): Effect.Effect<A, Error> =>
    effect.pipe(
      Effect.provideService(GatewayRequestAuth, auth),
      Effect.provide(input.services),
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(messageFromUnknown(cause)),
      ),
    )
  return {
    placePack: (call) =>
      run(
        Effect.gen(function* () {
          const owner = yield* placeMcpServerOwner({
            personId: input.personId,
            serverId: call.serverId,
            scope: yield* pluginScopeForSpace({
              spaceId: call.spaceId,
              personId: input.personId,
            }),
          })
          if (owner === undefined)
            return yield* Effect.fail(
              new Error(
                `${call.serverId} belongs to no plugin loaded here, so its runtime packs cannot be found.`,
              ),
            )
          const location = yield* input.runtimePacks.locate(
            {
              pluginId: owner.pluginId,
              sources: [owner],
              spaceId: call.spaceId,
              operationId: `place-server.${owner.pluginId}.${call.taskId}`,
            },
            { packId: call.packId, entrypoint: call.entrypoint },
            call.use,
          )
          return {
            path: location.path,
            version: location.version,
            readPaths: [...location.readPaths],
          } satisfies McpRuntimePackResult
        }),
      ),
    request: (call) =>
      run(
        answerPlaceMcpRequest(
          call,
          input.runtimePacks,
          heldPacks,
          input.runnerPlace,
        ),
      ),
    listed: (call) =>
      run(learnPlaceMcpTools({ ...call, target: input.target })),
    keep: (call) =>
      run(
        keepPlaceMcpTools({
          ...call,
          personId: input.personId,
          target: input.target,
        }),
      ),
    learnedKeys: (call) =>
      run(
        OuterMcpRuntime.use((runtime) =>
          runtime.learnedKeys({
            personId: input.personId,
            spaceId: call.spaceId,
            serverIds: call.serverIds,
          }),
        ),
      ),
    servers: (call) => run(taskPlaceMcpServers(call)),
  }
}

export function remoteMcpGrantsFor(input: {
  readonly personId: string
  readonly services: Context.Context<McpToolCallServices>
  readonly spaceSlug: string
  readonly spaceId: string
  readonly taskId: string
  readonly servers: ReadonlyArray<{
    readonly serverId: string
    readonly url: string
  }>
}): ReadonlyArray<CellEgressRemoteMcpServer> {
  const auth = GatewayRequestAuth.of({
    auth: {
      personId: input.personId,
      tokenId: null,
      authPrincipal: "runtime",
      tokenPrefix: "rt",
    },
  })
  return input.servers.flatMap((server) => {
    if (!URL.canParse(server.url)) return []
    const withConfig = <A>(
      use: (
        runtime: OuterMcpRuntimeApi,
        prepared: {
          readonly config: McpServerConfig
          readonly accountPluginId: string | undefined
          readonly accountScopes: ReadonlyArray<string> | undefined
          readonly missingSecrets: ReadonlyArray<string>
          readonly secretHeaders: ReadonlyMap<string, string>
        },
      ) => Effect.Effect<A>,
    ) =>
      remoteMcpServerConfig({
        spaceSlug: input.spaceSlug,
        spaceId: input.spaceId,
        taskId: input.taskId,
        serverId: server.serverId,
        url: server.url,
      }).pipe(
        Effect.flatMap((config) =>
          Option.isNone(config)
            ? Effect.succeed(Option.none<A>())
            : OuterMcpRuntime.use((runtime) => use(runtime, config.value)).pipe(
                Effect.map(Option.some),
              ),
        ),
        Effect.provideService(GatewayRequestAuth, auth),
        Effect.provide(input.services),
      )
    return [
      {
        serverId: server.serverId,
        url: new URL(server.url),
        credential: withConfig(
          (runtime, prepared): Effect.Effect<RemoteMcpCredential> => {
            if (prepared.missingSecrets.length > 0)
              return Effect.succeed({
                kind: "refused",
                refusal: "remote_mcp_secret_not_held",
                message: `secret ${prepared.missingSecrets[0]} is not held on this computer`,
              })
            const found: Effect.Effect<
              | {
                  readonly kind: "granted"
                  readonly headers: Readonly<Record<string, string>>
                }
              | { readonly kind: "withheld"; readonly message: string }
            > =
              prepared.accountPluginId === undefined
                ? runtime
                    .remoteCredential(prepared.config)
                    .pipe(
                      Effect.map((headers) => ({ kind: "granted", headers })),
                    )
                : spacePluginAccountBearer({
                    spaceId: input.spaceId,
                    pluginId: prepared.accountPluginId,
                    name: prepared.config.name,
                    ...(prepared.accountScopes === undefined
                      ? {}
                      : { scopes: prepared.accountScopes }),
                  }).pipe(
                    Effect.provide(input.services),
                    Effect.map((bearer) =>
                      bearer.kind === "withheld"
                        ? bearer
                        : {
                            kind: "granted",
                            headers: { authorization: bearer.authorization },
                          },
                    ),
                  )
            return found.pipe(
              Effect.map(
                (credential): RemoteMcpCredential =>
                  credential.kind === "withheld"
                    ? {
                        kind: "refused",
                        refusal: "remote_mcp_not_granted",
                        message: credential.message,
                      }
                    : {
                        kind: "granted",
                        headers: credential.headers,
                        secrets: Object.entries(credential.headers).flatMap(
                          ([name, value]) => {
                            const prefix = prepared.secretHeaders.get(
                              name.toLowerCase(),
                            )
                            if (prefix !== undefined)
                              return [value, value.slice(prefix.length)]
                            return name.toLowerCase() === "authorization"
                              ? [value, value.replace(/^\S+\s+/u, "")]
                              : []
                          },
                        ),
                      },
              ),
            )
          },
        ).pipe(
          Effect.map((credential) =>
            Option.getOrElse(
              credential,
              (): RemoteMcpCredential => ({
                kind: "refused",
                refusal: "remote_mcp_not_granted",
              }),
            ),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.succeed<RemoteMcpCredential>({
                  kind: "refused",
                  refusal: "remote_mcp_credential_unreadable",
                  message:
                    "The server's credential could not be read on this computer.",
                }),
          ),
        ),
        rejected: withConfig((runtime, prepared) =>
          prepared.accountPluginId !== undefined
            ? refreshSpacePluginAccountBearer({
                spaceId: input.spaceId,
                pluginId: prepared.accountPluginId,
                name: prepared.config.name,
              }).pipe(Effect.provide(input.services))
            : runtime.refreshRemoteCredential(prepared.config),
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
          ),
        ),
        stepUp: (scope) =>
          withConfig((runtime, prepared) =>
            prepared.accountPluginId !== undefined
              ? refreshSpacePluginAccountBearer({
                  spaceId: input.spaceId,
                  pluginId: prepared.accountPluginId,
                  name: prepared.config.name,
                }).pipe(Effect.provide(input.services))
              : runtime.stepUpRemoteCredential(prepared.config, scope),
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
            ),
          ),
      },
    ]
  })
}

export type McpToolCaller = (
  input: McpToolCallInput,
  place?: McpInThePlace,
) => Effect.Effect<McpToolCallResult, Error>

export function mcpToolCallerFor(input: {
  readonly personId: string
  readonly services: Context.Context<McpToolCallServices>
}): McpToolCaller {
  const auth = GatewayRequestAuth.of({
    auth: {
      personId: input.personId,
      tokenId: null,
      authPrincipal: "runtime",
      tokenPrefix: "rt",
    },
  })
  return (call, place) =>
    callMcpTool(call, place).pipe(
      Effect.provideService(GatewayRequestAuth, auth),
      Effect.provide(input.services),
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(messageFromUnknown(cause)),
      ),
    )
}

const preparedFreshnessByRuntime = new WeakMap<
  Effect.Success<typeof OuterMcpRuntime>,
  Map<string, string>
>()

function preparedFreshnessMap(runtime: Effect.Success<typeof OuterMcpRuntime>) {
  let map = preparedFreshnessByRuntime.get(runtime)
  if (map === undefined) {
    map = new Map()
    preparedFreshnessByRuntime.set(runtime, map)
  }
  return map
}

export function prepareSpaceMcpUnlessConfigured(
  input: {
    readonly personId: string
    readonly spaceId: string
    readonly taskId: string
  },
  restored?: ReadonlySet<string>,
) {
  return Effect.gen(function* () {
    const runtime = yield* OuterMcpRuntime
    const preparedFreshness = preparedFreshnessMap(runtime)
    const space = { personId: input.personId, spaceId: input.spaceId }
    const connecting = (ids: ReadonlySet<string>) =>
      runtime.listStatuses(space).pipe(
        Effect.repeat({
          while: (statuses) =>
            statuses.some(
              (server) =>
                ids.has(server.serverId) && server.state === "connecting",
            ),
          schedule: Schedule.spaced("50 millis"),
        }),
        Effect.asVoid,
      )
    const preparedKey = `${input.personId}\u0000${input.spaceId}`
    const freshness = yield* spaceMcpPreparationFreshness(
      input.personId,
      input.spaceId,
    ).pipe(Effect.option)
    if (
      (yield* runtime.configuredVersion(space)) !== undefined &&
      Option.isSome(freshness) &&
      preparedFreshness.get(preparedKey) === freshness.value
    ) {
      if (restored)
        yield* withinMcpListingDeadline(connecting(restored), () => Effect.void)
      return
    }
    const preparing = yield* prepareMcpServers(input.spaceId, {
      spaceId: input.spaceId,
      taskId: input.taskId,
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (Option.isSome(freshness))
            preparedFreshness.set(preparedKey, freshness.value)
        }),
      ),
      Effect.provideService(
        GatewayRequestAuth,
        GatewayRequestAuth.of({
          auth: {
            personId: input.personId,
            tokenId: null,
            authPrincipal: "runtime",
            tokenPrefix: "rt",
          },
        }),
      ),
      Effect.map(
        ({ servers, statusesByServerId }) =>
          restored ??
          new Set(
            servers
              .filter(
                (server) =>
                  server.enabled &&
                  server.transportKind === "streamable_http" &&
                  (server.source === "user" || server.source === undefined) &&
                  statusesByServerId.get(server.serverId)?.state ===
                    "connecting",
              )
              .map((server) => server.serverId),
          ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "The Space's MCP servers could not be prepared, so this Attempt is offered none of their tools.",
              { spaceId: input.spaceId, cause: Cause.pretty(cause) },
            ),
      ),
      Effect.forkDetach,
    )
    yield* withinMcpListingDeadline(
      Fiber.join(preparing).pipe(
        Effect.flatMap((ids) =>
          ids && ids.size > 0 ? connecting(ids) : Effect.void,
        ),
      ),
      () =>
        Effect.logWarning(
          "The Space's MCP servers were not prepared in time, so this Attempt is offered those that were ready.",
          { spaceId: input.spaceId },
        ),
    )
  })
}

export type McpReader = (
  input: RunnerHostMcpReadPayload & {
    readonly spaceSlug: string
    readonly attempt: McpCallingAttempt
  },
  place?: McpInThePlace,
) => Effect.Effect<RunnerHostMcpReadResult, Error>

export function mcpReaderFor(input: {
  readonly personId: string
  readonly services: Context.Context<McpToolCallServices>
}): McpReader {
  const auth = GatewayRequestAuth.of({
    auth: {
      personId: input.personId,
      tokenId: null,
      authPrincipal: "runtime",
      tokenPrefix: "rt",
    },
  })
  return (read) =>
    Effect.gen(function* () {
      if (read.kind === "resource")
        return yield* readMcpResource({
          spaceSlug: read.spaceSlug,
          serverId: read.serverId,
          uri: read.uri,
          attempt: read.attempt,
        })
      return yield* getMcpPrompt(
        read.arguments === undefined
          ? {
              spaceSlug: read.spaceSlug,
              serverId: read.serverId,
              promptName: read.promptName,
              attempt: read.attempt,
            }
          : {
              spaceSlug: read.spaceSlug,
              serverId: read.serverId,
              promptName: read.promptName,
              attempt: read.attempt,
              arguments: read.arguments,
            },
      )
    }).pipe(
      Effect.provideService(GatewayRequestAuth, auth),
      Effect.provide(input.services),
      Effect.mapError((cause) =>
        cause instanceof Error ? cause : new Error(messageFromUnknown(cause)),
      ),
    )
}

const mcpOperations = {
  listRuntimeServers: () =>
    Effect.gen(function* () {
      const toolProviders = yield* OuterAppToolProviderRegistry
      const prepared = yield* prepareUserMcpServers()
      return {
        servers: [
          ...prepared.servers.map((server) =>
            runtimeMcpServerResponse(
              server,
              prepared.statusesByServerId.get(server.serverId),
            ),
          ),
          ...(yield* toolProviders.listServers({
            personId: prepared.personId,
          })),
        ],
      }
    }),
  preflight: (serverId, options) =>
    Effect.gen(function* () {
      const auth = yield* UsersAuthService
      const toolProviders = yield* OuterAppToolProviderRegistry
      const personId = yield* auth.currentPersonId()
      const appServer = (yield* toolProviders.listServers({
        personId,
      })).find((server) => server.serverId === serverId)
      if (appServer) {
        return {
          state: "ready",
          capabilities: appServer.capabilities,
        }
      }
      const prepared = yield* prepareUserMcpServers({
        mcpOAuthRedirectBaseUrl: options?.mcpOAuthRedirectBaseUrl,
      })
      yield* invalidateMcpRunPreflightCache({ personId: prepared.personId })
      const server = prepared.servers.find(
        (candidate) => candidate.serverId === serverId,
      )
      const status = prepared.statusesByServerId.get(serverId)
      const result: McpPreflightResult = {
        state: server
          ? server.enabled
            ? (status?.state ?? "closed")
            : "disabled"
          : "missing",
        capabilities: status
          ? status.capabilities
          : emptyMcpServerCapabilities(),
      }
      if (status?.error && status.authUrl) {
        return { ...result, error: status.error, authUrl: status.authUrl }
      }
      if (status?.error) return { ...result, error: status.error }
      if (status?.authUrl) return { ...result, authUrl: status.authUrl }
      return result
    }),
  capabilities: (input) =>
    Effect.gen(function* () {
      const decoded = decodeMcpCapabilitiesInput(input)
      const spaceSlug = stringField(decoded, "spaceSlug", "main")
      const auth = yield* UsersAuthService
      yield* mcpListingReached("person")
      const personId = yield* auth.currentPersonId()
      yield* mcpListingReached("space")
      const spaceId = yield* spaceIdOrMain(personId, spaceSlug)
      yield* mcpListingReached("runtime_plan")
      const plan = yield* activeRuntimePlanForSpace({ personId, spaceId })
      yield* mcpListingReached("configured_servers")
      const mcpRepository = yield* OuterMcpRepository
      const storedMcpServers = yield* mcpRepository.listMcpServers({
        personId,
      })
      const hasConfiguredMcp =
        storedMcpServers.length > 0 ||
        runtimePlanDeclaresMcpForSpace({ plan, spaceSlug }) ||
        (yield* spaceConfiguresMcp({ personId, spaceId, spaceSlug }))
      if (!hasConfiguredMcp) {
        yield* mcpListingReached("app_servers")
        const appServers = yield* selectedAppToolProviderServersForSpace({
          personId,
          spaceId,
          spaceSlug,
          waitForProviders: decoded.waitForAppProviders !== false,
          mcpCapabilities: [],
        })
        const boundAppServers = appServers.map(
          requireFolderBindingsForServerAccess,
        )
        return {
          spaceSlug,
          servers: boundAppServers,
          tools: boundAppServers.flatMap((server) => server.capabilities.tools),
          resources: boundAppServers.flatMap(
            (server) => server.capabilities.resources,
          ),
          prompts: boundAppServers.flatMap(
            (server) => server.capabilities.prompts,
          ),
        }
      }
      yield* mcpListingReached("prepare_servers")
      const prepared = yield* prepareMcpServers(spaceSlug, {
        taskId: decoded.taskId,
        spaceId,
      })
      const servers = prepared.servers
        .filter((server) => server.enabled)
        .map((server) =>
          runtimeMcpServerResponse(
            server,
            prepared.statusesByServerId.get(server.serverId),
          ),
        )
        .filter((server) => server.runtimeState === "ready")
      yield* mcpListingReached("app_servers")
      const appServers = yield* selectedAppToolProviderServersForSpace({
        personId: prepared.personId,
        spaceId,
        spaceSlug,
        waitForProviders: decoded.waitForAppProviders !== false,
        mcpCapabilities: servers.map((server) => server.capabilities),
      })
      const allServers = [
        ...servers.map(requireFolderBindingsForServerAccess),
        ...appServers.map(requireFolderBindingsForServerAccess),
      ]
      return {
        spaceSlug,
        servers: allServers,
        tools: allServers.flatMap((server) => server.capabilities.tools),
        resources: allServers.flatMap(
          (server) => server.capabilities.resources,
        ),
        prompts: allServers.flatMap((server) => server.capabilities.prompts),
      }
    }),
  sendNotification: (input) =>
    Effect.gen(function* () {
      const paramsOption = yield* decodeMcpNotificationParams(input)
      const decoded = yield* decodeMcpNotificationInput(input)
      const auth = yield* UsersAuthService
      const runtime = yield* OuterMcpRuntime
      const spaceSlug = stringField(decoded, "spaceSlug", "main")
      const serverId = stringField(decoded, "serverId")
      const method = stringField(decoded, "method")
      const params = Option.getOrUndefined(paramsOption)
      const prepared = yield* prepareMcpServers(spaceSlug, {
        taskId: decoded.taskId,
      })
      yield* runtime.sendNotification({
        personId: yield* auth.currentPersonId(),
        spaceId: prepared.spaceId,
        rulesVersion: prepared.rulesVersion,
        serverId,
        method,
        params,
      })
      return {
        serverId,
        method,
        params,
        sent: true,
      }
    }),
  subscribeUserNotifications: (input) =>
    Effect.gen(function* () {
      const personId = (yield* prepareUserMcpServers()).personId
      return yield* (yield* OuterMcpRuntime).subscribeUserNotifications({
        personId,
        serverId: input.serverId,
        listener: input.listener,
      })
    }),
} satisfies ServiceOperations<McpServiceApi>

type McpOperationServices = Effect.Services<
  ReturnType<(typeof mcpOperations)[keyof typeof mcpOperations]>
>

export const outerMcpServiceLayer = Layer.effect(
  McpService,
  Effect.gen(function* () {
    const services = yield* capturedServices<McpOperationServices>()
    return McpService.of({
      listRuntimeServers: () =>
        mcpOperations.listRuntimeServers().pipe(Effect.provide(services)),
      preflight: (serverId, options) =>
        mcpOperations
          .preflight(serverId, options)
          .pipe(Effect.provide(services)),
      capabilities: (input) =>
        mcpOperations.capabilities(input).pipe(Effect.provide(services)),
      sendNotification: (input) =>
        mcpOperations.sendNotification(input).pipe(Effect.provide(services)),
      subscribeUserNotifications: (input) =>
        mcpOperations
          .subscribeUserNotifications(input)
          .pipe(Effect.provide(services)),
    })
  }),
)
