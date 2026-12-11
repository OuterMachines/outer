import type { PlaceInUse } from "#runner-host/place-in-use"
import {
  CUT_OFF_REPLY_ANSWERED_INPUTS,
  runnerPromptText,
  runnerSaidAbout,
  type RunnerSaidAbout,
} from "@outer/invocation-runtime-protocol"
import type {
  RunnerErrorStopReason,
  RunnerExecutorOpen,
  RunnerExecutorSteer,
  RunnerExecutorTurn,
  RunnerHarnessRebuild,
  RunnerReadOnlyCommandResult,
} from "@outer/invocation-runtime-protocol"
import {
  CODE_MODE_PROGRAM_TOOL,
  HISTORY_AFTER_COMPACTION,
  OuterTaskToolNames,
} from "@outer/gate/contracts/task-tools"
import {
  decodeProcessorModelTransportUsage,
  type ProcessorHarnessToolDefinition,
  type ProcessorModelTransportRuntime,
  type ProcessorStreamEvent,
} from "@outer/processor"
import {
  EXECUTOR_CANNOT_RESUME,
  EXECUTOR_MCP_TOOLS_LEARNED,
  EXECUTOR_REQUEST_TOO_LARGE,
  EXECUTOR_SESSION_GONE,
  EXECUTOR_SESSION_UNUSABLE,
  EXECUTOR_SESSION_UNUSABLE_AFTER_TOOLS,
  Executor,
  type ExecutorConfiguration,
  type ExecutorGivenBack,
  type ExecutorDefinition,
  type ExecutorHostConfiguration,
  type ExecutorPlaces,
  type ExecutorPorts,
  type ExecutorToolCall,
  type ExecutorToolSpec,
  type ExecutorAfterCompaction,
  type ExecutorTurnWake,
} from "@outer/processor/executor"
import type { ProcessorHarnessModelTransportRuntime } from "@outer/processor/harness-runtime"
import { makeProgramSettleRule } from "@outer/processor/program-settle-rule"
import {
  decodeRunnerRpcResponseResult,
  sandboxRunInputFromSessionConfiguration,
} from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"
import { BunPath } from "@effect/platform-bun"
import { Data, Deferred, Effect, Option, Path, Predicate, Schema } from "effect"
import {
  executionSurfaceProgramCatalog,
  executionSurfaceProgramStatus,
  executionSurfaceProgramStop,
} from "@outer/invocation-runtime/host/execution-surface-host-control"
import { adoptGuestAttemptApi } from "@outer/invocation-runtime/host/guest-runtime-packs"
import type { ExecutorHosts } from "#runner-host/executor-hosts"
import {
  attemptApiEnvironmentOf,
  attemptApiSocket,
  makeHarnessRuntimePacks,
} from "@outer/invocation-runtime/host/harness-runtime-packs"
import {
  turnResourceController,
  withInvocationRuntimeResourceState,
} from "@outer/invocation-runtime/host/invocation-resource-controller"
import {
  LLM_SYSTEM_PROMPT,
  type LlmHarness,
} from "@outer/invocation-runtime/host/llm-host"
import {
  harnessModelAccess,
  liveCallRuntime,
  nativeHarnessIdentity,
  nativeHarnessSettings,
  harnessApprovalOf,
  accountFilesInstruction,
  messageFilesInstruction,
  foldersInstruction,
  placeFoldersInstruction,
  taskFolderTurnText,
  folderInstructionsTurnText,
  folderInstructionsLastTold,
  rememberFolderInstructionsTold,
  folderInstructionsToGive,
  folderInstructionsMaxBytes,
  folderInstructionsToHand,
  handedFolderInstructionsOf,
  taskFolderRootInstructions,
  folderInstructionsGivenBack,
  folderInstructionsKnown,
  folderInstructionsAfterCompaction,
  sameFolderInstructionsTold,
  FOLDER_INSTRUCTIONS_UNKNOWN,
  type FolderInstructionsSession,
  type FolderInstructionsTold,
  messageFilesOnDisk,
  messageFilePathsTold,
  ownFilesKept,
  harnessFolderViews,
  onDiskTaskFolder,
  commandSandboxWritableRoots,
  nativeHarnessTools,
  nativeToolAuthority,
} from "@outer/invocation-runtime/host/native-harness-runtime"
import type { RunnerHostSessionBootstrapApi } from "#runner-host/session-bootstrap"
import {
  distinctParts,
  forgetInputsGiven,
  inputsGiven,
  keepInputsGiven,
  keepPrompt,
  keptPrompt,
  promptChanges,
  promptLines,
  promptSlot,
  promptToolsKey,
  sentAgain,
  withGoneParts,
  type PromptParts,
  type PromptSession,
} from "#runner-host/session-prompt"
import { toHostThreadPrompt } from "#runner-host/thread-prompt"
import { runnerAttachedFolder } from "#runner-host/workspace-files"
import {
  adaptEnabledToolsForSession,
  harnessToolPort,
  type HostToolInventoryEntry,
} from "#runner-host/tool-runtime"
import type { HostSessionState } from "#runner-host/types"
import { makeOuterMcp, type OuterMcpServer } from "#runner-host/outer-mcp"
import {
  makePlaceContext,
  messageFilePathsInPlace,
  type PlacedMessageFile,
  PLACE_MESSAGE_FILES_INSTRUCTION,
  PLACE_SKILLS_DIRECTORY,
  type PlaceContext,
} from "#runner-host/place-context"
import {
  attachedGlanceSentence,
  attachedImageResizeSentence,
  attachedImagesPlan,
  attachedNotShownSentence,
  isPromptImageMediaType,
  noImagesShown,
  type ShownImages,
  shownToolResult,
} from "@outer/invocation-runtime/host/tool-files"
import { missingMcpProgramLines } from "#runner-host/place-mcp-servers"
import { reportListedMcpTools } from "@outer/invocation-runtime/tools/mcp-proxy"
import { executorTurnOutput } from "#turn-finalization"
import type {
  RunnerChannelApi,
  RunnerCompactAnswer,
  RunnerReadOnlyCommand,
  RunnerSteerAnswer,
} from "#runner-channel"
import {
  execServerCommandLauncherOf,
  type SandboxRunInput,
  type SandboxRunOutput,
  type SandboxStreamEvent,
} from "@outer/services/sandbox"
import * as BunServices from "@outer/utils/bun-services"

type ExecutorProcessorExecution = NonNullable<
  SandboxRunInput["processorExecution"]
>

type LiveTurn = {
  readonly attemptId: string
  readonly input: SandboxRunInput
  readonly tools: ReadonlyMap<string, ProcessorHarnessToolDefinition>
  readonly native: Pick<
    ExecutorPorts,
    "authorizeNativeTool" | "recordNativeToolResult" | "hookNativeToolResult"
  >
  readonly settleRule: ReturnType<typeof makeProgramSettleRule>
  readonly imagesShown: ShownImages
  readonly toolCalls: { count: number }
}

const COMPACTS_AND_TAKES_AGAIN = new Set([
  "context_length_exceeded",
  EXECUTOR_REQUEST_TOO_LARGE,
])
const COMPACT_AT_REQUEST_RECEIVED_BYTES = 32_000_000

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

function skillsRootOf(state: HostSessionState) {
  return (
    state.input.runnerDirectories?.workspaceSkillsDir ??
    `${state.directories.workspaceProcessorDir}/skills`
  )
}

function skillsInstruction(state: HostSessionState, inPlace: boolean) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const entries = state.input.effectiveSkillManifest.entries.map(
      ({ preparedSkill }) => ({
        id: preparedSkill.skillId,
        text: `${preparedSkill.skillId}: ${preparedSkill.display.description?.trim() || "No description supplied."}\n${path.join(inPlace ? PLACE_SKILLS_DIRECTORY : skillsRootOf(state), preparedSkill.skillId, "SKILL.md")}`,
      }),
    )
    const none: PromptParts = []
    if (entries.length === 0) return none
    const parts: PromptParts = [
      {
        id: "skills",
        text: [
          inPlace
            ? `Skills you can use, in ${PLACE_SKILLS_DIRECTORY}/. Pick one only when its description matches the goal, and read its SKILL.md with task_files read before you apply it; checkout puts them where your tools work:`
            : "Skills you can use. Pick one only when its description matches the goal, and read its SKILL.md before you apply it:",
          ...entries.map((entry) => `- ${entry.text}`),
        ].join("\n"),
        change: "told",
        list: {
          added:
            "Skills you can now use. Read a skill's SKILL.md before applying it:",
          removed: "Skills you can no longer use:",
          entries,
        },
      },
    ]
    return parts
  })
}

type SessionPrompt = {
  readonly session: PromptSession
  readonly reaches: NonNullable<ExecutorDefinition["promptReaches"]>
  readonly parts: PromptParts
  readonly tools: string
  readonly configured: (parts: PromptParts) => ExecutorConfiguration
  sent: PromptParts
  told: PromptParts
  compacted: boolean
}

type OpenSession = {
  readonly modelLifetime: AbortController
  readonly promptedBefore: Set<string>
  readonly open: RunnerExecutorOpen
  readonly attemptApi: {
    readonly environment: Readonly<Record<string, string>>
    readonly folder: string | undefined
  }
  readonly execution: ExecutorProcessorExecution
  readonly input: SandboxRunInput
  readonly executor: ExecutorDefinition
  resume: boolean
  state?: HostSessionState
  ports?: ExecutorPorts
  configuration?: ExecutorConfiguration
  handle?: unknown
  ended?: string
  live?: LiveTurn
  opensFor?: string
  opening?: SessionOpening
  started?: Promise<boolean>
  startedAhead?: Promise<boolean>
  warming?: Promise<unknown>
  outerMcp?: OuterMcpServer
  placeContext?: PlaceContext
  handFolderInstructions?: (
    folderNames: ReadonlyArray<string>,
  ) => Promise<string | undefined>
  contextPlaces?: ExecutorPlaces
  folderInstructions?: string | undefined
  prompt?: SessionPrompt
  rebuildDue?: true
  historyLineOwed?: true
  rebuilding?: Promise<void>
  compacting?: Promise<RunnerCompactAnswer>
  woke?: HarnessWake
  wakeArrived?: Deferred.Deferred<void>
  heard?: string
  readonly disposeGuestApi?: () => Promise<void>
}

type TurnAdditions = {
  wake?: ExecutorTurnWake
  afterCompaction?: ExecutorAfterCompaction
}

type HarnessWake = {
  readonly text: string
  readonly adopted: Deferred.Deferred<boolean>
}

type SessionOpening = {
  readonly handedOver: string
  readonly ifRefused: string | undefined
  readonly heldBy: RunnerHarnessRebuild["heldBy"]
  readonly resumed: boolean
  readonly pickedUp: boolean
  readonly taskFolderText: () => Promise<string | undefined>
  readonly folderInstructions: () => Promise<string | undefined>
}

const MODEL_BETWEEN_TURNS_REFUSED =
  "The harness asked its model between turns, outside any Attempt, so Outer refused the request."
const WAKE_ARRIVES_WITHIN = "2 seconds"
const WAKE_WAITS_FOR_TURN = "10 minutes"

function settleWake(current: OpenSession, adopted: boolean) {
  const woke = current.woke
  current.woke = undefined
  if (woke !== undefined)
    Deferred.doneUnsafe(woke.adopted, Effect.succeed(adopted))
}

function heldUntilTurn(current: OpenSession) {
  return Effect.gen(function* () {
    if (current.woke === undefined) {
      current.wakeArrived ??= yield* Deferred.make<void>()
      yield* Deferred.await(current.wakeArrived).pipe(
        Effect.timeoutOption(WAKE_ARRIVES_WITHIN),
      )
    }
    const woke = current.woke
    if (woke === undefined) return false
    return yield* Deferred.await(woke.adopted).pipe(
      Effect.timeoutOption(WAKE_WAITS_FOR_TURN),
      Effect.map(Option.getOrElse(() => false)),
    )
  })
}

export class ExecutorSessionRefusal extends Data.TaggedError(
  "ExecutorSessionRefusal",
)<{ readonly message: string }> {}

const JsonResultSchema = Schema.fromJsonString(Schema.Json)

function openingFolderText(parts: ReadonlyArray<string | undefined>) {
  const shown = parts.filter(Predicate.isNotUndefined)
  return shown.length === 0 ? undefined : shown.join("\n\n")
}

const CheckedOutFoldersSchema = Schema.Struct({
  details: Schema.Struct({
    output: Schema.Struct({
      result: Schema.Struct({
        folders: Schema.Array(Schema.Struct({ folder: Schema.String })),
      }),
    }),
  }),
})

const CheckoutCallSchema = Schema.Struct({
  action: Schema.Literal("checkout"),
})

const TextFirstResultSchema = Schema.Struct({
  content: Schema.NonEmptyArray(Schema.Unknown),
})

const TextContentSchema = Schema.Struct({
  type: Schema.Literals(["text", "input_text"]),
  text: Schema.String,
})

const ResultRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

function withHandedText(result: unknown, text: string) {
  const record = Schema.decodeUnknownOption(ResultRecordSchema)(result)
  const shown = Schema.decodeUnknownOption(TextFirstResultSchema)(result)
  if (Option.isNone(record) || Option.isNone(shown)) return result
  const [first, ...rest] = shown.value.content
  const said = Schema.decodeUnknownOption(TextContentSchema)(first)
  return Option.isNone(said)
    ? result
    : {
        ...record.value,
        content: [
          { ...said.value, text: `${said.value.text}\n\n${text}` },
          ...rest,
        ],
      }
}

function handsFolderInstructions(
  current: OpenSession,
  tool: ProcessorHarnessToolDefinition,
): ProcessorHarnessToolDefinition {
  const execute = tool.execute
  if (execute === undefined || tool.name !== OuterTaskToolNames.taskFiles)
    return tool
  return {
    ...tool,
    execute: async (...input) => {
      const result = await execute(...input)
      if (
        Option.isNone(Schema.decodeUnknownOption(CheckoutCallSchema)(input[1]))
      )
        return result
      const checked = Schema.decodeUnknownOption(CheckedOutFoldersSchema)(
        result,
      )
      const hand = current.handFolderInstructions
      if (Option.isNone(checked) || hand === undefined) return result
      const text = await hand(
        checked.value.details.output.result.folders.map((entry) =>
          entry.folder.replace(/\/$/u, ""),
        ),
      ).catch(() => undefined)
      return text === undefined ? result : withHandedText(result, text)
    },
  }
}

const PlacesUseCallSchema = Schema.Struct({ use: Schema.Unknown })

const PlaceInUseAnswerSchema = Schema.Struct({
  details: Schema.Struct({
    output: Schema.Struct({
      result: Schema.Struct({ placeInUse: Schema.NullOr(Schema.String) }),
    }),
  }),
})

function followsPlacesUse<
  Tool extends Pick<ProcessorHarnessToolDefinition, "name" | "execute">,
>(placeInUse: PlaceInUse, tool: Tool): Tool {
  const execute = tool.execute
  if (execute === undefined || tool.name !== OuterTaskToolNames.places)
    return tool
  return {
    ...tool,
    execute: async (...input) => {
      const result = await execute(...input)
      if (
        Option.isNone(Schema.decodeUnknownOption(PlacesUseCallSchema)(input[1]))
      )
        return result
      const answered = Schema.decodeUnknownOption(PlaceInUseAnswerSchema)(
        result,
      )
      if (Option.isSome(answered))
        placeInUse.use(
          answered.value.details.output.result.placeInUse ?? undefined,
        )
      return result
    },
  }
}

function placeInUseOr(state: HostSessionState, opened: string) {
  return () => state.placeInUse.current() ?? opened
}

function folderInstructionsSessionOf(
  current: OpenSession,
  state: HostSessionState,
): FolderInstructionsSession {
  return {
    processorDir: state.directories.workspaceProcessorDir,
    harness: current.executor.id,
    sessionId: current.open.harnessSessionId,
  }
}
const INTERRUPT_BOUND_MS = 5_000
const HOLDS_TURN_BOUND_MS = 5_000
const STEER_WAITS_FOR_LIVE_TURN_MS = 30_000
const REFUSED_STEER_WAITS_FOR_TURN_END_MS = 1_000

class ExecutorRefused extends Data.TaggedError("ExecutorRefused")<{
  readonly kind: Extract<
    RunnerErrorStopReason["kind"],
    "start_refused" | "resume_refused" | "executor_refused"
  >
  readonly code: string
  readonly message: string
}> {}

function refusedBy(
  kind: ExecutorRefused["kind"],
): (cause: unknown) => Promise<never> {
  return (cause) =>
    Promise.reject(
      Predicate.isTagged(cause, "ExecutorRefusal") &&
        Predicate.hasProperty(cause, "code") &&
        Predicate.isString(cause.code) &&
        cause.code.length > 0
        ? new ExecutorRefused({
            kind:
              cause.code === EXECUTOR_CANNOT_RESUME ? "resume_refused" : kind,
            code: cause.code,
            message:
              cause instanceof Error && cause.message.length > 0
                ? cause.message
                : cause.code,
          })
        : cause,
    )
}

function refusedOutput(refused: ExecutorRefused): SandboxRunOutput {
  return {
    status: "error",
    result: null,
    error: refused.message,
    termination: {
      kind: "error",
      stopReason: {
        kind: refused.kind,
        reason: refused.message,
        providerReason: refused.code,
      },
    },
  }
}

function hookModel(model: NonNullable<HostSessionState["model"]>) {
  return {
    provider: model.provider,
    modelId: model.id,
    contextWindow: model.contextWindow,
  }
}

function modelRouteOf(state: HostSessionState) {
  const committed = state.normalizedThreadPrompt?.modelRouteRef
  const accessProviderId = committed?.accessProviderId ?? state.model?.provider
  const routeId = committed?.routeId ?? state.model?.id
  return accessProviderId === undefined || routeId === undefined
    ? undefined
    : { accessProviderId, routeId }
}

function takesMedia(current: OpenSession, mediaType: string) {
  return (
    Executor.acceptsMediaType(current.state?.model?.input ?? [], mediaType) &&
    Executor.acceptsMediaType(
      current.executor.messageMediaTypes ?? Executor.imageMediaTypes,
      mediaType,
    )
  )
}

async function attachedMedia<
  File extends {
    readonly path: string
    readonly mediaType: string
    readonly sourcePath?: string
  },
>(
  current: OpenSession,
  supplied: ReadonlyArray<File> | undefined,
  relativeTo: string,
) {
  const files = supplied?.filter((file) => takesMedia(current, file.mediaType))
  if (files === undefined) return { files, sentences: [] }
  const store = current.state?.toolFiles
  const told = (file: File) => file.sourcePath ?? file.path
  const images = files.filter((file) => isPromptImageMediaType(file.mediaType))
  const plan = attachedImagesPlan(images.length)
  const notShown = new Set(images.slice(plan.shown))
  const glanced = new Set(images.slice(plan.full, plan.shown))
  const sentences: Array<string> = []
  const shown: Array<File & { readonly sourcePath?: string }> = []
  for (const file of files) {
    if (notShown.has(file)) continue
    const glance = glanced.has(file)
    const prepared =
      store !== undefined && isPromptImageMediaType(file.mediaType)
        ? await store.prepareAttachedImage({
            path: file.path,
            relativeTo,
            glance,
          })
        : undefined
    if (
      prepared === undefined ||
      !takesMedia(current, prepared.file.mimeType)
    ) {
      shown.push(file)
      continue
    }
    if (!glance)
      sentences.push(attachedImageResizeSentence(told(file), prepared))
    shown.push({
      ...file,
      path: prepared.held,
      mediaType: prepared.file.mimeType,
      sourcePath: told(file),
    })
  }
  if (glanced.size > 0)
    sentences.push(attachedGlanceSentence(plan.full, plan.shown))
  if (notShown.size > 0)
    sentences.push(attachedNotShownSentence([...notShown].map(told)))
  return { files: shown, sentences }
}

function withResizeSentences(text: string, sentences: ReadonlyArray<string>) {
  return sentences.length === 0 ? text : `${text}\n\n${sentences.join("\n")}`
}

function withContexts(prompt: string, contexts: ReadonlyArray<string>) {
  const normalized = contexts.map((text) => text.trim()).filter(Boolean)
  return normalized.length === 0
    ? prompt
    : `${prompt}\n\n${normalized
        .map(
          (text) => `<service-hook-context>\n${text}\n</service-hook-context>`,
        )
        .join("\n\n")}`
}

function grantAllows(entry: HostToolInventoryEntry, input: SandboxRunInput) {
  const allowed = input.allowedToolIds
  const { toolPackageId, toolName, name } = entry.descriptor
  return (
    allowed === undefined ||
    toolPackageId === undefined ||
    allowed.includes(`${toolPackageId}.${toolName ?? name}`)
  )
}

function attemptApiOf(input: SandboxRunInput) {
  const environment = attemptApiEnvironmentOf(input)
  const client = environment.OUTER_API_CLIENT
  return Effect.map(Path.Path, (path) => ({
    environment,
    folder: client === undefined ? undefined : path.dirname(client),
  })).pipe(Effect.provide(BunPath.layer))
}

function pathPrefixOf(attemptApi: OpenSession["attemptApi"]) {
  return attemptApi.folder === undefined
    ? {}
    : { pathPrefix: attemptApi.folder }
}

function withAttemptApiPath(attemptApi: OpenSession["attemptApi"]) {
  const folderPath = attemptApi.folder
  if (folderPath === undefined) return attemptApi.environment
  const inherited = process.env.PATH ?? ""
  return {
    ...attemptApi.environment,
    PATH: inherited.split(":").includes(folderPath)
      ? inherited
      : [folderPath, inherited].filter(Boolean).join(":"),
  }
}

function folderNamesOf(input: SandboxRunInput) {
  return (
    (
      input.placeFolderExecutionDirectory ?? input.folderExecutionDirectory
    )?.mounts.map((mount) => mount.folderName) ?? []
  )
}

function workspaceTaskFolder(input: SandboxRunInput) {
  const taskFolder = onDiskTaskFolder(input)
  return taskFolder === undefined ? {} : { taskFolder }
}

function ownCodeMode(state: HostSessionState) {
  return (
    state.normalizedThreadPrompt?.processorExecutionCommit?.harnessCodeMode ===
    true
  )
}

function toolSpec(tool: ProcessorHarnessToolDefinition): ExecutorToolSpec {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
    exposure: tool.exposure,
  }
}

function disposeState(state: HostSessionState) {
  return Promise.allSettled([
    state.executionSurfaceRuntimeDispose?.(),
    state.programShellsDispose(),
    state.modelTransportEndpoints.close(),
  ])
}

export function makeExecutorSessionHost(deps: {
  readonly channel: Pick<
    RunnerChannelApi,
    | "emitOpened"
    | "emitClosed"
    | "emitStateChanged"
    | "emitStreamEvent"
    | "emitFinalOutput"
    | "releaseTurn"
    | "callRuntimePack"
    | "cancellationSignal"
    | "cancellationReason"
  >
  readonly bootstrap: Pick<
    RunnerHostSessionBootstrapApi,
    "turnLlmHost" | "modelTransport"
  >
  readonly bootstrapState: (input: {
    readonly sandboxInput: SandboxRunInput
    readonly sessionId: string
    readonly modelRequired: boolean
    readonly emitStreamEvent: (event: SandboxStreamEvent) => void
    readonly log: (message: string) => void
  }) => Promise<HostSessionState>
  readonly loadExecutor: (
    execution: ExecutorProcessorExecution,
  ) => Promise<ExecutorDefinition>
  readonly beforeOutput: () => Promise<void>
  readonly sessionEnded: (reason: string) => void
  readonly hosts: ExecutorHosts
  readonly log: (message: string) => void
}) {
  let session: OpenSession | undefined
  let streamWrites: Promise<void> = Promise.resolve()
  let about: RunnerSaidAbout = {}
  const log = (message: string) => deps.log(runnerSaidAbout(about, message))

  const emitStreamEvent = (event: SandboxStreamEvent) => {
    streamWrites = streamWrites
      .then(() => deps.channel.emitStreamEvent(event))
      .catch((cause) =>
        log(
          `Failed to emit stream event: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      )
  }

  const rememberToldInstructions = (
    toldSession: FolderInstructionsSession,
    given: FolderInstructionsTold,
  ) =>
    Effect.runPromise(
      rememberFolderInstructionsTold(toldSession, given).pipe(
        Effect.catch((cause) =>
          Effect.sync(() =>
            log(
              `What this harness session was given of its folder's AGENTS.md files could not be kept: ${cause.message}`,
            ),
          ),
        ),
        Effect.provide(BunServices.layer),
      ),
    )

  let promptWrites: Promise<void> = Promise.resolve()

  const rememberPrompt = (prompt: SessionPrompt) => {
    if (prompt.reaches === "each_open") return promptWrites
    const { session: promptSession, tools, told } = prompt
    const kept = {
      sent:
        prompt.reaches !== "each_request"
          ? []
          : prompt.compacted
            ? null
            : prompt.sent,
      told,
      tools,
    }
    promptWrites = promptWrites.then(() =>
      Effect.runPromise(
        keepPrompt(promptSession, kept).pipe(
          Effect.catch((cause) =>
            Effect.sync(() =>
              log(
                `The instructions this harness session was given could not be kept: ${cause.message}`,
              ),
            ),
          ),
          Effect.provide(BunServices.layer),
        ),
      ),
    )
    return promptWrites
  }

  const promptTellsChanges = (
    current: OpenSession,
    prompt: SessionPrompt,
    turn: RunnerExecutorTurn,
  ) =>
    prompt.reaches !== "each_open" &&
    current.executor.runsWithoutModel !== true &&
    turn.input.program === undefined

  const promptCompacted = (prompt: SessionPrompt) => {
    if (prompt.reaches === "each_open") return
    if (prompt.reaches === "each_request") {
      prompt.compacted = true
      prompt.told = prompt.sent
    } else prompt.told = prompt.parts
    void rememberPrompt(prompt)
  }

  const promptRebuilt = (current: OpenSession, prompt: SessionPrompt) => {
    const configuration = prompt.configured(prompt.parts)
    prompt.compacted = false
    prompt.sent = prompt.parts
    prompt.told = prompt.parts
    current.configuration = configuration
    void rememberPrompt(prompt)
    return configuration
  }

  const live = (operation: string) => {
    const current = session?.live
    if (current === undefined)
      throw new ExecutorSessionRefusal({
        message: `The executor has no live turn, so Outer refuses ${operation} between turns.`,
      })
    if (deps.channel.cancellationSignal().aborted)
      throw new ExecutorSessionRefusal({
        message: `The interrupted turn's grant is revoked, so Outer refuses ${operation}.`,
      })
    return current
  }

  const harnessTools = (
    state: HostSessionState,
    input: SandboxRunInput,
    entries: ReadonlyArray<HostToolInventoryEntry>,
  ) =>
    harnessToolPort({
      toolInventory: state.toolInventory,
      tools: adaptEnabledToolsForSession(
        [...entries],
        state.toolAdaptation,
      ).map((tool) => followsPlacesUse(state.placeInUse, tool)),
      threadPrompt: state.normalizedThreadPrompt,
      operations: input.programOperations ?? [],
      llmHost: state.llmHost,
      place: state.programPlaceHost,
    }).tools

  const callTool = async (call: ExecutorToolCall) => {
    const turn = live(`the ${call.name} tool`)
    turn.toolCalls.count += 1
    const tool = turn.tools.get(call.name)
    if (tool?.execute === undefined)
      throw new ExecutorSessionRefusal({
        message: `${call.name} is not among the tools this turn may use.`,
      })
    const result = await tool.execute(
      call.toolCallId,
      call.arguments,
      call.signal,
      undefined,
      undefined,
    )
    const decoded = Schema.decodeUnknownSync(JsonResultSchema)(
      JSON.stringify(result ?? null),
    )
    const files = session?.state?.toolFiles
    return files === undefined
      ? decoded
      : shownToolResult(decoded, files, turn.imagesShown)
  }

  const runtimePacksOf = (current: OpenSession) =>
    makeHarnessRuntimePacks({
      binding: current.input.runtimePackBinding,
      managedEnvironment: current.input.harnessEnvironment,
      attemptApiEnvironment: current.attemptApi.environment,
      callRuntimePack: async (payload) =>
        decodeRunnerRpcResponseResult({
          method: "host.runtime_pack.call",
          result: await deps.channel.callRuntimePack({
            sessionId: current.open.sessionId,
            ...payload,
          }),
        }),
    })

  const portsFor = (
    current: OpenSession,
    state: HostSessionState,
    outerMcp: OuterMcpServer,
  ): ExecutorPorts => {
    const execution = current.execution
    const identity = nativeHarnessIdentity(execution)
    const access = identity
      ? harnessModelAccess(execution, identity.executorClass)
      : { model: false, heldCredential: false }
    const bridge = state.hostBridge
    const placeCall: ExecutorPlaces["call"] = async (request, options) => {
      if (request.context !== true || current.opensFor === undefined)
        live("a call in another place")
      else if (deps.channel.cancellationSignal().aborted)
        throw new ExecutorSessionRefusal({
          message:
            "The interrupted turn's grant is revoked, so Outer refuses a call in another place.",
        })
      const lifetime = current.modelLifetime.signal
      return await bridge.callPlace(request, {
        signal:
          options?.signal === undefined
            ? lifetime
            : AbortSignal.any([options.signal, lifetime]),
        ...(options?.outlivesTurn === true && request.context !== true
          ? { outlivesTurn: true }
          : {}),
      })
    }
    const placesOf = (call: ExecutorPlaces["call"]): ExecutorPlaces => ({
      call,
      command: async (request) => {
        live("a command child")
        return await bridge.command(request, {
          signal: current.modelLifetime.signal,
        })
      },
      get defaultPlace() {
        return state.placeInUse.current()
      },
      list: async () => {
        if (deps.channel.cancellationSignal().aborted)
          throw new ExecutorSessionRefusal({
            message:
              "The interrupted turn's grant is revoked, so Outer refuses a list of the Task's places.",
          })
        return (await bridge.listPlaces()).places
      },
    })
    const places = placesOf(placeCall)
    current.contextPlaces = places
    const route = execution.harnessEgressRoute ?? modelRouteOf(state)
    const transport: ProcessorModelTransportRuntime | undefined = route && {
      route,
      open: async (transportInput, onEvent, options) => {
        if (session !== current || current.modelLifetime.signal.aborted)
          throw new ExecutorSessionRefusal({
            message: "The executor worker has closed its model connection.",
          })
        if (
          current.live === undefined &&
          current.compacting === undefined &&
          (!(await Effect.runPromise(heldUntilTurn(current))) ||
            session !== current ||
            current.live === undefined)
        ) {
          log(MODEL_BETWEEN_TURNS_REFUSED)
          throw new ExecutorSessionRefusal({
            message: MODEL_BETWEEN_TURNS_REFUSED,
          })
        }
        const cancellation = current.modelLifetime.signal
        const opened = await deps.bootstrap.modelTransport.open(
          transportInput,
          onEvent,
          {
            ...options,
            signal:
              options?.signal === undefined
                ? cancellation
                : AbortSignal.any([options.signal, cancellation]),
          },
        )
        return opened
      },
      send: (input) => deps.bootstrap.modelTransport.send(input),
      halfClose: (streamId) =>
        deps.bootstrap.modelTransport.halfClose(streamId),
      close: (input) => deps.bootstrap.modelTransport.close(input),
      beginModelTurn: () => {
        if (
          deps.channel.cancellationSignal().aborted ||
          (current.live === undefined && current.compacting !== undefined)
        )
          return state.resourceController.snapshot().modelTurns
        live("a model turn")
        return state.resourceController.beginModelTurn()
      },
      recordModelUsage: (usage) => {
        if (deps.channel.cancellationSignal().aborted) return
        state.resourceController.recordModelUsage(
          decodeProcessorModelTransportUsage(usage),
        )
      },
    }
    const model: ProcessorHarnessModelTransportRuntime | undefined =
      transport && {
        ...transport,
        serveHttp: (input) =>
          state.modelTransportEndpoints.serveHttp(
            transport,
            input,
            current.executor.modelEndpointAdapters ?? [],
            execution.modelEndpointAdapters ?? [],
          ),
      }
    const ports: ExecutorPorts = {
      log,
      runtimePacks: runtimePacksOf(current),
      serveLocalHttp: state.modelTransportEndpoints.serveLocal,
      claimLocalHttpPort:
        execution.localHttpServer === true
          ? state.modelTransportEndpoints.claimLocalHttpPort
          : undefined,
      outerMcp,
      callTool,
      authorizeNativeTool: async (request) => {
        const turn = live("a native tool")
        turn.toolCalls.count += 1
        return await turn.native.authorizeNativeTool(request)
      },
      recordNativeToolResult: async (request) =>
        await live("a native tool result").native.recordNativeToolResult(
          request,
        ),
      hookNativeToolResult: async (request) =>
        await live("a native tool result").native.hookNativeToolResult(request),
      requestInput: async (request) => {
        live("a question")
        return await bridge.requestNativeInput(request)
      },
      model: access.model ? model : undefined,
      readHeldCredential: access.heldCredential
        ? () => bridge.readHarnessCredential().then((read) => read.credential)
        : undefined,
      call:
        execution.liveCall === true
          ? liveCallRuntime(bridge.voiceCall)
          : undefined,
      places,
      folderInstructions: () => current.folderInstructions,
      keepOwnFiles: (files) => ownFilesKept(state.input, files),
      holdSkills: (held) =>
        bridge
          .holdSkills(held)
          .then((answer) => answer.held)
          .catch(() => []),
      requestTurn: async (request) => {
        if (session !== current || current.modelLifetime.signal.aborted)
          return false
        const setWake =
          request.woke === true &&
          current.live === undefined &&
          current.woke === undefined
        if (setWake) {
          current.woke = {
            text: request.text,
            adopted: Deferred.makeUnsafe<boolean>(),
          }
          const arrived = current.wakeArrived
          current.wakeArrived = undefined
          if (arrived !== undefined) Deferred.doneUnsafe(arrived, Effect.void)
        }
        try {
          const answered = await bridge.requestTurn({
            key: `${current.open.sessionId}:${crypto.randomUUID()}`,
            text: request.text,
          })
          if (setWake && !answered.told) settleWake(current, false)
          return answered.told
        } catch (cause) {
          if (setWake) settleWake(current, false)
          throw cause
        }
      },
    }
    return ports
  }

  const configurationFor = (
    current: OpenSession,
    state: HostSessionState,
    ports: ExecutorPorts,
    tools: ReadonlyArray<ExecutorToolSpec>,
  ): ExecutorConfiguration => ({
    executorId: current.executor.id,
    executorClass:
      nativeHarnessIdentity(current.execution)?.executorClass ?? "witnessed",
    sessionId: current.open.harnessSessionId,
    title: current.open.configuration.session.title,
    callName: current.open.configuration.session.callName,
    callVoice: current.open.configuration.session.callVoice,
    workspace: {
      primaryDir: state.directories.workspacePrimaryDir,
      processorDir: state.directories.workspaceProcessorDir,
      extraDir: state.directories.workspaceExtraDir,
      ...workspaceTaskFolder(state.input),
      folderNames: folderNamesOf(state.input),
    },
    systemPrompt: "",
    model: state.model && {
      provider: state.model.provider,
      id: state.model.id,
      reasoning: state.model.reasoning === true,
      contextWindow: state.model.contextWindow ?? 128_000,
      maxTokens: state.model.maxTokens,
    },
    reasoning: current.open.configuration.reasoning,
    speed: current.open.configuration.speed,
    route: ports.model?.route,
    tools,
    nativeTools: nativeHarnessTools({
      authority: current.execution.harnessToolAuthority,
    }),
    ...(current.execution.harnessToolAuthority?.hostingPlaces === undefined
      ? {}
      : {
          hostingPlaces: current.execution.harnessToolAuthority.hostingPlaces,
        }),
    ownCodeMode: ownCodeMode(state),
    settings: nativeHarnessSettings(current.execution),
    approval: harnessApprovalOf(state.input),
    attemptApiEnvironment: withAttemptApiPath(current.attemptApi),
  })

  const hostConfigurationOf = (
    current: OpenSession,
    configuration: Pick<ExecutorConfiguration, "executorClass" | "route">,
  ): ExecutorHostConfiguration => {
    const selected = current.input.threadPrompt?.model
    const metadata = current.input.modelProviderMetadata?.find(
      (entry) =>
        entry.providerID === selected?.providerID &&
        entry.modelID === selected.modelID,
    )
    const base = {
      model: metadata?.input && { id: metadata.modelID, input: metadata.input },
      executorClass: configuration.executorClass,
      offersTools: current.input.processorToolBoundary !== "none",
    }
    return configuration.route === undefined
      ? base
      : { ...base, route: configuration.route }
  }

  const joinHost = (
    current: OpenSession,
    configuration: Pick<ExecutorConfiguration, "executorClass" | "route">,
    runtimePacks: ExecutorPorts["runtimePacks"],
  ) =>
    current.executor.host?.holds !== "many"
      ? Promise.resolve(undefined)
      : deps.hosts.join({
          executor: current.executor,
          sessionId: current.open.sessionId,
          configuration: hostConfigurationOf(current, configuration),
          runtimePacks,
          binding: current.input.runtimePackBinding,
          managedEnvironment: current.input.harnessEnvironment,
          instanceDir: current.input.runnerDirectories?.instanceDir,
          hostLocalHttpPorts: current.input.hostLocalHttpPorts,
        })

  const hostFor = (
    current: OpenSession,
    resuming: boolean,
    configuration: ExecutorConfiguration,
    ports: ExecutorPorts,
  ) =>
    current.executor.host?.holds !== "one"
      ? joinHost(current, configuration, ports.runtimePacks)
      : resuming
        ? Promise.resolve(undefined)
        : deps.hosts.take({
            executor: current.executor,
            sessionId: current.open.sessionId,
            configuration,
            ports,
            managedEnvironment: current.input.harnessEnvironment,
          })

  const startHarness = (
    current: OpenSession,
    resuming: boolean,
    configuration: ExecutorConfiguration,
    ports: ExecutorPorts,
  ) =>
    hostFor(current, resuming, configuration, ports)
      .then((host) =>
        resuming
          ? (current.executor.resume?.(configuration, ports, host) ??
            Promise.reject(
              Executor.cannotResume(
                `${current.executor.name} cannot pick up a session where it left off.`,
              ),
            ))
          : current.executor.open(configuration, ports, host),
      )
      .catch(refusedBy(resuming ? "resume_refused" : "start_refused"))

  const followHarnessEnd = (current: OpenSession) => {
    const handle = current.handle
    void current.executor.ended?.(handle).then((reason) => {
      if (current.handle !== handle) return
      current.ended = reason
      if (current.live === undefined) deps.sessionEnded(reason)
    })
  }

  const reopenHarness = async (
    current: OpenSession,
    resuming: boolean,
    configuration: ExecutorConfiguration,
    ports: ExecutorPorts,
  ) => {
    const closing = current.handle
    current.handle = undefined
    await current.executor.close(closing)
    if (session !== current || current.modelLifetime.signal.aborted) return
    const handle = await startHarness(current, resuming, configuration, ports)
    if (session !== current || current.modelLifetime.signal.aborted) {
      await current.executor.close(handle).catch(() => undefined)
      return
    }
    current.handle = handle
    followHarnessEnd(current)
  }

  const rebuildHarness = async (current: OpenSession) => {
    const { prompt, ports } = current
    current.rebuildDue = undefined
    if (
      prompt === undefined ||
      ports === undefined ||
      current.ended !== undefined
    )
      return
    const refused = await reopenHarness(
      current,
      true,
      promptRebuilt(current, prompt),
      ports,
    ).then(
      () => undefined,
      (cause: unknown) => messageOf(cause),
    )
    if (refused === undefined) return
    current.ended = `${current.executor.name} could not open again with its instructions as they are now after its session was compacted: ${refused}`
    if (current.live === undefined) deps.sessionEnded(current.ended)
  }

  const openHarness = async (
    current: OpenSession,
    input: SandboxRunInput,
    handOver: RunnerHarnessRebuild | undefined,
    inTurn: boolean,
  ) => {
    const cutOff = current.resume
    current.resume = false
    const state = await deps.bootstrapState({
      sandboxInput: input,
      sessionId: current.open.harnessSessionId,
      modelRequired: current.executor.runsWithoutModel !== true,
      emitStreamEvent,
      log,
    })
    try {
      const model = state.model
      const started =
        model &&
        (await state.providerRuntime.runModifyingHook("session.start.before", {
          source: cutOff || input.processorSessionId ? "resume" : "startup",
          threadId: input.threadId,
          processorSessionId: state.currentProcessorSessionId,
          runId: input.runId,
          workspaceDir: state.directories.workspacePrimaryDir,
          model: hookModel(model),
        }))
      if (started?.block)
        throw new ExecutorSessionRefusal({
          message:
            started.blockReason ||
            "Blocked by service hook before starting session.",
        })
      const tools = harnessTools(state, state.input, state.toolInventory)
        .map(toolSpec)
        .filter((tool) => ownCodeMode(state) || tool.exposure !== "code_mode")
      const outerMcp = makeOuterMcp({
        tools,
        callTool,
        serveLocal: state.modelTransportEndpoints.serveLocal,
      })
      current.outerMcp = outerMcp
      const ports = portsFor(current, state, outerMcp)
      const placeContext =
        input.programPlace === undefined || current.contextPlaces === undefined
          ? undefined
          : makePlaceContext({
              places: current.contextPlaces,
              place: placeInUseOr(state, input.programPlace),
              run: input,
              log,
            })
      current.placeContext = placeContext
      if (inTurn) placeContext?.warm()
      const configuredBefore = {
        ...configurationFor(current, state, ports, tools),
        ...(await Effect.runPromise(
          attemptApiSocket(current.attemptApi.environment),
        )),
        ...(handOver?.checkpoint === undefined
          ? {}
          : { checkpoint: handOver.checkpoint }),
      }
      const programCatalog = tools.some(
        (tool) => tool.name === CODE_MODE_PROGRAM_TOOL,
      )
        ? executionSurfaceProgramCatalog(state.executionSurfaceRuntimeState)
        : undefined
      const partsAtOpen = distinctParts([
        ...current.open.configuration.prompt,
        ...(started?.additionalContexts ?? []).flatMap((text, index) =>
          promptSlot(`hook:${index}`, text),
        ),
        ...promptSlot("task.folders", foldersInstruction(input).join("\n\n")),
        ...accountFilesInstruction(input.folderExecutionDirectory).flatMap(
          ({ text, gone }) => promptSlot("account.files", text, { gone }),
        ),
        ...promptSlot(
          "message.files",
          messageFilesInstruction(input).join("\n\n"),
        ),
        ...(placeContext === undefined
          ? []
          : [
              ...promptSlot(
                "place.folders",
                placeFoldersInstruction({
                  folderExecutionDirectory: input.placeFolderExecutionDirectory,
                }).join("\n\n"),
              ),
              ...accountFilesInstruction(
                input.placeFolderExecutionDirectory,
              ).flatMap(({ text, gone }) =>
                promptSlot("account.files", text, { gone }),
              ),
              ...promptSlot(
                "place.message.files",
                PLACE_MESSAGE_FILES_INSTRUCTION,
              ),
            ]),
        ...promptLines(
          "not-here",
          missingMcpProgramLines(input.mcpServerExecutions),
        ),
        ...promptLines(
          "not-here",
          state.unlistedMcpServers.map(
            (server) =>
              `${server.serverName} isn't available here: it did not list its tools for this run (${server.reason}), so none are offered; a later run tries again.`,
          ),
        ),
        ...(await Effect.runPromise(
          skillsInstruction(state, placeContext !== undefined).pipe(
            Effect.provide(BunPath.layer),
          ),
        )),
        ...promptSlot("program.catalog", programCatalog?.namespaces),
        ...promptSlot("program.signatures", programCatalog?.signatures, {
          change: "untold",
        }),
        ...(current.executor.instructions?.(configuredBefore, ports) ?? []),
      ])
      const reaches = current.executor.promptReaches ?? "each_request"
      const promptSession = folderInstructionsSessionOf(current, state)
      const toolsKey = await Effect.runPromise(
        promptToolsKey(tools, configuredBefore.nativeTools).pipe(
          Effect.provide(BunServices.layer),
        ),
      )
      const configured = (parts: PromptParts) => ({
        ...configuredBefore,
        systemPrompt: runnerPromptText(parts),
      })
      const native = nativeHarnessIdentity(current.execution) !== undefined
      const saved = cutOff
        ? handOver?.checkpoint === undefined
        : native && handOver?.missed !== undefined
      const kept =
        saved && reaches !== "each_open"
          ? Option.getOrUndefined(
              await Effect.runPromise(
                keptPrompt(promptSession).pipe(
                  Effect.provide(BunServices.layer),
                ),
              ),
            )
          : undefined
      const partsNow = withGoneParts(kept?.told, partsAtOpen)
      const again =
        saved && reaches === "each_request"
          ? sentAgain(kept, partsNow, toolsKey)
          : undefined
      const sent = again ?? partsNow
      const resumingWith: ExecutorConfiguration =
        again === undefined
          ? configured(sent)
          : { ...configured(sent), systemPromptKept: true }
      const resumed = saved
        ? await startHarness(current, true, resumingWith, ports).then(
            (handle) => ({ handle }),
            (cause) => {
              if (
                !native ||
                handOver === undefined ||
                !(cause instanceof ExecutorRefused) ||
                cause.kind !== "resume_refused"
              )
                throw cause
              log(
                `${current.executor.name} could not pick its own session up, so it starts a new one told the Task's conversation from Outer's record: ${cause.message}`,
              )
              return undefined
            },
          )
        : undefined
      const handle =
        resumed === undefined
          ? await startHarness(current, false, configured(partsAtOpen), ports)
          : resumed.handle
      const prompt: SessionPrompt = {
        session: promptSession,
        reaches,
        parts: resumed === undefined ? partsAtOpen : partsNow,
        tools: toolsKey,
        configured,
        sent: resumed === undefined ? partsAtOpen : sent,
        told:
          resumed === undefined
            ? partsAtOpen
            : kept === undefined
              ? reaches === "new_conversation"
                ? []
                : partsNow
              : kept.sent === null
                ? partsNow
                : kept.told,
        compacted: false,
      }
      void rememberPrompt(prompt)
      current.state = state
      current.ports = ports
      current.configuration =
        resumed === undefined ? configured(prompt.sent) : resumingWith
      current.prompt = prompt
      current.handle = handle
      followHarnessEnd(current)
      const startFolder = state.directories.workspacePrimaryDir
      current.opening = {
        handedOver:
          (resumed === undefined ? handOver?.text : handOver?.missed) ?? "",
        ifRefused: resumed === undefined ? undefined : handOver?.text,
        heldBy: resumed === undefined ? undefined : handOver?.heldBy,
        resumed: resumed !== undefined,
        pickedUp: cutOff,
        taskFolderText:
          placeContext === undefined
            ? () => Promise.resolve(taskFolderTurnText(input, startFolder))
            : placeContext.taskFolderText,
        folderInstructions:
          placeContext === undefined
            ? () =>
                Effect.runPromise(
                  folderInstructionsTurnText(input, startFolder).pipe(
                    Effect.provide(BunServices.layer),
                  ),
                )
            : placeContext.folderInstructions,
      }
      return state
    } catch (cause) {
      await current.outerMcp?.close()
      current.outerMcp = undefined
      await disposeState(state)
      throw cause
    }
  }

  const attemptLlm =
    (current: OpenSession, state: HostSessionState) =>
    (): LlmHarness | undefined => {
      const ports = current.ports
      const configuration = current.configuration
      if (
        current.executor.llm === undefined ||
        ports === undefined ||
        configuration === undefined
      )
        return undefined
      return {
        harness: current.execution.processorId,
        open: async ({ executor, sessionIndex }) => {
          const opened = await current.executor.llm?.({
            configuration,
            ports,
            workspace: {
              primaryDir: state.directories.workspacePrimaryDir,
              processorDir: Effect.runSync(
                Path.Path.pipe(
                  Effect.map((path) =>
                    path.join(
                      state.directories.workspaceProcessorDir,
                      "llm",
                      String(sessionIndex),
                    ),
                  ),
                  Effect.provide(BunPath.layer),
                ),
              ),
            },
            system: LLM_SYSTEM_PROMPT,
            model: executor.model,
            thinking: executor.thinking,
            speed: executor.speed,
            maxTokens: executor.maxTokens,
            log,
          })
          if (opened === undefined)
            throw new ExecutorSessionRefusal({
              message: `${current.executor.id} has no one-turn llm() mode.`,
            })
          return opened
        },
      }
    }

  const turnsGoingLive = new Map<string, Deferred.Deferred<boolean>>()
  let lastEndedAttemptId: string | undefined
  let savedReplyHandedOnBy: string | undefined

  const goingLive = (attemptId: string) => {
    const existing = turnsGoingLive.get(attemptId)
    if (existing !== undefined) return existing
    const signal = Deferred.makeUnsafe<boolean>()
    turnsGoingLive.set(attemptId, signal)
    return signal
  }

  const wentLive = (attemptId: string, live: boolean) =>
    Deferred.doneUnsafe(goingLive(attemptId), Effect.succeed(live))

  const harnessTurnsEnding = new Map<string, Deferred.Deferred<void>>()

  const harnessTurnEnd = (attemptId: string) => {
    const existing = harnessTurnsEnding.get(attemptId)
    if (existing !== undefined) return existing
    const signal = Deferred.makeUnsafe<void>()
    harnessTurnsEnding.set(attemptId, signal)
    return signal
  }

  const harnessTurnEnded = (attemptId: string) =>
    Deferred.doneUnsafe(harnessTurnEnd(attemptId), Effect.void)

  const refusalAfterTurn = (attemptId: string): Promise<RunnerSteerAnswer> => {
    const ending = harnessTurnsEnding.get(attemptId)
    if (ending === undefined) return Promise.resolve("after_turn")
    return Effect.runPromise(
      Deferred.await(ending).pipe(
        Effect.timeoutOption(REFUSED_STEER_WAITS_FOR_TURN_END_MS),
        Effect.map((ended) =>
          Option.isSome(ended) ? "after_turn" : "refused",
        ),
      ),
    )
  }

  const bindTurn = (
    current: OpenSession,
    state: HostSessionState,
    input: SandboxRunInput,
    attemptId: string,
  ) => {
    state.input = input
    about = { taskId: input.taskId ?? about.taskId, attemptId }
    state.placeInUse.given(input.programPlace)
    state.resourceController = turnResourceController({
      attemptId,
      cancellationSignal: deps.channel.cancellationSignal(),
      cancellationReason: deps.channel.cancellationReason,
    })
    state.llmHost = deps.bootstrap.turnLlmHost(
      state,
      attemptLlm(current, state),
    )
    const settleRule = makeProgramSettleRule(
      executionSurfaceProgramStatus(state.executionSurfaceRuntimeState),
    )
    const tools = harnessTools(
      state,
      input,
      state.toolInventory.filter((entry) => grantAllows(entry, input)),
    )
      .map(settleRule.track)
      .map((tool) => handsFolderInstructions(current, tool))
    current.opensFor = undefined
    current.live = {
      attemptId,
      input,
      settleRule,
      imagesShown: noImagesShown(),
      toolCalls: { count: 0 },
      tools: new Map(tools.map((tool) => [tool.name, tool])),
      native: nativeToolAuthority({
        harnessId:
          nativeHarnessIdentity(current.execution)?.harnessId ??
          current.executor.id,
        authority: current.execution.harnessToolAuthority,
        authorizePermission: state.hostBridge.authorizePermission,
        recordToolIntent: state.hostBridge.recordToolIntent,
        toolCallHook: state.hostBridge.toolCallHook,
        folders: harnessFolderViews(input),
        sourceSpace: input.spaceId,
        workspaceDirectory: state.directories.workspacePrimaryDir,
        ownCodeMode: ownCodeMode(state),
        approval: harnessApprovalOf(input),
        commandSandbox: {
          platform: process.platform,
          writableRoots: commandSandboxWritableRoots(state.directories, input),
          launcher: execServerCommandLauncherOf(process.env),
          network: harnessApprovalOf(input).commandNetwork,
          environment: {
            ...current.attemptApi.environment,
            ...current.input.sessionEnvironment,
          },
          ...pathPrefixOf(current.attemptApi),
          environmentFile: state.commandEnvironmentFile,
        },
      }),
    }
    return current.live
  }

  const writeOutput = async (output: SandboxRunOutput) => {
    await deps.beforeOutput()
    const state = session?.state
    const adjusted = state
      ? await state.providerRuntime
          .runModifyingHook("run.finalize.before", { output })
          .then((hooked) =>
            hooked?.output ? { ...output, ...hooked.output } : output,
          )
      : output
    await state?.modelTransportEndpoints.suspend()
    await streamWrites
    await deps.channel.emitFinalOutput(
      state
        ? withInvocationRuntimeResourceState({
            output: adjusted,
            controller: state.resourceController,
          })
        : adjusted,
    )
  }

  const turnInputOf = (
    current: OpenSession,
    turn: RunnerExecutorTurn,
  ): SandboxRunInput => ({
    ...current.input,
    runId: turn.attemptId,
    attemptId: turn.attemptId,
    prompt: turn.input.text,
    programInput: turn.input.program?.input,
    messageFiles:
      turn.input.files === undefined
        ? undefined
        : turn.input.files.map((file) => ({ ...file })),
    harnessApproval: turn.input.approval ?? current.input.harnessApproval,
  })

  const stopPrograms = async (current: OpenSession) => {
    await executionSurfaceProgramStop(
      current.state?.executionSurfaceRuntimeState,
    )?.("The turn was interrupted.")
  }

  const stopProgramsLeftByInterrupt = async (
    current: OpenSession,
    interrupted: AbortSignal,
  ) => {
    if (!interrupted.aborted) return
    await Effect.runPromise(
      Effect.promise(() => stopPrograms(current).catch(() => undefined)).pipe(
        Effect.timeoutOption(INTERRUPT_BOUND_MS),
      ),
    )
  }

  const takeStartedHarness = async (
    current: OpenSession,
    input: SandboxRunInput,
    handOver: RunnerHarnessRebuild | undefined,
  ) => {
    const started = current.started
    current.started = undefined
    if (started === undefined || !(await started)) return handOver
    const startedWith = current.open.start?.rebuildContext
    if (
      canonicalJson([handOver ?? null, harnessApprovalOf(input)]) ===
      canonicalJson([startedWith ?? null, harnessApprovalOf(current.input)])
    )
      return handOver
    const startedFresh =
      startedWith?.missed !== undefined &&
      current.opening?.ifRefused === undefined
    await closeHarness(current)
    return startedFresh && handOver !== undefined
      ? { ...handOver, missed: undefined }
      : handOver
  }

  const sessionLacksTurn = async (
    current: OpenSession,
    turn: RunnerExecutorTurn,
  ) => {
    const opening = current.opening
    if (
      turn.input.textIfUntaken === undefined ||
      opening?.pickedUp !== true ||
      !opening.resumed
    )
      return false
    const executor = current.executor
    if (executor.holdsTurn === undefined) return true
    const holds = await executor
      .holdsTurn(current.handle, turn.attemptId)
      .catch((cause: unknown) => {
        log(
          `${executor.id} could not say whether its saved session holds the cut-off turn, so the turn's message is given again: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
        return false
      })
    return !holds
  }

  const sessionHoldsWhatTheRecordCounts = async (
    current: OpenSession,
    state: HostSessionState,
  ) => {
    const opening = current.opening
    const heldBy = opening?.heldBy
    if (
      opening?.resumed !== true ||
      heldBy === undefined ||
      heldBy.length === 0
    )
      return false
    const executor = current.executor
    if (executor.holdsTurn === undefined) return false
    const session = folderInstructionsSessionOf(current, state)
    for (const held of heldBy) {
      const holds = await Effect.runPromise(
        Effect.tryPromise(() =>
          executor.holdsTurn === undefined
            ? Promise.resolve(false)
            : executor.holdsTurn(current.handle, held.attemptId),
        ).pipe(
          Effect.timeoutOption(HOLDS_TURN_BOUND_MS),
          Effect.map((answered) =>
            Option.getOrElse(answered, () => {
              log(
                `${executor.id} did not say within ${HOLDS_TURN_BOUND_MS} ms whether its saved session holds the turn of ${held.attemptId}, so the Task's conversation is given from Outer's record.`,
              )
              return false
            }),
          ),
          Effect.catch((cause) =>
            Effect.sync(() => {
              log(
                `${executor.id} could not say whether its saved session holds the turn of ${held.attemptId}, so the Task's conversation is given from Outer's record: ${cause.message}`,
              )
              return false
            }),
          ),
        ),
      )
      if (!holds) {
        log(
          `${executor.id}'s saved session does not hold the turn of ${held.attemptId}, so the Task's conversation is given from Outer's record.`,
        )
        return false
      }
      if (held.refs.length === 0) continue
      const given = await Effect.runPromise(
        inputsGiven(session, held.attemptId).pipe(
          Effect.provide(BunServices.layer),
        ),
      )
      const taken = Option.match(given, {
        onNone: () => new Set<string>(),
        onSome: (record) => new Set(record.inputRefs),
      })
      if (held.refs.some((ref) => !taken.has(ref))) {
        log(
          `No record says ${executor.id}'s saved session took every message of ${held.attemptId}, so the Task's conversation is given from Outer's record.`,
        )
        return false
      }
    }
    return true
  }

  const savedReplyOfCutOffTurn = async (
    current: OpenSession,
    state: HostSessionState,
    turn: RunnerExecutorTurn,
  ) => {
    const opening = current.opening
    const executor = current.executor
    if (
      opening?.pickedUp !== true ||
      !opening.resumed ||
      executor.finishedTurn === undefined
    )
      return undefined
    const given = await Effect.runPromise(
      inputsGiven(
        folderInstructionsSessionOf(current, state),
        turn.attemptId,
      ).pipe(Effect.provide(BunServices.layer)),
    )
    if (Option.isNone(given) || inputsGivenUnusable.has(turn.attemptId)) {
      log(
        `No record says which messages the cut-off turn ${turn.attemptId} was given, so its reply is not handed on and the turn goes on.`,
      )
      return undefined
    }
    const reply = await executor
      .finishedTurn(current.handle, turn.attemptId)
      .catch((cause: unknown) => {
        log(
          `${executor.id} could not say whether its saved session holds the end of the cut-off turn, so the turn goes on: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
        return undefined
      })
    if (reply === undefined) return undefined
    if (given.value.replyBefore !== null && reply === given.value.replyBefore) {
      log(
        `${executor.id}'s saved session ends with the reply it held before the cut-off turn ${turn.attemptId} was last prompted, so that reply is not handed on and the turn goes on.`,
      )
      return undefined
    }
    return { reply, answered: given.value.inputRefs }
  }

  let inputsGivenWrites: Promise<void> = Promise.resolve()

  const inputsGivenUnusable = new Set<string>()

  const keepGiven = (
    current: OpenSession,
    state: HostSessionState,
    attemptId: string,
    inputRefs: ReadonlyArray<string>,
    replyBefore: string | null | undefined,
  ) => {
    const session = folderInstructionsSessionOf(current, state)
    inputsGivenWrites = inputsGivenWrites.then(() =>
      inputsGivenUnusable.has(attemptId)
        ? undefined
        : Effect.runPromise(
            keepInputsGiven({
              session,
              attemptId,
              inputRefs,
              replyBefore,
            }).pipe(
              Effect.catch((cause) =>
                Effect.sync(() => {
                  inputsGivenUnusable.add(attemptId)
                  log(
                    `Which messages this harness turn was given could not be kept, so a reply it saves is not handed on after a restart: ${cause.message}`,
                  )
                }).pipe(
                  Effect.andThen(forgetInputsGiven(session)),
                  Effect.catch((removal) =>
                    Effect.sync(() =>
                      log(
                        `The record of which messages this harness turn was given could not be removed either: ${removal.message}`,
                      ),
                    ),
                  ),
                ),
              ),
              Effect.provide(BunServices.layer),
            ),
          ),
    )
    return inputsGivenWrites
  }

  const keepSteerGiven = async (
    current: OpenSession,
    attemptId: string,
    inputRefs: ReadonlyArray<string> | undefined,
  ) => {
    if (
      inputRefs === undefined ||
      inputRefs.length === 0 ||
      current.state === undefined ||
      current.executor.steersTakenEnterTheTurn !== true
    )
      return
    await keepGiven(current, current.state, attemptId, inputRefs, undefined)
  }

  const promptedBefore = async (
    current: OpenSession,
    state: HostSessionState,
    attemptId: string,
  ) => {
    if (
      current.opening?.pickedUp === true ||
      current.promptedBefore.has(attemptId)
    )
      return true
    const recorded = await Effect.runPromise(
      inputsGiven(folderInstructionsSessionOf(current, state), attemptId).pipe(
        Effect.provide(BunServices.layer),
      ),
    )
    if (Option.isSome(recorded)) return true
    const executor = current.executor
    if (current.opening?.resumed !== true || executor.holdsTurn === undefined)
      return false
    return executor.holdsTurn(current.handle, attemptId).catch(() => true)
  }

  const replyAlreadySaved = async (current: OpenSession, attemptId: string) => {
    const executor = current.executor
    if (executor.finishedTurn === undefined) return null
    return executor.finishedTurn(current.handle, attemptId).then(
      (reply) => reply ?? null,
      () => undefined,
    )
  }

  const runTurn = async (
    current: OpenSession,
    turn: RunnerExecutorTurn,
  ): Promise<SandboxRunOutput> => {
    await current.rebuilding
    current.rebuilding = undefined
    if (current.ended !== undefined)
      throw new ExecutorRefused({
        kind: "executor_refused",
        code: EXECUTOR_SESSION_GONE,
        message: current.ended,
      })
    const asked = turnInputOf(current, turn)
    const handOver = await takeStartedHarness(
      current,
      asked,
      turn.input.rebuildContext,
    )
    const state =
      current.state ?? (await openHarness(current, asked, handOver, true))
    const saved = await savedReplyOfCutOffTurn(current, state, turn)
    if (saved !== undefined) {
      current.opening = undefined
      savedReplyHandedOnBy = turn.attemptId
      wentLive(turn.attemptId, false)
      log(
        `${current.executor.id}'s saved session holds the reply that ended the cut-off turn ${turn.attemptId}, so that reply is handed on and the model is not asked again.`,
      )
      const result = Executor.settle.succeeded(saved.reply, {
        body: saved.reply,
      })
      return await executorTurnOutput({
        result,
        processorSessionId: state.currentProcessorSessionId,
        metadata: {
          ...result.metadata,
          processorId: current.execution.processorId,
          harnessId: current.execution.harnessId,
          [CUT_OFF_REPLY_ANSWERED_INPUTS]: saved.answered,
        },
      })
    }
    const reliesOnHeld =
      turn.input.textIfHeld !== undefined ||
      (current.opening?.heldBy?.length ?? 0) > 0
    const held =
      reliesOnHeld && (await sessionHoldsWhatTheRecordCounts(current, state))
    if (reliesOnHeld && !held && current.opening !== undefined)
      current.opening = {
        ...current.opening,
        handedOver: current.opening.ifRefused ?? current.opening.handedOver,
        heldBy: undefined,
      }
    const input =
      held && turn.input.textIfHeld !== undefined
        ? {
            ...asked,
            prompt: turn.input.textIfHeld,
            messageFiles:
              turn.input.filesIfHeld === undefined
                ? asked.messageFiles
                : turn.input.filesIfHeld.map((file) => ({ ...file })),
          }
        : turn.input.textIfUntaken !== undefined &&
            (await sessionLacksTurn(current, turn))
          ? { ...asked, prompt: turn.input.textIfUntaken }
          : asked
    await deps.channel.emitStateChanged()
    const learning = state.mcpToolsLearning
    state.mcpToolsLearning = undefined
    if (
      learning !== undefined &&
      (learning.learnedAfterAdmission ||
        (await reportListedMcpTools({
          hostBridge: state.hostBridge,
          listed: learning.listed,
        })))
    ) {
      await closeHarness(current)
      throw new ExecutorRefused({
        kind: "start_refused",
        code: EXECUTOR_MCP_TOOLS_LEARNED,
        message:
          "Outer learned the tools of an MCP server this run had none of, so the run starts again with them before any model call.",
      })
    }
    const turnLive = bindTurn(current, state, input, turn.attemptId)
    let wakeGiven = current.woke
    current.heard = wakeGiven?.text
    state.modelTransportEndpoints.resume()
    const prompted = await promptedBefore(current, state, turn.attemptId)
    current.promptedBefore.add(turn.attemptId)
    if (
      turn.input.inputRefs !== undefined &&
      turn.input.program === undefined
    ) {
      const replyBefore = prompted
        ? await replyAlreadySaved(current, turn.attemptId)
        : null
      if (replyBefore === undefined) {
        inputsGivenUnusable.add(turn.attemptId)
        await Effect.runPromise(
          forgetInputsGiven(folderInstructionsSessionOf(current, state)).pipe(
            Effect.catch((cause) =>
              Effect.sync(() =>
                log(
                  `The record of which messages this harness turn was given could not be removed: ${cause.message}`,
                ),
              ),
            ),
            Effect.provide(BunServices.layer),
          ),
        )
      } else
        await keepGiven(
          current,
          state,
          turn.attemptId,
          turn.input.inputRefs,
          replyBefore,
        )
    }
    wentLive(turn.attemptId, true)
    if (current.executor.readsFolderInstructions !== true)
      current.placeContext?.warm()
    const model = state.model
    const submitted =
      model &&
      (await state.providerRuntime.runModifyingHook("prompt.submit.before", {
        prompt: input.prompt,
        threadId: input.threadId,
        processorSessionId: state.currentProcessorSessionId,
        runId: input.runId,
        workspaceDir: state.directories.workspacePrimaryDir,
        model: hookModel(model),
        promptParts: input.promptParts,
        transcriptPromptParts: input.transcriptPromptParts,
      }))
    if (submitted?.block)
      return {
        status: "error",
        result: null,
        error:
          submitted.blockReason ||
          "Blocked by service hook before submitting prompt.",
        newProcessorSessionId: state.currentProcessorSessionId,
      }
    try {
      if (deps.channel.cancellationSignal().aborted)
        return await executorTurnOutput({
          result: Executor.settle.canceled(
            deps.channel.cancellationReason() ?? "The turn was interrupted.",
          ),
          processorSessionId: state.currentProcessorSessionId,
          metadata: { processorId: current.execution.processorId },
        })
      let opening = current.opening
      current.opening = undefined
      const harnessReads = current.executor.readsFolderInstructions === true
      const toldSession = folderInstructionsSessionOf(current, state)
      const instructions =
        opening === undefined ? undefined : await opening.folderInstructions()
      if (opening !== undefined && harnessReads)
        current.folderInstructions = instructions
      const instructionsNow =
        opening === undefined && !harnessReads
          ? current.placeContext === undefined
            ? await Effect.runPromise(
                folderInstructionsTurnText(
                  input,
                  state.directories.workspacePrimaryDir,
                ).pipe(
                  Effect.orElseSucceed(() => undefined),
                  Effect.provide(BunServices.layer),
                ),
              )
            : await current.placeContext.folderInstructions()
          : instructions
      const taskFolderText =
        opening === undefined ? undefined : await opening.taskFolderText()
      const fresh = opening?.resumed === false
      let recorded = fresh
        ? FOLDER_INSTRUCTIONS_UNKNOWN
        : await Effect.runPromise(
            folderInstructionsLastTold(toldSession).pipe(
              Effect.provide(BunServices.layer),
            ),
          )
      if (fresh)
        await rememberToldInstructions(toldSession, FOLDER_INSTRUCTIONS_UNKNOWN)
      let told = fresh ? folderInstructionsKnown(undefined) : recorded
      current.handFolderInstructions = async (folderNames) => {
        const found = await Promise.all(
          folderNames.map((folderName) =>
            current.placeContext === undefined
              ? Effect.runPromise(
                  taskFolderRootInstructions(input, folderName).pipe(
                    Effect.provide(BunServices.layer),
                  ),
                )
              : current.placeContext.rootInstructions(folderName),
          ),
        )
        const handing = folderInstructionsToHand(
          told,
          found.filter((file) => file !== undefined),
          folderInstructionsMaxBytes(input),
        )
        if (handing === undefined) return undefined
        told = handing.told
        return handing.text
      }
      let historyCompacted = false
      const prompt = current.prompt
      const promptToldBefore = prompt?.told
      const telling =
        prompt !== undefined && promptTellsChanges(current, prompt, turn)
          ? prompt
          : undefined
      const interrupted = deps.channel.cancellationSignal()
      const attached = await attachedMedia(
        current,
        await messageFilesOnDisk(
          input,
          input.messageFiles,
          runnerAttachedFolder(state.directories.workspaceProcessorDir),
        ),
        state.directories.workspacePrimaryDir,
      )
      const attachedFresh =
        input.messageFiles === asked.messageFiles
          ? attached
          : await attachedMedia(
              current,
              await messageFilesOnDisk(
                asked,
                asked.messageFiles,
                runnerAttachedFolder(state.directories.workspaceProcessorDir),
              ),
              state.directories.workspacePrimaryDir,
            )
      const inPlace =
        current.placeContext === undefined
          ? new Map<string, PlacedMessageFile>()
          : await current.placeContext.messageFiles(
              asked.messageFiles,
              state.directories.workspacePrimaryDir,
            )
      const toldPrompt = withResizeSentences(
        messageFilePathsInPlace(
          await messageFilePathsTold(
            input,
            submitted?.prompt ?? input.prompt,
            input.messageFiles,
          ),
          inPlace,
        ),
        attached.sentences,
      )
      const toldFresh =
        input === asked
          ? toldPrompt
          : withResizeSentences(
              messageFilePathsInPlace(
                await messageFilePathsTold(
                  asked,
                  asked.prompt,
                  asked.messageFiles,
                ),
                inPlace,
              ),
              attachedFresh.sentences,
            )
      const takeTurn = () => {
        const openingFolder =
          opening === undefined
            ? undefined
            : openingFolderText([
                taskFolderText,
                harnessReads
                  ? undefined
                  : folderInstructionsToGive(told, instructions),
              ])
        if (opening !== undefined)
          told = folderInstructionsKnown(
            instructions,
            handedFolderInstructionsOf(told),
          )
        const changes =
          telling === undefined
            ? undefined
            : promptChanges(
                telling.told,
                telling.parts,
                telling.reaches === "each_request",
              )
        if (telling !== undefined) telling.told = telling.parts
        const historyLine =
          current.historyLineOwed === true
            ? HISTORY_AFTER_COMPACTION
            : undefined
        delete current.historyLineOwed
        const said = openingFolderText([
          opening?.resumed === false ? toldFresh : toldPrompt,
          changes,
          openingFolder,
          historyLine,
        ])
        const woke = wakeGiven
        wakeGiven = undefined
        const optional: TurnAdditions = {}
        if (woke !== undefined)
          optional.wake = {
            asked:
              (turn.input.inputRefs?.length ?? 0) <= 1 &&
              (submitted?.prompt ?? input.prompt).includes(woke.text.trim()),
            release: () => {
              if (current.woke === woke) settleWake(current, true)
            },
          }
        const unsent =
          telling?.reaches === "each_request"
            ? promptChanges(telling.sent, telling.parts, true)
            : undefined
        const given: Array<ExecutorGivenBack> = [
          ...(instructionsNow === undefined || harnessReads
            ? []
            : [
                {
                  text: folderInstructionsGivenBack(instructionsNow),
                  heldIfContains: instructionsNow,
                },
              ]),
          ...(unsent === undefined
            ? []
            : [{ text: unsent, heldIfContains: unsent }]),
          {
            text: HISTORY_AFTER_COMPACTION,
            heldIfContains: HISTORY_AFTER_COMPACTION,
          },
        ]
        optional.afterCompaction = {
          given,
          savedInSession: () => {
            if (instructionsNow !== undefined && !harnessReads)
              told = folderInstructionsKnown(instructionsNow)
            if (telling !== undefined) telling.told = telling.parts
          },
        }
        return current.executor
          .turn(
            current.handle,
            {
              turnId: turn.attemptId,
              text: withContexts(
                said ?? "",
                opening === undefined ? [] : [opening.handedOver],
              ),
              parts: input.promptParts?.filter((part) =>
                part.type === "input_image" || part.type === "file"
                  ? takesMedia(current, part.mime)
                  : true,
              ),
              files: (opening?.resumed === false ? attachedFresh : attached)
                .files,
              program: turn.input.program && {
                source: turn.input.program.source,
              },
              approval: harnessApprovalOf(input),
              transcript: {
                threadPrompt: toHostThreadPrompt(state.normalizedThreadPrompt),
                promptParts: input.transcriptPromptParts ?? input.promptParts,
                toolDescriptors: state.toolInventory.map(
                  (entry) => entry.descriptor,
                ),
              },
              ...optional,
            },
            (event: ProcessorStreamEvent) => {
              if (event.type === "executor.compacted") {
                told = folderInstructionsAfterCompaction(told, harnessReads)
                historyCompacted = true
                current.historyLineOwed = true
                if (prompt !== undefined) promptCompacted(prompt)
              }
              if (input.threadId) state.toolCallStream.emitStreamEvent(event)
            },
          )
          .catch(refusedBy("executor_refused"))
          .finally(() => stopProgramsLeftByInterrupt(current, interrupted))
      }
      if (turn.compactFirst === true) {
        const compactedFirst =
          opening?.resumed === false
            ? await compactionBeforeTurnNotRun(
                current,
                `${current.executor.name} started a new session for this turn, told the conversation from Outer's record, so it has nothing to compact.`,
              )
            : await compactBeforeTurn(current, state)
        if (compactedFirst) {
          told = folderInstructionsAfterCompaction(told, harnessReads)
          historyCompacted = true
        }
      }
      const taken = takeTurn().catch(async (cause) => {
        if (
          nativeHarnessIdentity(current.execution) === undefined ||
          !(cause instanceof ExecutorRefused) ||
          cause.kind !== "resume_refused" ||
          opening?.ifRefused === undefined ||
          current.configuration === undefined ||
          current.ports === undefined
        )
          throw cause
        log(
          `${current.executor.name} could not pick its own session up for this turn, so it starts a new one told the Task's conversation from Outer's record: ${cause.message}`,
        )
        await reopenHarness(
          current,
          false,
          prompt === undefined
            ? current.configuration
            : promptRebuilt(current, prompt),
          current.ports,
        )
        opening = {
          ...opening,
          handedOver: opening.ifRefused,
          ifRefused: undefined,
          resumed: false,
        }
        await rememberToldInstructions(toldSession, FOLDER_INSTRUCTIONS_UNKNOWN)
        recorded = FOLDER_INSTRUCTIONS_UNKNOWN
        told = folderInstructionsKnown(undefined)
        return takeTurn()
      })
      const completed = await taken
        .catch(async (cause) => {
          if (
            !(cause instanceof ExecutorRefused) ||
            !COMPACTS_AND_TAKES_AGAIN.has(cause.code) ||
            current.executor.compact === undefined ||
            current.configuration === undefined ||
            current.ports === undefined
          )
            throw cause
          const acted = turnLive.toolCalls.count > 0
          const refused = cause
          const compacted = await current.executor
            .compact(current.handle)
            .catch(async (cause: unknown) => {
              log(
                `${current.executor.id} could not compact its session after "${refused.message}", so the session is given up and the turn starts again in a new one: ${messageOf(cause)}`,
              )
              await current.executor
                .forget?.(current.handle)
                .catch((cause: unknown) =>
                  log(
                    `${current.executor.id} could not forget the session it gave up, so its next start may open that session again: ${messageOf(cause)}`,
                  ),
                )
              throw new ExecutorRefused({
                kind: "executor_refused",
                code: acted
                  ? EXECUTOR_SESSION_UNUSABLE_AFTER_TOOLS
                  : EXECUTOR_SESSION_UNUSABLE,
                message: `This Task's ${current.executor.name} session could not take another request (${refused.message}) and could not be compacted, so it is given up and the turn starts again in a new session.`,
              })
            })
          emitStreamEvent({
            type: "executor.compacted",
            harness: current.executor.id,
            ...compacted,
          })
          await streamWrites
          told = folderInstructionsAfterCompaction(told, harnessReads)
          historyCompacted = true
          current.historyLineOwed = true
          await reopenHarness(
            current,
            true,
            prompt === undefined
              ? current.configuration
              : promptRebuilt(current, prompt),
            current.ports,
          )
          state.modelTransportEndpoints.forgetRequestsReceived()
          if (acted) {
            log(
              `${current.executor.id} compacted its session after "${cause.message}", but this turn had already used tools, so it is not taken again; the next turn goes on in the compacted session.`,
            )
            throw cause
          }
          return takeTurn()
        })
        .catch(async (cause) => {
          if (historyCompacted)
            await rememberToldInstructions(
              toldSession,
              FOLDER_INSTRUCTIONS_UNKNOWN,
            )
          throw cause
        })
      const received = state.modelTransportEndpoints.largestRequestReceived()
      if (
        !historyCompacted &&
        received > COMPACT_AT_REQUEST_RECEIVED_BYTES &&
        current.executor.compact !== undefined &&
        current.configuration !== undefined &&
        current.ports !== undefined
      )
        await current.executor.compact(current.handle).then(
          async (compacted) => {
            emitStreamEvent({
              type: "executor.compacted",
              harness: current.executor.id,
              ...compacted,
            })
            await streamWrites
            told = folderInstructionsAfterCompaction(told, harnessReads)
            historyCompacted = true
            state.modelTransportEndpoints.forgetRequestsReceived()
            log(
              `${current.executor.id} compacted its session at the end of a turn, since its requests reached ${received} bytes before Outer left older images out.`,
            )
            if (
              current.configuration !== undefined &&
              current.ports !== undefined
            )
              await reopenHarness(
                current,
                true,
                prompt === undefined
                  ? current.configuration
                  : promptRebuilt(current, prompt),
                current.ports,
              )
          },
          (cause: unknown) =>
            log(
              `${current.executor.id} could not compact its session at the end of a turn whose requests reached ${received} bytes: ${messageOf(cause)}`,
            ),
        )
      if (historyCompacted || !sameFolderInstructionsTold(told, recorded))
        await rememberToldInstructions(toldSession, told)
      if (prompt !== undefined) {
        if (
          prompt.compacted &&
          runnerPromptText(prompt.sent) === runnerPromptText(prompt.parts)
        )
          promptRebuilt(current, prompt)
        else if (
          prompt.compacted &&
          current.handle !== undefined &&
          current.executor.holdsBackgroundWork?.(current.handle) !== true
        ) {
          if (current.executor.startsBeforePrompt === true)
            current.rebuildDue = true
          else await rebuildHarness(current)
        } else if (prompt.compacted || prompt.told !== promptToldBefore)
          void rememberPrompt(prompt)
        await promptWrites
      }
      const result = turnLive.settleRule.settle(completed)
      return await executorTurnOutput({
        result,
        processorSessionId: state.currentProcessorSessionId,
        metadata: {
          ...result.metadata,
          processorId: current.execution.processorId,
          harnessId: current.execution.harnessId,
        },
      })
    } finally {
      await state.llmHost.close()
    }
  }

  const compactionBeforeTurnNotRun = async (
    current: OpenSession,
    reason: string,
  ) => {
    log(
      `${current.executor.id} did not compact its session before this turn, so the turn goes on in the session as it is: ${reason}`,
    )
    emitStreamEvent({
      type: "executor.compaction_failed",
      harness: current.executor.id,
      reason,
      beforeTurn: true,
    })
    await streamWrites
    return false
  }

  const compactBeforeTurn = async (
    current: OpenSession,
    state: HostSessionState,
  ) => {
    const failed = (reason: string) =>
      compactionBeforeTurnNotRun(current, reason)
    if (
      current.executor.compact === undefined ||
      current.configuration === undefined ||
      current.ports === undefined
    )
      return failed(`${current.executor.name} cannot compact its session.`)
    const compacted = await current.executor.compact(current.handle).then(
      (answer) => answer,
      (cause: unknown) => messageOf(cause),
    )
    if (typeof compacted === "string")
      return failed(
        compacted.length > 0
          ? compacted
          : `${current.executor.name} could not compact its session.`,
      )
    emitStreamEvent({
      type: "executor.compacted",
      harness: current.executor.id,
      ...compacted,
      beforeTurn: true,
    })
    await streamWrites
    const prompt = current.prompt
    if (current.configuration !== undefined && current.ports !== undefined)
      await reopenHarness(
        current,
        true,
        prompt === undefined
          ? current.configuration
          : promptRebuilt(current, prompt),
        current.ports,
      )
    state.modelTransportEndpoints.forgetRequestsReceived()
    log(
      `${current.executor.id} compacted its session before this turn, since the conversation was long and its prompt cache had run out.`,
    )
    return true
  }

  const pickUpToCompact = async (
    sessionId: string,
  ): Promise<RunnerCompactAnswer | undefined> => {
    const current = session
    if (
      current?.open.sessionId !== sessionId ||
      current.ended !== undefined ||
      current.handle !== undefined ||
      current.live !== undefined ||
      current.compacting !== undefined ||
      turnsGoingLive.size > 0
    )
      return undefined
    if (current.started !== undefined) await current.started
    const rebuild = current.open.start?.rebuildContext
    if (
      current.handle !== undefined ||
      current.state !== undefined ||
      rebuild?.missed === undefined
    )
      return undefined
    const refused = await openHarness(current, current.input, rebuild, false)
      .then(() => undefined)
      .catch((cause: unknown) => messageOf(cause))
    if (refused === undefined) return undefined
    log(
      `${current.executor.id} could not pick its session up to compact it between turns: ${refused}`,
    )
    return {
      outcome: "failed",
      reason:
        refused.length > 0
          ? refused
          : `${current.executor.name} could not pick its session up.`,
    }
  }

  const compactBetweenTurns = async (
    current: OpenSession,
    state: HostSessionState,
  ): Promise<RunnerCompactAnswer> => {
    const harnessReads = current.executor.readsFolderInstructions === true
    const toldSession = folderInstructionsSessionOf(current, state)
    await current.rebuilding
    if (current.ended !== undefined || current.handle === undefined)
      return {
        outcome: "unavailable",
        reason: "This Task's harness session is not open.",
      }
    state.modelTransportEndpoints.resume()
    try {
      if (current.executor.compact === undefined)
        return {
          outcome: "unavailable",
          reason: `${current.executor.name} cannot compact its session.`,
        }
      const compacted = await current.executor.compact(current.handle)
      current.historyLineOwed = true
      const recorded = await Effect.runPromise(
        folderInstructionsLastTold(toldSession).pipe(
          Effect.provide(BunServices.layer),
        ),
      )
      state.modelTransportEndpoints.forgetRequestsReceived()
      const { configuration, ports, prompt } = current
      if (configuration !== undefined && ports !== undefined)
        await reopenHarness(
          current,
          true,
          prompt === undefined ? configuration : promptRebuilt(current, prompt),
          ports,
        )
      await rememberToldInstructions(
        toldSession,
        folderInstructionsAfterCompaction(recorded, harnessReads),
      )
      await promptWrites
      log(
        `${current.executor.id} compacted its session between turns, while the Task was idle.`,
      )
      return {
        outcome: "compacted",
        harness: current.executor.id,
        summary: compacted.summary,
        firstKeptEntryId: compacted.firstKeptEntryId,
        retainedContext: compacted.retainedContext,
        ...(compacted.checkpoint === undefined
          ? {}
          : { checkpoint: compacted.checkpoint }),
      }
    } catch (cause) {
      const reason = messageOf(cause)
      log(
        `${current.executor.id} could not compact its session between turns: ${reason}`,
      )
      return {
        outcome: "failed",
        reason:
          reason.length > 0
            ? reason
            : `${current.executor.name} could not compact its session.`,
      }
    } finally {
      await current.state?.modelTransportEndpoints.suspend()
    }
  }

  const closeHarness = async (current: OpenSession) => {
    const { handle, state, outerMcp } = current
    current.handle = undefined
    current.state = undefined
    current.ports = undefined
    current.configuration = undefined
    current.outerMcp = undefined
    current.prompt = undefined
    current.rebuildDue = undefined
    if (handle !== undefined)
      await current.executor
        .close(handle)
        .catch((cause) =>
          log(
            `Executor close failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          ),
        )
    deps.hosts.leave(current.open.sessionId)
    await outerMcp?.close()
    if (state !== undefined) await disposeState(state)
  }

  const warmHost = (current: OpenSession) => {
    const route = current.execution.harnessEgressRoute
    if (current.executor.host?.holds !== "many" || route === undefined)
      return undefined
    return joinHost(
      current,
      {
        executorClass:
          nativeHarnessIdentity(current.execution)?.executorClass ??
          "witnessed",
        route,
      },
      runtimePacksOf(current),
    ).catch((cause) =>
      log(
        `The harness host could not start ahead of the first turn: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    )
  }

  return {
    open: async (open: RunnerExecutorOpen) => {
      if (session !== undefined)
        throw new ExecutorSessionRefusal({
          message: "An executor session is already open in this worker.",
        })
      const execution = open.configuration.capabilities.processorExecution
      if (execution === undefined)
        throw new ExecutorSessionRefusal({
          message: "The executor session names no harness.",
        })
      const attemptApi = open.configuration.capabilities.attemptApi
      const guestApi =
        attemptApi === undefined
          ? undefined
          : await Effect.runPromise(adoptGuestAttemptApi(attemptApi))
      let opened: OpenSession
      try {
        const executor = await deps.loadExecutor(execution)
        const configured = sandboxRunInputFromSessionConfiguration(
          open.configuration,
        )
        const input: SandboxRunInput =
          guestApi === undefined
            ? configured
            : {
                ...configured,
                sessionEnvironment: {
                  ...configured.sessionEnvironment,
                  ...guestApi.environment,
                },
              }
        about = { taskId: input.taskId }
        opened = {
          modelLifetime: new AbortController(),
          promptedBefore: new Set(),
          open,
          attemptApi: await Effect.runPromise(attemptApiOf(input)),
          execution,
          input,
          executor,
          resume: open.resume === true,
          ...(guestApi === undefined
            ? {}
            : { disposeGuestApi: guestApi.dispose }),
        }
      } catch (cause) {
        await guestApi?.dispose().catch(() => undefined)
        throw cause
      }
      const { executor } = opened
      session = opened
      await deps.channel.emitOpened({
        sessionId: open.sessionId,
        digest: open.digest,
        executorId: executor.id,
        ...(executor.host === undefined ? {} : { holds: executor.host.holds }),
      })
      if (open.resume !== true) opened.warming = warmHost(opened)
      if (
        open.start !== undefined &&
        open.resume !== true &&
        executor.startsBeforePrompt === true
      ) {
        opened.started = openHarness(
          opened,
          opened.input,
          open.start.rebuildContext,
          false,
        ).then(
          () => true,
          () => false,
        )
        opened.startedAhead = opened.started
      }
    },
    turn: async (turn: RunnerExecutorTurn) => {
      const current = session
      const attemptId = turn.attemptId
      goingLive(attemptId)
      harnessTurnEnd(attemptId)
      try {
        if (current?.open.sessionId !== turn.sessionId)
          throw new ExecutorSessionRefusal({
            message: "The worker has no open executor session for this turn.",
          })
        await current.compacting
        current.opensFor = attemptId
        const output = await runTurn(current, turn)
          .catch((cause) =>
            cause instanceof ExecutorRefused
              ? refusedOutput(cause)
              : Promise.reject(cause),
          )
          .finally(() => {
            if (current.opensFor === attemptId) current.opensFor = undefined
            harnessTurnEnded(attemptId)
          })
        await writeOutput(output)
        if (
          current.ended === undefined &&
          output.termination?.kind === "error" &&
          (output.termination.stopReason.kind === "executor_refused" ||
            output.termination.stopReason.kind === "resume_refused")
        )
          await closeHarness(current)
        else if (current.rebuildDue === true)
          current.rebuilding = rebuildHarness(current)
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        log(`Executor turn failed: ${message}`)
        await current?.state?.providerRuntime
          .runModifyingHook("run.stop.before", {
            reason: "error",
            threadId: current.live?.input.threadId,
            processorSessionId: current.state.currentProcessorSessionId,
            runId: current.live?.input.runId,
            error: message,
          })
          .catch(() => undefined)
        await writeOutput({
          status: "error",
          result: null,
          error: message,
        }).catch((writeFailure) => {
          if (!deps.channel.cancellationSignal().aborted) throw writeFailure
          log(
            `An interrupted turn could not report its end: ${writeFailure instanceof Error ? writeFailure.message : String(writeFailure)}`,
          )
        })
      } finally {
        if (current !== undefined) {
          current.live = undefined
          current.heard = undefined
          settleWake(current, false)
        }
        wentLive(attemptId, false)
        turnsGoingLive.delete(attemptId)
        harnessTurnEnded(attemptId)
        harnessTurnsEnding.delete(attemptId)
        lastEndedAttemptId = attemptId
        deps.channel.releaseTurn()
        if (current?.ended !== undefined) deps.sessionEnded(current.ended)
      }
    },
    steer: async (steer: RunnerExecutorSteer): Promise<RunnerSteerAnswer> => {
      if (steer.attemptId === lastEndedAttemptId) return "after_turn"
      const live = await Effect.runPromise(
        Deferred.await(goingLive(steer.attemptId)).pipe(
          Effect.timeoutOption(STEER_WAITS_FOR_LIVE_TURN_MS),
        ),
      )
      if (Option.isNone(live)) turnsGoingLive.delete(steer.attemptId)
      if (
        !Option.getOrElse(live, () => false) &&
        savedReplyHandedOnBy === steer.attemptId
      )
        return "after_turn"
      const current = session
      if (
        !Option.getOrElse(live, () => false) ||
        current?.handle === undefined ||
        current.live?.attemptId !== steer.attemptId
      )
        return "refused"
      const attached = await attachedMedia(
        current,
        current.live?.input === undefined
          ? steer.files
          : await messageFilesOnDisk(
              current.live.input,
              steer.files,
              current.state === undefined
                ? undefined
                : runnerAttachedFolder(
                    current.state.directories.workspaceProcessorDir,
                  ),
            ),
        current.state?.directories.workspacePrimaryDir ?? "",
      )
      const inPlace =
        current.placeContext === undefined
          ? new Map<string, PlacedMessageFile>()
          : await current.placeContext.messageFiles(
              steer.files,
              current.state?.directories.workspacePrimaryDir ?? "",
            )
      if (
        steer.backgroundNotice === true &&
        current.heard !== undefined &&
        current.heard.trim() === steer.text.trim()
      ) {
        await keepSteerGiven(current, steer.attemptId, steer.inputRefs)
        return "taken"
      }
      const taken = await current.executor.steer(current.handle, {
        text: withResizeSentences(
          messageFilePathsInPlace(
            current.live?.input === undefined
              ? steer.text
              : await messageFilePathsTold(
                  current.live.input,
                  steer.text,
                  steer.files,
                ),
            inPlace,
          ),
          attached.sentences,
        ),
        byPerson: steer.byPerson,
        backgroundNotice: steer.backgroundNotice === true,
        wakeForegroundCommand: steer.wakeForegroundCommand === true,
        files: attached.files,
      })
      if (!taken) return refusalAfterTurn(steer.attemptId)
      await keepSteerGiven(current, steer.attemptId, steer.inputRefs)
      return "taken"
    },
    compact: async (sessionId: string): Promise<RunnerCompactAnswer> => {
      const picked = await pickUpToCompact(sessionId)
      if (picked !== undefined) return picked
      const current = session
      if (
        current?.open.sessionId !== sessionId ||
        current.handle === undefined ||
        current.state === undefined ||
        current.ended !== undefined
      )
        return {
          outcome: "unavailable",
          reason: "This Task's harness session is not open.",
        }
      if (
        current.live !== undefined ||
        current.compacting !== undefined ||
        current.woke !== undefined ||
        turnsGoingLive.size > 0
      )
        return {
          outcome: "busy",
          reason: "This Task's harness session is in use.",
        }
      const compacting = compactBetweenTurns(current, current.state)
      current.compacting = compacting
      try {
        return await compacting
      } finally {
        if (current.compacting === compacting) current.compacting = undefined
      }
    },
    stopCompacting: async (sessionId: string) => {
      const current = session
      const handle = current?.handle
      if (
        current?.open.sessionId !== sessionId ||
        current.compacting === undefined ||
        handle === undefined ||
        current.executor.stopCompacting === undefined
      )
        return
      log(
        `${current.executor.id} stops compacting its session between turns, so a turn can run.`,
      )
      await Effect.runPromise(
        Effect.promise(
          () =>
            current.executor.stopCompacting?.(handle).catch(() => undefined) ??
            Promise.resolve(),
        ).pipe(Effect.timeoutOption(INTERRUPT_BOUND_MS)),
      )
    },
    interrupt: async () => {
      const current = session
      if (current?.handle === undefined) return
      const handle = current.handle
      await Effect.runPromise(
        Effect.promise(() =>
          Promise.allSettled([
            stopPrograms(current),
            current.executor.interrupt(handle),
          ]),
        ).pipe(Effect.timeoutOption(INTERRUPT_BOUND_MS)),
      )
    },
    close: async (sessionId: string) => {
      const current = session
      if (current?.open.sessionId === sessionId) {
        current.modelLifetime.abort("The executor worker closed.")
        settleWake(current, false)
        session = undefined
        await current.started
        await current.warming
        await current.rebuilding
        await current.compacting?.catch(() => undefined)
        await closeHarness(current)
        await current.disposeGuestApi?.().catch(() => undefined)
      }
      await deps.channel.emitClosed()
    },
    spare: async (spare: {
      readonly sessionId: string
      readonly processorDir: string
      readonly localHttpPorts?: ReadonlyArray<number> | undefined
    }) => {
      const current = session
      if (current === undefined || current.executor.host?.holds !== "one")
        return undefined
      await current.startedAhead
      const configuration = current.configuration
      const ports = current.ports
      if (configuration === undefined || ports === undefined) return undefined
      await deps.hosts.park({
        executor: current.executor,
        spare: spare.sessionId,
        sessionId: current.open.sessionId,
        configuration: {
          ...configuration,
          sessionId: spare.sessionId,
          workspace: {
            ...configuration.workspace,
            processorDir: spare.processorDir,
          },
        },
        runtimePacks: ports.runtimePacks,
        binding: current.input.runtimePackBinding,
        managedEnvironment: current.input.harnessEnvironment,
        instanceDir: current.input.runnerDirectories?.instanceDir,
        localHttpPorts: spare.localHttpPorts,
        hostLocalHttpPorts: current.input.hostLocalHttpPorts,
        admitted: current.execution.modelEndpointAdapters ?? [],
      })
      return {
        digest: current.open.digest,
        executorId: current.executor.id,
        holds: "one" as const,
      }
    },
    inTurn: () => turnsGoingLive.size > 0,
    harnessEnded: () => session?.ended,
    executionSurfaceHostControl: () =>
      session?.state?.executionSurfaceHostControl,
    readOnlyCommand: (request: RunnerReadOnlyCommand) =>
      session?.state?.programReadOnlyCommand(request) ??
      Promise.resolve<RunnerReadOnlyCommandResult>({
        kind: "refused",
        message: "This Task's session has not opened its place yet.",
      }),
  }
}

export type ExecutorSessionHost = ReturnType<typeof makeExecutorSessionHost>
