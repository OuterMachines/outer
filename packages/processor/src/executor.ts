import type { AttemptEffortProviderDirective } from "@outer/gate/contracts/effort"
import type {
  RunnerHarnessCheckpoint,
  RunnerPromptPart,
} from "@outer/invocation-runtime-protocol"
import type {
  PlaceCallRequest,
  PlaceCallResult,
} from "@outer/invocation-runtime-protocol/place"
export {
  RunnerHarnessCheckpointSchema,
  type RunnerHarnessCheckpoint,
} from "@outer/invocation-runtime-protocol"
import type { ExecutionSpeedSelection } from "@outer/gate/contracts/execution-selection"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import type {
  NativeInputAnswer,
  NativeInputRequest,
} from "@outer/gate/contracts/native-input"
import type { ExecutorClass } from "@outer/settlement"
import type {
  ProcessorHarnessModelDescriptor,
  ProcessorLlmSession,
  ProcessorLlmSessionInput,
  ProcessorMessageFile,
  ProcessorModelTransportRoute,
  ProcessorRunResult,
  ProcessorSettlementOptions,
  ProcessorStreamEvent,
  ProcessorThreadPrompt,
  ProcessorToolDescriptor,
  ProcessorUserMessagePart,
} from "@outer/processor"
import type {
  ProcessorHarnessCallRuntime,
  ProcessorHarnessLocalEndpoint,
  ProcessorHarnessLocalHandler,
  ProcessorHarnessModelTransportRuntime,
  ProcessorHarnessModelEndpointAdapter,
  ProcessorHarnessNativeToolDecision,
  ProcessorHarnessNativeToolRequest,
  ProcessorHarnessNativeToolResult,
  ProcessorHarnessRuntimePacks,
  ProcessorHarnessSettings,
} from "@outer/processor/harness-runtime"
import {
  createProgrammaticTurnEmitter,
  createSessionEventProcessor,
  createTurnStreamState,
  OUTER_DEFERRED_MCP_SERVER_NAME,
  OUTER_DEFERRED_MCP_TOOL_PREFIX,
  OUTER_MCP_GENERATED_CALL_PREFIX,
  OUTER_MCP_SERVER_NAME,
  OUTER_MCP_TOOL_PREFIX,
} from "@outer/processor/turn"

export {
  OUTER_DEFERRED_MCP_SERVER_NAME,
  OUTER_DEFERRED_MCP_TOOL_PREFIX,
  OUTER_MCP_GENERATED_CALL_PREFIX,
  OUTER_MCP_SERVER_NAME,
  OUTER_MCP_TOOL_PREFIX,
}
import {
  Data,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Schema,
} from "effect"
import { PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION } from "@outer/gate/contracts/invocation"

const ExecutorRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ExecutorRecord = Schema.Schema.Type<typeof ExecutorRecordSchema>
export type ExecutorToolResult = Schema.Schema.Type<typeof Schema.Json>

export const OUTER_EXECUTOR_DEFINITION_MARKER = "__outerExecutorDefinition"
const OUTER_EXECUTOR_DEFINITION_VERSION = "executor_definition_v1"

export type ExecutorPromptPart = RunnerPromptPart

export interface ExecutorToolSpec {
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly parameters?: ExecutorRecord
  readonly exposure?: ProcessorToolDescriptor["exposure"]
}

export interface ExecutorConfiguration {
  readonly executorId: string
  readonly executorClass: ExecutorClass
  readonly sessionId: string
  readonly title?: string
  readonly callName?: string
  readonly callVoice?: string
  readonly workspace: {
    readonly primaryDir: string
    readonly processorDir: string
    readonly extraDir: string
    readonly taskFolder?: string
    readonly folderNames?: ReadonlyArray<string>
  }
  readonly systemPrompt: string
  readonly systemPromptKept?: true
  readonly model?: Omit<
    ProcessorHarnessModelDescriptor,
    "processorExecutionCommit"
  >
  readonly reasoning: AttemptEffortProviderDirective
  readonly speed: ExecutionSpeedSelection
  readonly route?: ProcessorModelTransportRoute
  readonly tools: ReadonlyArray<ExecutorToolSpec>
  readonly nativeTools: ReadonlyArray<string>
  readonly hostingPlaces?: ReadonlyArray<string>
  readonly settings: ProcessorHarnessSettings
  readonly approval: HarnessApproval
  readonly attemptApiEnvironment?: Readonly<Record<string, string>>
  readonly apiSocket?: string
  readonly checkpoint?: RunnerHarnessCheckpoint
}

export interface ExecutorToolCall {
  readonly name: string
  readonly toolCallId: string
  readonly arguments: unknown
  readonly signal: AbortSignal
}

interface ExecutorWorkspace<Session> {
  readonly enabled?: (
    name: string,
    settings: ProcessorHarnessSettings,
  ) => boolean
  readonly methods: Readonly<Record<string, string>>
  invoke(
    session: Session,
    call: ExecutorToolCall & { readonly parentToolCallId: string },
  ): Promise<ExecutorToolResult>
}

export type ExecutorMcpMessage = Schema.Schema.Type<typeof Schema.Json>

export interface ExecutorMcpConnection {
  readonly send: (message: ExecutorMcpMessage) => void
  readonly close: () => void
}

export interface ExecutorMcpEndpoint {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

export interface ExecutorOuterMcp {
  readonly connect: (
    receive: (message: ExecutorMcpMessage) => void,
  ) => ExecutorMcpConnection
  readonly serveHttp: (options?: {
    readonly tools?: ReadonlyArray<string>
  }) => Promise<ExecutorMcpEndpoint>
}

function sharedToolNamePrefix(
  tools: ReadonlyArray<ExecutorToolSpec>,
  spelled: (name: string) => string,
) {
  const counts = new Map<string, number>()
  for (const tool of tools) {
    const name = spelled(tool.name)
    if (!name.endsWith(tool.name)) continue
    const prefix = name.slice(0, name.length - tool.name.length)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let shared: string | undefined
  for (const [prefix, count] of counts)
    if (shared === undefined || count > (counts.get(shared) ?? 0))
      shared = prefix
  return shared
}

function toolNameList(
  tools: ReadonlyArray<ExecutorToolSpec>,
  spelled: (name: string) => string,
) {
  return tools.map((tool) => `${tool.name} is ${spelled(tool.name)}`).join(", ")
}

function outerToolNamesText(
  renamed: ReadonlyArray<ExecutorToolSpec>,
  spelled: (name: string) => string,
) {
  const opening = `Outer MCP server "${OUTER_MCP_SERVER_NAME}"`
  const prefix = sharedToolNamePrefix(renamed, spelled)
  const ruled = renamed.filter(
    (tool) => spelled(tool.name) === `${prefix}${tool.name}`,
  )
  const example = ruled[0]
  if (prefix === undefined || example === undefined)
    return `${opening} names Outer tools: ${toolNameList(renamed, spelled)}.`
  const otherwise = renamed.filter((tool) => !ruled.includes(tool))
  return [
    `${opening} prefixes Outer tools with \`${prefix}\` (e.g. \`${example.name}\` -> \`${prefix}${example.name}\`).`,
    ...(otherwise.length === 0
      ? []
      : [`Exceptions: ${toolNameList(otherwise, spelled)}.`]),
  ].join(" ")
}

export function outerToolsInstruction(
  tools: ReadonlyArray<ExecutorToolSpec>,
  spelled: (name: string) => string,
): ReadonlyArray<ExecutorPromptPart> {
  const renamed = tools.filter((tool) => spelled(tool.name) !== tool.name)
  if (renamed.length === 0) return []
  return [
    {
      id: "harness.tools",
      text: outerToolNamesText(renamed, spelled),
      change: "told",
      list: {
        added: "Tools you now also have:",
        removed: "Tools you no longer have:",
        entries: renamed.map((tool) => ({
          id: spelled(tool.name),
          text: spelled(tool.name),
        })),
      },
    },
  ]
}

export interface ExecutorPlace {
  readonly placeId: string
  readonly name: string
  readonly os: string | null
  readonly architecture: string | null
  readonly default: boolean
  readonly own: boolean
  readonly reachable: boolean
}

export type ExecutorCommandRequest =
  | {
      readonly action: "start"
      readonly toolCallId: string
      readonly placeId: string
      readonly command: string
      readonly title: string
    }
  | {
      readonly action: "hand_over"
      readonly toolCallId: string
      readonly placeId: string
      readonly processId: string
      readonly command: string
      readonly title: string
      readonly earlier: string
      readonly stdoutFrom: number
      readonly stderrFrom: number
    }
  | {
      readonly action: "stop"
      readonly toolCallId: string
      readonly taskId: string
    }
  | {
      readonly action: "check"
      readonly toolCallId: string
      readonly placeId: string
    }

export type ExecutorCommandAnswer =
  | {
      readonly ok: true
      readonly taskId: string
      readonly shortId: string
      readonly title: string
      readonly outputName: string | null
    }
  | { readonly ok: false; readonly message: string }
  | { readonly ok: true; readonly checked: boolean }

export function executorCommandChild(answer: ExecutorCommandAnswer) {
  return answer.ok && "taskId" in answer ? answer : undefined
}

export function executorCommandRefusal(answer: ExecutorCommandAnswer) {
  return answer.ok ? "Outer made no command child." : answer.message
}

export interface ExecutorPlaces {
  readonly defaultPlace?: string
  readonly command?: (
    request: ExecutorCommandRequest,
  ) => Promise<ExecutorCommandAnswer>
  readonly call: (
    request: PlaceCallRequest,
    options?: {
      readonly signal?: AbortSignal
      readonly outlivesTurn?: boolean
    },
  ) => Promise<PlaceCallResult>
  readonly list?: () => Promise<ReadonlyArray<ExecutorPlace>>
}

export interface ExecutorOwnFile {
  readonly path: string
  readonly bytes: Uint8Array
  readonly executable: boolean
}

export interface ExecutorHeldSkill {
  readonly name: string
  readonly folder: string
  readonly file: string
}

export interface ExecutorPorts {
  readonly log: (message: string) => void
  readonly runtimePacks: ProcessorHarnessRuntimePacks
  readonly outerMcp: ExecutorOuterMcp
  readonly claimLocalHttpPort?: () => Promise<{
    readonly port: number
    readonly release: () => void
  }>
  readonly serveLocalHttp: (
    handler: ProcessorHarnessLocalHandler,
  ) => Promise<ProcessorHarnessLocalEndpoint>
  readonly model?: ProcessorHarnessModelTransportRuntime
  readonly callTool: (call: ExecutorToolCall) => Promise<ExecutorToolResult>
  readonly shownToolResult: (
    result: ExecutorToolResult,
  ) => Promise<ExecutorToolResult>
  readonly authorizeNativeTool: (
    request: ProcessorHarnessNativeToolRequest,
  ) => Promise<ProcessorHarnessNativeToolDecision>
  readonly recordNativeToolResult: (request: {
    readonly toolCallId: string
  }) => Promise<void>
  readonly hookNativeToolResult: (request: {
    readonly toolCallId: string
    readonly result: unknown
  }) => Promise<ProcessorHarnessNativeToolResult>
  readonly requestInput: (
    request: NativeInputRequest,
  ) => Promise<NativeInputAnswer>
  readonly readHeldCredential?: () => Promise<string>
  readonly call?: ProcessorHarnessCallRuntime
  readonly places?: ExecutorPlaces
  readonly folderInstructions?: () => string | undefined
  readonly keepOwnFiles?: (
    files: ReadonlyArray<ExecutorOwnFile>,
  ) => Promise<boolean>
  readonly holdSkills?: (input: {
    readonly harness: string
    readonly skills: ReadonlyArray<ExecutorHeldSkill>
  }) => Promise<ReadonlyArray<string>>
  readonly requestTurn?: (request: {
    readonly text: string
    readonly woke?: true
  }) => Promise<boolean>
}

const workspaceArguments = Schema.decodeUnknownOption(
  Schema.StructWithRest(
    Schema.Struct({ place: Schema.optional(Schema.NonEmptyString) }),
    [Schema.Record(Schema.String, Schema.Json)],
  ),
)

export function workspaceRefusal(reason: string) {
  const message = "tool_refused: " + reason
  return {
    content: [{ type: "text", text: message }],
    details: { message },
    isError: true,
  }
}

export async function invokeWorkspaceTool(
  ports: Pick<
    ExecutorPorts,
    | "places"
    | "authorizeNativeTool"
    | "recordNativeToolResult"
    | "hookNativeToolResult"
  >,
  call: ExecutorToolCall,
  invoke: (
    args: Readonly<Record<string, Schema.Json>>,
    place: string,
  ) => Promise<ExecutorToolResult>,
  approval?: "edit",
): Promise<ExecutorToolResult> {
  const decoded = workspaceArguments(call.arguments)
  if (Option.isNone(decoded))
    return workspaceRefusal("Check the workspace arguments and Place name.")
  const { place: named, ...args } = decoded.value
  const place = named ?? ports.places?.defaultPlace
  if (!place)
    return workspaceRefusal(
      "Choose an available Place for this workspace operation.",
    )
  const { name: toolName, toolCallId, signal } = call
  if (signal.aborted) return workspaceRefusal("The operation was canceled.")
  const decision = await ports.authorizeNativeTool({
    toolName,
    toolCallId,
    ...(approval === "edit" ? { placeId: place } : { place }),
    arguments: args,
    runsChangedInput: true,
    returnsChangedResult: true,
  })
  if (decision.decision !== "allow")
    return workspaceRefusal(
      "Workspace access denied. Check the Folder and Place permissions.",
    )
  let result: ExecutorToolResult
  try {
    if (signal.aborted) return workspaceRefusal("The operation was canceled.")
    result = await invoke(decision.changedArguments ?? args, place)
  } finally {
    await ports.recordNativeToolResult({ toolCallId })
  }
  const hooked = await ports.hookNativeToolResult({ toolCallId, result })
  if (hooked.kind === "failed")
    return workspaceRefusal(
      "A workspace result hook failed. Check the operation before retrying.",
    )
  return hooked.kind === "changed" ? hooked.result : result
}

export interface ExecutorTurnInput {
  readonly turnId: string
  readonly text: string
  readonly parts?: ReadonlyArray<ProcessorUserMessagePart>
  readonly files?: ReadonlyArray<ProcessorMessageFile>
  readonly history?: ReadonlyArray<unknown>
  readonly program?: { readonly source: string }
  readonly approval: HarnessApproval
  readonly transcript: {
    readonly threadPrompt?: ProcessorThreadPrompt
    readonly promptParts?: ReadonlyArray<ProcessorUserMessagePart>
    readonly toolDescriptors: ReadonlyArray<ProcessorToolDescriptor>
  }
  readonly afterCompaction?: ExecutorAfterCompaction
  readonly wake?: ExecutorTurnWake
}

export interface ExecutorTurnWake {
  readonly asked: boolean
  readonly release: () => void
}

export interface ExecutorGivenBack {
  readonly text: string
  readonly heldIfContains: string
}

export interface ExecutorAfterCompaction {
  readonly given: ReadonlyArray<ExecutorGivenBack>
  readonly savedInSession: () => void
}

export interface ExecutorSteer {
  readonly text: string
  readonly files?: ReadonlyArray<ProcessorMessageFile>
  readonly byPerson: boolean
  readonly backgroundNotice?: boolean
  readonly wakeForegroundCommand?: boolean
}

export interface ExecutorHostConfiguration {
  readonly options?: ProcessorHarnessSettings["options"]
  readonly model?: {
    readonly id: string
    readonly input: ReadonlyArray<string>
  }
  readonly executorClass: ExecutorClass
  readonly route?: ProcessorModelTransportRoute
  readonly offersTools: boolean
}

export interface ExecutorHostPorts {
  readonly log: (message: string) => void
  readonly runtimePacks: ProcessorHarnessRuntimePacks
  readonly folder: string
  readonly claimLocalHttpPort?: ExecutorPorts["claimLocalHttpPort"]
  readonly serveLocalHttp: (
    handler: ProcessorHarnessLocalHandler,
  ) => Promise<ProcessorHarnessLocalEndpoint>
}

interface ExecutorHostLifecycle<Host, Configuration, Ports> {
  key(
    configuration: Configuration,
    runtimePacks: ProcessorHarnessRuntimePacks,
  ): Promise<string>
  start(configuration: Configuration, ports: Ports): Promise<Host>
  stop(host: Host): Promise<void>
  ended(host: Host): Promise<string>
}

export interface ExecutorManySessionHost<Host> extends ExecutorHostLifecycle<
  Host,
  ExecutorHostConfiguration,
  ExecutorHostPorts
> {
  readonly holds: "many"
}

export interface ExecutorOneSessionHost<Host> extends ExecutorHostLifecycle<
  Host,
  ExecutorConfiguration,
  ExecutorPorts
> {
  readonly holds: "one"
}

export type ExecutorHostDefinition<Host> =
  | ExecutorManySessionHost<Host>
  | ExecutorOneSessionHost<Host>

export interface ExecutorDefinition<Session = unknown, Host = unknown> {
  readonly [OUTER_EXECUTOR_DEFINITION_MARKER]: typeof OUTER_EXECUTOR_DEFINITION_VERSION
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly runsWithoutModel?: true
  readonly messageMediaTypes?: ReadonlyArray<string>
  readonly workspace?: ExecutorWorkspace<Session>
  readonly startsBeforePrompt?: true
  readonly readsFolderInstructions?: true
  readonly steersTakenEnterTheTurn?: true
  readonly promptReaches?: "each_request" | "new_conversation" | "each_open"
  instructions?(
    configuration: ExecutorConfiguration,
    ports: Pick<ExecutorPorts, "places">,
  ): ReadonlyArray<ExecutorPromptPart>
  holdsBackgroundWork?(session: Session): boolean
  readonly host?: ExecutorHostDefinition<Host>
  readonly modelEndpointAdapters?: ReadonlyArray<ProcessorHarnessModelEndpointAdapter>
  open(
    configuration: ExecutorConfiguration,
    ports: ExecutorPorts,
    host?: Host,
  ): Promise<Session>
  turn(
    session: Session,
    input: ExecutorTurnInput,
    emit: (event: ProcessorStreamEvent) => void,
  ): Promise<ProcessorRunResult>
  steer(session: Session, steer: ExecutorSteer): Promise<boolean>
  interrupt(session: Session): Promise<void>
  close(session: Session): Promise<void>
  ended?(session: Session): Promise<string>
  resume?(
    configuration: ExecutorConfiguration,
    ports: ExecutorPorts,
    host?: Host,
  ): Promise<Session>
  holdsTurn?(session: Session, turnId: string): Promise<boolean>
  finishedTurn?(session: Session, turnId: string): Promise<string | undefined>
  forget?(session: Session): Promise<void>
  compact?(session: Session): Promise<{
    readonly summary: string
    readonly firstKeptEntryId: string | null
    readonly retainedContext: string
    readonly checkpoint?: RunnerHarnessCheckpoint
  }>
  stopCompacting?(session: Session): Promise<void>
  llm?(
    input: ProcessorLlmSessionInput & {
      readonly configuration: ExecutorConfiguration
      readonly ports: ExecutorPorts
    },
  ): Promise<ProcessorLlmSession>
}

export class ExecutorRefusal extends Data.TaggedError("ExecutorRefusal")<{
  readonly code: string
  readonly message: string
}> {}

export const EXECUTOR_CANNOT_RESUME = "cannot_resume"
export const EXECUTOR_HOST_LOST = "host_lost"
export const EXECUTOR_MCP_TOOLS_LEARNED = "mcp_tools_learned"
export const EXECUTOR_REQUEST_TOO_LARGE = "request_too_large"
export const EXECUTOR_SESSION_GONE = "session_gone"
export const EXECUTOR_SESSION_UNUSABLE = "session_unusable"
export const EXECUTOR_SESSION_UNUSABLE_AFTER_TOOLS =
  "session_unusable_after_tools"
export const EXECUTOR_PROVIDER_FAILURE = "providerFailure"

const TransientProviderFailureSchema = Schema.Struct({
  [EXECUTOR_PROVIDER_FAILURE]: Schema.Literal("transient"),
})

export function failedTransiently(metadata: ProcessorRunResult["metadata"]) {
  return Schema.is(TransientProviderFailureSchema)(metadata)
}

type ExecutorDefinitionInput<Session, Host> = Omit<
  ExecutorDefinition<Session, Host>,
  typeof OUTER_EXECUTOR_DEFINITION_MARKER
>

const decodeExecutorRecordOption =
  Schema.decodeUnknownOption(ExecutorRecordSchema)

function settle(
  terminalOutcome: "succeeded" | "failed" | "canceled",
  summary: string,
  options?: ProcessorSettlementOptions,
): ProcessorRunResult {
  return {
    schemaVersion: PROCESSOR_ATTEMPT_OUTPUT_SCHEMA_VERSION,
    summary: summary.trim() || "Executor completed without output.",
    settlement: { lifecycle: "terminal", terminalOutcome, continuation: null },
    evidenceRefs: [],
    ...options,
  }
}

function harnessSessionFile(
  configuration: ExecutorConfiguration,
  harness: string,
) {
  return Effect.map(Path.Path, (path) =>
    path.join(
      configuration.workspace.processorDir,
      "sessions",
      harness,
      encodeURIComponent(configuration.sessionId),
    ),
  )
}

function cannotResume(message: string) {
  return new ExecutorRefusal({ code: EXECUTOR_CANNOT_RESUME, message })
}

function modelOf(configuration: ExecutorConfiguration) {
  if (configuration.model === undefined)
    throw new ExecutorRefusal({
      code: "no_model",
      message: `${configuration.executorId} needs a model, and this session was opened without one.`,
    })
  return configuration.model
}

const imageMediaTypes = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const

function acceptsMediaType(inputs: ReadonlyArray<string>, mediaType: string) {
  const mime = mediaType.trim().toLowerCase()
  const slash = mime.indexOf("/")
  if (slash <= 0 || slash === mime.length - 1) return false
  const family = mime.slice(0, slash)
  return inputs.some((input) => {
    const type = input.trim().toLowerCase()
    if (type === mime || type === `${family}/*`) return true
    if (type === "pdf") return mime === "application/pdf"
    return (
      (type === "image" || type === "audio" || type === "video") &&
      type === family
    )
  })
}

function messageMedia(
  files: ReadonlyArray<ProcessorMessageFile>,
  primaryDir: string,
  log: (message: string) => void,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const media = []
    let remaining = 16 * 1024 * 1024
    for (const file of files) {
      const image = file.mediaType.startsWith("image/")
      const path = paths.resolve(primaryDir, file.path)
      const name = file.sourcePath ?? file.path
      const info = yield* fs.stat(path).pipe(Effect.option)
      if (Option.isNone(info) || info.value.type !== "File") {
        log(`The model was not given ${name} because it is not in the folder.`)
        continue
      }
      const size = Number(info.value.size)
      const limit = image ? 5 * 1024 * 1024 : remaining
      if (size > limit || size === 0) {
        log(
          `The model was only told the path of ${name} because its size is outside the attachment limit.`,
        )
        continue
      }
      if (!image) remaining -= size
      const read = fs.readFile(path).pipe(
        Effect.option,
        Effect.map(Option.filter((bytes) => bytes.byteLength === size)),
        Effect.tap((bytes) =>
          Effect.sync(() => {
            if (Option.isNone(bytes))
              log(
                `The model was not given ${name} because it changed or could not be read.`,
              )
          }),
        ),
      )
      media.push({ file, path, read })
    }
    return media
  })
}

export const Executor = {
  imageMediaTypes,
  acceptsMediaType,
  messageMedia,
  make: <Session, Host = unknown>(
    input: ExecutorDefinitionInput<Session, Host>,
  ): ExecutorDefinition<Session, Host> => ({
    ...input,
    [OUTER_EXECUTOR_DEFINITION_MARKER]: OUTER_EXECUTOR_DEFINITION_VERSION,
  }),
  is: (value: unknown): value is ExecutorDefinition => {
    const decoded = decodeExecutorRecordOption(value)
    if (Option.isNone(decoded)) return false
    const candidate = decoded.value
    return (
      candidate[OUTER_EXECUTOR_DEFINITION_MARKER] ===
        OUTER_EXECUTOR_DEFINITION_VERSION &&
      Predicate.isString(candidate.id) &&
      Predicate.isString(candidate.name) &&
      Predicate.isFunction(candidate.open) &&
      Predicate.isFunction(candidate.turn) &&
      Predicate.isFunction(candidate.steer) &&
      Predicate.isFunction(candidate.interrupt) &&
      Predicate.isFunction(candidate.close)
    )
  },
  cannotResume,
  modelOf,
  harnessSession: {
    save: (
      configuration: ExecutorConfiguration,
      harness: string,
      harnessSessionId: string,
    ) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = yield* harnessSessionFile(configuration, harness)
        yield* fileSystem.makeDirectory(path.dirname(file), {
          recursive: true,
        })
        yield* fileSystem.writeFileString(file, harnessSessionId)
      }),
    saved: (configuration: ExecutorConfiguration, harness: string) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem
        const saved = yield* fileSystem.readFileString(
          yield* harnessSessionFile(configuration, harness),
        )
        return saved.trim()
      }).pipe(
        Effect.mapError(() =>
          cannotResume(
            `${harness} has no saved session for ${configuration.sessionId}, so it cannot pick up where it left off.`,
          ),
        ),
      ),
  },
  turn: {
    streamState: { create: createTurnStreamState },
    sessionEventProcessor: { create: createSessionEventProcessor },
    programmaticEmitter: { create: createProgrammaticTurnEmitter },
  },
  settle: {
    succeeded: (summary: string, options?: ProcessorSettlementOptions) =>
      settle("succeeded", summary, options),
    failed: (summary: string, options?: ProcessorSettlementOptions) =>
      settle("failed", summary, options),
    failedTransiently: (
      summary: string,
      options?: ProcessorSettlementOptions,
    ) =>
      settle("failed", summary, {
        ...options,
        metadata: {
          ...options?.metadata,
          [EXECUTOR_PROVIDER_FAILURE]: "transient",
        },
      }),
    canceled: (summary: string, options?: ProcessorSettlementOptions) =>
      settle("canceled", summary, options),
  },
} as const

export function hostedPlaceDescription(
  described: string,
  hostingPlaces: ReadonlyArray<string> | undefined,
) {
  if (hostingPlaces === undefined || hostingPlaces.length === 0)
    return described
  return `${described}. As this turn opened it runs in ${hostingPlaces.join(", ")}; the places tool says why it does not run in another place.`
}
