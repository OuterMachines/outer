import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { personRef } from "@outer/gate/contracts/context-identity"
import { checkedWorker } from "#outer/execution-host/declared-job-place"
import { selectedToolProvider } from "#outer/execution-host/declared-tool-provider"
import { leadDigest } from "@outer/gate/contracts/lead"
import { ManagedMcpServerTargetSchema } from "@outer/gate/contracts/mcp"
import {
  checkToolFiles,
  containsJobFileMarker,
  ManagedMcpToolDescriptorSchema,
  ProgramJobInputFileSchema,
  ProgramJobOutputFileSchema,
  SpaceResourceFailureSchema,
  type DeclaredJobRequest,
  type JobToolWorkload,
} from "@outer/gate/contracts/space-resources"
import { hostPlaceTarget } from "@outer/services/host-process"
import type {
  ProgramJobCommand,
  ProgramJobInput,
} from "@outer/services/sandbox/runner"
import type { PublishedCallable } from "@outer/services/tool"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { prepareSpaceMcpUnlessConfigured } from "#outer/apps/services/mcp-service"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { pluginServerClaims } from "#outer/mcp/plugin-server-claims"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import {
  sourceProviderCapabilities,
  type GatewayPluginRuntimeSource,
} from "#outer/plugins/runtime-source-schema"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { taskToolsAllow } from "#outer/spaces/callable-admission"
import { TaskPromptToolCatalogService } from "#outer/task/ingress/prompt-tool-catalog"
import { TaskQueryService } from "#outer/task/queries/service"

type Scope = {
  readonly personId: string
  readonly taskId: string
  readonly spaceId: string
}
type ToolInput = Extract<ProgramJobInput, { kind: "tool" }>

const denied = () =>
  jobFailure(
    "denied",
    "The selected tool, plugin or Task permissions changed. Check the current catalog before continuing.",
  )
const invalid = () =>
  jobFailure(
    "invalid_request",
    "Use the declared tool arguments and authorized Folder references.",
  )
const unsupported = () =>
  jobFailure(
    "unsupported",
    "The selected worker cannot enforce this tool's execution requirements.",
  )
const validator = new AjvJsonSchemaValidator()

const serverSchema = Schema.Struct({
  serverId: Schema.NonEmptyString,
  targets: Schema.Array(ManagedMcpServerTargetSchema),
  tools: Schema.Array(ManagedMcpToolDescriptorSchema),
  transport: Schema.Literal("stdio"),
})
function managedServer(source: GatewayPluginRuntimeSource, serverId: string) {
  const servers = sourceProviderCapabilities(
    source,
    "managed_mcp_server",
  ).filter((candidate) => candidate.serverId === serverId)
  const raw = servers[0]
  if (
    !raw ||
    servers.length !== 1 ||
    raw.appPlace ||
    raw.handles ||
    raw.screenLook ||
    raw.serves ||
    raw.runsIn ||
    raw.toolsFrom ||
    raw.passwords ||
    (Array.isArray(raw.needs) && raw.needs.length > 0)
  )
    return undefined
  return Option.getOrUndefined(Schema.decodeUnknownOption(serverSchema)(raw))
}

function selectedTool(
  sources: readonly GatewayPluginRuntimeSource[],
  owner: string | null | undefined,
  callable: PublishedCallable,
) {
  const publisher = callable.provenance.publisher
  if (
    publisher.kind !== "dynamic_source" ||
    publisher.sourceKind !== "mcp_server" ||
    !owner
  )
    return undefined
  const source = sources.find((source) => source.pluginId === owner)
  if (!source?.artifactFingerprint) return undefined
  const server = managedServer(source, publisher.sourceId)
  const tools = server?.tools.filter((tool) => tool.name === callable.name)
  const tool = tools?.[0]
  const policy = tool?.execution
  if (
    !server ||
    !tool ||
    tools?.length !== 1 ||
    policy?.mode !== "distributed" ||
    tool.web
  )
    return undefined
  return { source, server, tool, policy }
}

export function resolveJobTool(scope: Scope, address: string) {
  return Effect.gen(function* () {
    const { taskId, spaceId, personId } = scope
    const task = yield* (yield* TaskQueryService).getTask(taskId)
    if (
      Option.isNone(task) ||
      task.value.identity.personId !== personId ||
      task.value.identity.spaceId !== spaceId ||
      !taskToolsAllow(task.value.tools, address)
    )
      return yield* Effect.fail(denied())
    const query = { taskId, spaceId, personId }
    yield* prepareSpaceMcpUnlessConfigured(query)
    const catalog = yield* (yield* TaskPromptToolCatalogService).currentForTask(
      query,
    )
    const callable = catalog.find((entry) => entry.address === address)
    const publisher = callable?.provenance.publisher
    if (
      !callable ||
      publisher?.kind !== "dynamic_source" ||
      publisher.sourceKind !== "mcp_server"
    )
      return yield* Effect.fail(denied())
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      personId,
      {
        scope: yield* pluginScopeForSpace({ personId, spaceId }),
      },
    )
    const rules = yield* (yield* SpaceRulesStore).current(spaceId)
    const claims = pluginServerClaims(sources, spaceId, rules.file.plugins)
    const owner = claims.get(publisher.sourceId.toLowerCase())
    const selected = selectedTool(sources, owner, callable)
    if (!selected) return yield* Effect.fail(denied())
    const { server, source, tool } = selected
    const provider = yield* selectedToolProvider(
      scope,
      selected.policy,
      sources,
      rules.file.plugins,
    )
    const policy = provider?.policy ?? selected.policy
    const implementation = provider?.source ?? source
    const serverId = provider?.policy.serverId ?? server.serverId
    const worker = provider ? managedServer(implementation, serverId) : server
    if (
      !worker ||
      claims.get(serverId.toLowerCase()) !== implementation.pluginId ||
      rules.rules.mcpServers.some(
        (setting) => setting.serverId === serverId && setting.enabled === false,
      )
    )
      return yield* Effect.fail(denied())
    const handlers = worker.tools.filter((entry) => entry.name === tool.name)
    const handler = handlers[0]
    if (
      !handler ||
      handlers.length !== 1 ||
      handler.web ||
      canonicalJson(handler.inputSchema) !== canonicalJson(tool.inputSchema) ||
      canonicalJson(handler.outputSchema ?? null) !==
        canonicalJson(tool.outputSchema ?? null) ||
      (handler.execution &&
        canonicalJson(handler.execution) !== canonicalJson(tool.execution))
    )
      return yield* Effect.fail(unsupported())
    if (
      policy.residency === "external" ||
      policy.network !== "locked" ||
      policy.effects === "external"
    )
      return yield* Effect.fail(unsupported())
    const catalogFingerprint = leadDigest(
      canonicalJson([
        "outer.tool-catalog.v1",
        catalog.map((entry) => canonicalJson(entry)).sort(),
        source.pluginId,
        source.artifactFingerprint,
        tool,
        provider?.binding ?? null,
      ]),
    )
    return {
      address,
      catalogFingerprint,
      policy,
      server,
      source: implementation,
      worker,
      tool,
      listed: { annotations: handler.annotations },
      binding: provider?.binding,
      model: provider?.model,
    }
  }).pipe(
    Effect.mapError((error) =>
      Schema.is(SpaceResourceFailureSchema)(error) ? error : denied(),
    ),
  )
}

type Resolved = Effect.Success<ReturnType<typeof resolveJobTool>>
export type ToolPlan = Omit<ProgramJobCommand, "command"> & {
  readonly workload: JobToolWorkload
  readonly require: NonNullable<ProgramJobCommand["require"]>
  readonly serverId: string
  readonly toolName: string
  readonly listed: Resolved["listed"]
  readonly model?: string
  readonly localOnly: boolean
  readonly binding?: NonNullable<Resolved["binding"]>
}

function checkInput(resolved: Resolved, input: Schema.JsonObject) {
  const properties = resolved.tool.inputSchema.properties
  if (
    Object.keys(input).some(
      (field) =>
        !properties ||
        typeof properties !== "object" ||
        !Object.hasOwn(properties, field),
    )
  )
    return Effect.fail(invalid())
  return Effect.try({
    try: () => validator.getValidator(resolved.tool.inputSchema)(input).valid,
    catch: invalid,
  }).pipe(
    Effect.flatMap((valid) => (valid ? Effect.void : Effect.fail(invalid()))),
  )
}

export function planToolInput(scope: Scope, input: ToolInput) {
  return Effect.gen(function* () {
    const resolved = yield* resolveJobTool(scope, input.callableAddress)
    const { address, catalogFingerprint, tool, server, policy, binding } =
      resolved
    if (containsJobFileMarker(input.arguments))
      return yield* Effect.fail(invalid())
    yield* checkInput(resolved, input.arguments)
    const args = { ...input.arguments }
    const inputs = new Map<string, typeof ProgramJobInputFileSchema.Type>()
    const outputs = new Map<string, typeof ProgramJobOutputFileSchema.Type>()
    for (const [field, marker] of Object.entries(policy.files ?? {})) {
      if (!Object.hasOwn(args, field)) continue
      const value = args[field]
      if (marker.direction === "input")
        inputs.set(
          marker.key,
          yield* Schema.decodeUnknownEffect(ProgramJobInputFileSchema, {
            onExcessProperty: "error",
          })(value).pipe(Effect.mapError(invalid)),
        )
      else
        outputs.set(
          marker.key,
          yield* Schema.decodeUnknownEffect(ProgramJobOutputFileSchema, {
            onExcessProperty: "error",
          })(value).pipe(Effect.mapError(invalid)),
        )
      args[field] = { $outerFile: marker }
    }
    const plan: ToolPlan = {
      workload: {
        kind: "tool",
        tool: address,
        catalogFingerprint,
        input: args,
        ...(binding && { provider: binding.resource }),
      },
      ...(binding && { binding }),
      inputs: Object.fromEntries(inputs),
      outputs: Object.fromEntries(outputs),
      localOnly: policy.residency === "local",
      serverId: server.serverId,
      toolName: tool.name,
      listed: resolved.listed,
      ...(resolved.model && { model: resolved.model }),
      require: policy.require ?? {},
      ...(policy.prefer && { prefer: policy.prefer }),
      ...(policy.resources && { resources: policy.resources }),
    }
    return plan
  })
}

export function verifyToolProbe(
  resolved: Resolved,
  probe: Pick<JobToolWorkload, "catalogFingerprint"> & {
    readonly require: DeclaredJobRequest["job"]["require"]
    readonly resources?: ProgramJobCommand["resources"]
  },
  here: string,
  holder: string,
) {
  const { policy, worker } = resolved
  return (
    resolved.catalogFingerprint === probe.catalogFingerprint &&
    canonicalJson(policy.require ?? {}) === canonicalJson(probe.require) &&
    canonicalJson(policy.resources ?? {}) ===
      canonicalJson(probe.resources ?? {}) &&
    (policy.residency !== "local" || here === holder) &&
    worker.targets.some((target) => target.target === hostPlaceTarget())
  )
}

export function workerTool(
  request: DeclaredJobRequest,
  aliases: Readonly<Record<string, string>>,
) {
  return Effect.gen(function* () {
    const { job, principal, attempt, spaceId, executor } = request
    const { workload } = job
    if (workload.kind !== "tool" || principal.kind !== "context_identity")
      return yield* Effect.fail(denied())
    const resolved = yield* resolveJobTool(
      {
        taskId: attempt.operationRef.taskId,
        personId: principal.contextIdentityId,
        spaceId,
      },
      workload.tool,
    )
    const { policy, server, source, worker, binding } = resolved
    const { checked } = yield* checkedWorker(
      personRef(principal.contextIdentityId),
      spaceId,
      executor,
    )
    if (
      checked.attachment?.toolServersOff?.some(
        (id) => id === server.serverId || id === worker.serverId,
      )
    )
      return yield* Effect.fail(denied())
    const grants = job.bindings.filter(
      (stamp) => stamp.resource.kind !== "folder",
    )
    if (
      !verifyToolProbe(
        resolved,
        {
          catalogFingerprint: workload.catalogFingerprint,
          require: job.require,
          resources: policy.resources,
        },
        executor.computerId,
        attempt.taskSeat.holderComputer.computerId,
      ) ||
      canonicalJson(workload.provider ?? null) !==
        canonicalJson(binding?.resource ?? null) ||
      canonicalJson(grants) !== canonicalJson(binding ? [binding] : []) ||
      canonicalJson(policy.prefer ?? {}) !== canonicalJson(job.prefer) ||
      job.policy.network !== "locked" ||
      job.policy.resources.cpuMillis < (policy.resources?.cpuMillis ?? 0) ||
      job.policy.resources.memoryBytes < (policy.resources?.memoryBytes ?? 0) ||
      checkToolFiles(
        workload.input,
        new Set(Object.keys(job.inputs)),
        new Set(Object.keys(job.outputs)),
        policy.files ?? {},
      )
    )
      return yield* Effect.fail(denied())
    const original = { ...workload.input }
    const confined = { ...workload.input }
    for (const [field, marker] of Object.entries(policy.files ?? {})) {
      if (!Object.hasOwn(original, field)) continue
      const file =
        marker.direction === "input"
          ? job.inputs[marker.key]?.file
          : job.outputs[marker.key]
      const alias = file && aliases[file.folder.id]
      if (!file || !alias) return yield* Effect.fail(invalid())
      original[field] = { alias, path: file.path }
      confined[field] = marker.key
    }
    yield* checkInput(resolved, original)
    const target = worker.targets.find(
      (entry) => entry.target === hostPlaceTarget(),
    )
    if (!target) return yield* Effect.fail(unsupported())
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs
      .realPath(source.artifactRoot)
      .pipe(Effect.mapError(unsupported))
    const entry = yield* fs
      .realPath(path.resolve(root, target.compiledEntry))
      .pipe(Effect.mapError(unsupported))
    if (!entry.startsWith(root + path.sep))
      return yield* Effect.fail(unsupported())
    return {
      entry,
      args: confined,
      descriptor: resolved.tool,
      provider: binding?.resource,
      model: resolved.model,
    }
  })
}
