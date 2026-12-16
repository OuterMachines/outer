import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import {
  normalizeToolProgramFailure,
  type ToolProgramBridgeExtension,
  type ToolProgramRuntimeRunnerConfig,
} from "@outer/services/execution-surface"
import { type ProgramPlaceHost } from "@outer/services/execution-surface/runtime"
import { ProgramJobInputSchema } from "@outer/services/sandbox/runner"
import { CRYO_STATUS, CryoWasmVm } from "@outermachines/cryo"
import { Effect, Schema } from "effect"
import { captureProgram, type CapturedModules } from "#program-source"
import { failureLocation } from "#program-effects"
import {
  ProgramSourceError,
  invalidProgramSource,
} from "@outer/services/execution-surface/program-graph"

const Sample = Schema.Struct({
  file: Schema.String.check(
    Schema.isPattern(/^folder\/\.outer\/workflows\/[a-z0-9][a-z0-9._-]*\.ts$/u),
  ),
  input: Schema.optionalKey(GatewayJsonValueSchema),
})
const request = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      input: Schema.optionalKey(Schema.Unknown),
      serialized: Schema.optionalKey(Schema.String),
    }),
  ),
)
const graph = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      nodes: Schema.NonEmptyArray(Schema.Struct({ key: Schema.String })).check(
        Schema.isMaxLength(64),
      ),
    }),
  ),
)
const refused = (message: string) =>
  normalizeToolProgramFailure({
    source: "tool_refusal",
    declaredCode: "invalid_workflow",
    declaredMessage: "tool_refused: " + message,
  })

export type ProgramToolVisibility = {
  readonly discover?: (
    name: "__outerSearchTools" | "__outerDescribeTool",
    args: string,
  ) => string
  readonly has: (path: string) => boolean
  readonly names: (namespace: string) => readonly string[]
  readonly listed: (item: string) => boolean
}

type Renderer = {
  readonly host: ProgramPlaceHost | undefined
  readonly catalog: (signal: AbortSignal) => Promise<ProgramToolVisibility>
  readonly config: ToolProgramRuntimeRunnerConfig
  readonly bootstrap: (input: Schema.Json | undefined) => string
  readonly read: (vm: CryoWasmVm) => { value: unknown; error: unknown }
}

type Proposal = {
  readonly operation: string
  readonly command?: string
  readonly inputs?: readonly string[]
  readonly outputs?: readonly string[]
  readonly packs?: readonly string[]
  readonly nodes?: number
}

const previewBoundary = new Map([
  ["__outerStoreValue", "store"],
  ["__outerLoadValue", "load"],
  ["__outerAllocTimer", "setTimeout"],
  ["__outerShowImage", "image"],
])

function bridgeOperation(path: string) {
  switch (path) {
    case "__outerImage":
      return "image"
    case "__outerLookup":
      return "tools.places.lookup"
    case "__outerResources":
      return "tools.resources.list"
    case "__outerNextTask":
      return "tools.tasks.asCompleted"
    case "__outerPreview":
      return "tools.workflows.preview"
    case "read":
      return "tools.files.readText"
    case "write":
      return "tools.files.writeText"
    case "llm":
      return "tools.llm.ask"
    case "__outerCommand":
    case "run":
      return "run"
    default:
      return "operation"
  }
}

function preview(
  renderer: Renderer,
  signal: AbortSignal,
  catalog: ProgramToolVisibility,
  modules: CapturedModules | undefined,
  input: Schema.Json | undefined,
  capture: Parameters<typeof failureLocation>[0],
) {
  const { config } = renderer
  const operations: Proposal[] = []
  const clock = Date.now()
  const deadline =
    performance.now() +
    Math.min(
      500,
      config.timeoutMs ?? 500,
      config.programBudget?.timeoutMs ?? 500,
      modules?.budget?.timeoutMs ?? 500,
    )
  const callLimit = Math.min(
    64,
    config.maxToolCalls ?? 64,
    config.programBudget?.maxToolCalls ?? 64,
    modules?.budget?.maxToolCalls ?? 64,
  )
  const missing = new Set<string>()
  let unavailable = false
  const vm = CryoWasmVm.createRaw({
    maxMemoryBytes: Math.min(
      config.memoryLimitBytes ?? Infinity,
      8 * 1024 * 1024,
    ),
    maxStackBytes: Math.min(config.maxStackSizeBytes ?? Infinity, 256 * 1024),
    maxConsoleBytes: 0,
    shouldInterrupt: () =>
      operations.length !== 0 || signal.aborted || performance.now() > deadline,
    onSyncCall: (name, args) => {
      if (operations.length) throw new Error("Preview requires a result")
      if (name === "__outerSearchTools" || name === "__outerDescribeTool")
        return catalog.discover?.(name, args)
      if (name === "__outerToolNames")
        return JSON.stringify(catalog.names(args))
      if (name === "__outerToolListed") return catalog.listed(args) ? "1" : "0"
      if (name === "__outerBudget")
        return JSON.stringify({
          toolCalls: Math.max(0, callLimit - operations.length),
          activeTimeMs: Math.max(0, Math.floor(deadline - performance.now())),
        })
      if (name === "__outerReading")
        return args === "seed" ? "1" : String(clock)
      const local = previewBoundary.get(name)
      if (local) {
        operations.push({ operation: local })
        throw new Error("Preview requires a result")
      }
      if (name !== "__outerPrepareTool" && name !== "__outerPrepareBridge")
        return undefined
      if (operations.length >= callLimit)
        throw new Error("Preview operation limit")
      const id = String(operations.length + 1)
      const call = request(args)
      if (name === "__outerPrepareTool") {
        if (!catalog.has(call.path)) {
          unavailable = true
          operations.push({ operation: "unavailable" })
        } else if (
          call.path === "tools.tasks.create" ||
          call.path === "tools.tool.tool.create_task"
        ) {
          const { nodes } = graph(call.serialized ?? "")
          operations.push({ operation: call.path, nodes: nodes.length })
        } else operations.push({ operation: call.path })
        return id
      }
      if (call.path === "__outerJob") {
        const action = Schema.decodeUnknownSync(ProgramJobInputSchema, {
          onExcessProperty: "error",
        })(call.input)
        if (action.kind === "volume_list") {
          operations.push({ operation: "tools.volumes.list" })
        } else if (action.kind === "volume_describe") {
          missing.add("volume:" + action.alias)
          operations.push({
            operation: "tools.volumes.describe",
            inputs: [action.alias],
          })
        } else if (action.kind === "folder_read") {
          missing.add("read:" + action.alias)
          operations.push({
            operation: "tools.files.read",
            inputs: [action.alias],
          })
        } else if ("alias" in action) {
          const operation = action.kind.slice("folder_".length)
          missing.add(operation + ":" + action.alias)
          operations.push(
            operation === "list"
              ? { operation: "tools.files.list", inputs: [action.alias] }
              : {
                  operation: "tools.files." + operation,
                  outputs: [action.alias],
                },
          )
        } else if (
          action.kind === "run" ||
          action.kind === "select_workspace"
        ) {
          const call = action
          const inputs = "inputs" in call ? call.inputs : undefined
          const outputs = "outputs" in call ? call.outputs : undefined
          const selector = "selector" in call ? call.selector : undefined
          const packs =
            typeof selector === "object" && "require" in selector
              ? selector.require?.runtimePacks
              : undefined
          const { command, require } = call
          const reads = [
            ...new Set(Object.values(inputs ?? {}).map((x) => x.alias)),
          ]
          const writes = [
            ...new Set(Object.values(outputs ?? {}).map((x) => x.alias)),
          ]
          for (const alias of reads) missing.add("read:" + alias)
          for (const alias of writes) missing.add("stage:" + alias)
          operations.push({
            operation: "run",
            command: typeof command === "string" ? "shell" : command[0],
            inputs: reads,
            outputs: writes,
            packs: [
              ...new Set(
                [...(packs ?? []), ...(require?.runtimePacks ?? [])].map(
                  (x) => x.packId,
                ),
              ),
            ],
          })
        } else
          operations.push({
            operation:
              action.kind === "lookup"
                ? "wait"
                : action.kind === "list"
                  ? "work"
                  : action.kind === "cancel_child"
                    ? "cancel"
                    : action.kind,
          })
      } else
        operations.push({
          operation:
            call.path === "__outerNextTask" && !Array.isArray(call.input)
              ? "wait"
              : bridgeOperation(call.path),
        })
      return id
    },
  })
  if (
    vm.eval(renderer.bootstrap(input), "workflow-bootstrap.js") !==
    CRYO_STATUS.COMPLETED
  )
    throw new Error("Preview bootstrap failed")
  if (!modules) throw new Error("A workflow preview needs a module")
  vm.evalModules(modules.plan)
  if (operations.length)
    return {
      operations,
      missing,
      unavailable,
      status: "requires_result" as const,
    }
  const state = renderer.read(vm)
  if (vm.status() !== CRYO_STATUS.COMPLETED || state.error !== undefined) {
    const point = failureLocation(
      capture,
      typeof state.error === "string" ? state.error : "",
    )
    if (point.line !== undefined && point.column !== undefined)
      throw invalidProgramSource(
        "Workflow sample failed. Check the handler and its input.",
        { source: point.source, line: point.line, column: point.column },
      )
    throw new Error("Workflow sample failed")
  }
  return {
    operations,
    missing,
    unavailable,
    status: "ready" as const,
    result: state.value,
  }
}

export function workflowPreview(
  renderer: Renderer,
): ToolProgramBridgeExtension {
  return {
    descriptor: {
      guestPath: "__outerPreview",
      inputBoundaryMode: "inbound_argument",
      outputBoundaryMode: "outbound_result",
      cancellationSupported: true,
      admissionBudget: "tool_call",
      operationKind: "registered_bridge",
    },
    handler: (value, { signal }) =>
      Effect.gen(function* () {
        const sample = yield* Schema.decodeUnknownEffect(Sample, {
          onExcessProperty: "error",
        })(value).pipe(
          Effect.mapError(() =>
            refused(
              "Supply a typed workflow file under folder/.outer/workflows/ and an optional sample input.",
            ),
          ),
        )
        const { modules, capture } = yield* captureProgram(
          sample,
          renderer.host,
          signal,
          true,
        ).pipe(Effect.mapError((error) => refused(error.description)))
        const catalog = yield* Effect.tryPromise({
          try: () => renderer.catalog(signal),
          catch: () => refused("Unable to check current workflow operations."),
        })
        const plan = yield* Effect.try({
          try: () =>
            preview(renderer, signal, catalog, modules, sample.input, capture),
          catch: (error) =>
            refused(
              error instanceof ProgramSourceError
                ? error.description
                : "The workflow sample did not finish within its limits. Check the handler and its input.",
            ),
        })
        if (plan.missing.size) {
          const bindings = yield* Effect.tryPromise({
            try: async () => await renderer.host?.resources?.(),
            catch: () => refused("Unable to check current workflow bindings."),
          })
          for (const binding of bindings ?? []) {
            const stage = "stage:" + binding.alias
            if (
              binding.mode === "volume" &&
              plan.missing.has(stage) &&
              plan.operations.some((proposal) => proposal.command !== undefined)
            )
              plan.missing.add("publish:" + binding.alias)
            if (
              binding.mode === "volume" &&
              binding.actions.includes("list") &&
              binding.actions.includes("read")
            )
              plan.missing.delete("volume:" + binding.alias)
            for (const action of binding.actions)
              if (action !== "stage" || binding.ceiling === "read_write")
                plan.missing.delete(action + ":" + binding.alias)
          }
        }
        return {
          file: capture.entry,
          modules: Object.entries(capture.files).map(([file, item]) => ({
            file,
            digest: item.digest,
          })),
          status:
            plan.unavailable || plan.missing.size ? "unavailable" : plan.status,
          operations: plan.operations,
          missing: [...plan.missing],
          result: plan.result ?? null,
        }
      }),
  }
}
