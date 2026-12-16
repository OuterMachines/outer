import { permitsProgramFolder } from "#outer/execution-host/program-folders"
import { allowedJobGpu, jobPlaceTarget } from "#outer/execution-host/job-gpu"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import { TOOL_JOB_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import {
  DeclaredJobRequestSchema,
  FolderByteRangeSchema,
  type DeclaredJobRequest,
  type DeclaredJobPolicy,
  type FolderPublishFile,
  type ResourceBindingStamp,
  type ResolvedFolderFile,
  jobPolicyDigestV1,
} from "@outer/gate/contracts/space-resources"
import type { DeclaredJobPeerReply } from "@outer/gate/contracts/space-resources/job-peer"
import type {
  ProgramJobCommand,
  ProgramJobInput,
} from "@outer/services/sandbox/runner"
import type {
  ResourceFolderAction,
  TaskResourceAdmission,
} from "@outer/services/space-resources"
import { byteCount, wireByteCount } from "@outermachines/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Duration, Effect, Schema } from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  attemptRequirement,
  joinCapabilityPlacementBinding,
  planCapabilityPlacement,
} from "#outer/execution-host/capability-placement"
import type {
  ProgramJobCall,
  ProgramResourceCall,
} from "#outer/execution-host/declared-job-peer"
import { jobBindingId } from "#outer/execution-host/declared-job-binding"
import {
  resolveJobTool,
  type ToolPlan,
} from "#outer/execution-host/declared-tool-catalog"
import { mcpCallPattern } from "#outer/apps/mcp-call-pattern"
import {
  jobFailure,
  uncertainCommand,
  uncertainTool,
} from "#outer/execution-host/declared-job-store"
import { ExecutionSurfaceSelectionService } from "#outer/execution-host/surface-selection-service"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import {
  authorizedFolderReader,
  type BoundRead,
} from "#outer/folders/committed-files"
import { jobFolderCustodian } from "#outer/folders/job-folder-custody"
import { checkJobInputBases } from "#outer/folders/job-paths"
import { jobEgressPolicy } from "#outer/place/declared-job-session"
import { resourceAccess } from "#outer/spaces/resource-access"
import { taskResourceGuide } from "#outer/spaces/resource-authority"
import { programCommandPlan } from "#outer/task/invocation/runtime/program-command"

type FolderOperation = Extract<ProgramJobInput, { alias: string }>
type FolderRead = Extract<ProgramJobInput, { kind: "folder_read" }>
type Attempt = DeclaredJobRequest["attempt"]
type Target = DeclaredJobRequest["executor"]
type Offer = Extract<DeclaredJobPeerReply, { kind: "offer" }>
type Work = ProgramJobCommand | ToolPlan

export const noJobPlace = () =>
  jobFailure(
    "unavailable",
    "No authorized running Place confirms this executable, its requirements and free capacity.",
  )
const denied = () =>
  jobFailure(
    "denied",
    "This Task cannot use the requested Folder, Place or job operation.",
  )
const invalid = () =>
  jobFailure(
    "invalid_request",
    "Expected distinct relative files, current Folder aliases and one supported job command.",
  )

export function declaredOperation(
  call: ProgramJobCall,
  command:
    | Work
    | FolderOperation
    | Extract<ProgramJobInput, { kind: "run" | "tool" }>,
) {
  if ("kind" in command && command.kind === "folder_list") {
    const operationId = leadDigest(
      canonicalJson([
        "outer.folder-list.v1",
        call.personId,
        call.spaceId,
        call.taskId,
        call.attemptId,
        command.alias,
        command.path ?? "",
      ]),
    )
    return {
      operationId,
      operationHash: leadDigest(canonicalJson([operationId, command.alias])),
    }
  }
  const operationId = leadDigest(
    canonicalJson([
      "outer.program-job.v1",
      call.personId,
      call.spaceId,
      call.taskId,
      call.payload.executionId,
      call.payload.callId,
    ]),
  )
  return {
    operationId,
    operationHash: leadDigest(
      canonicalJson([
        operationId,
        call.payload.input.kind === "run" || call.payload.input.kind === "tool"
          ? call.payload.input
          : command,
      ]),
    ),
  }
}

export function taskJobSeat(
  call: Pick<ProgramResourceCall, "taskId" | "spaceId">,
) {
  return Effect.gen(function* () {
    const host = yield* ExecutionSurfaceSelectionService
    if (!host.currentSeat) return yield* Effect.fail(noJobPlace())
    return yield* host
      .currentSeat({ spaceId: call.spaceId, taskId: call.taskId })
      .pipe(Effect.mapError(noJobPlace))
  })
}

export function currentJobSeat(call: ProgramResourceCall) {
  return Effect.gen(function* () {
    const seat = yield* taskJobSeat(call)
    const { physical } = call
    if (
      seat.epoch <= 1 ||
      physical.executionIdentity.identityClass !== "task" ||
      physical.executionIdentity.taskId !== call.taskId ||
      physical.executionIdentity.attemptId !== call.sessionKey ||
      physical.confinementClass === "unconfined" ||
      physical.custody !== "validator_constructed"
    )
      return yield* Effect.fail(
        jobFailure(
          "denied",
          "A job needs a current Task seat and a verified, isolated Task runner.",
        ),
      )
    return seat
  })
}

function bindingOf(call: ProgramJobCall, command: Work | FolderOperation) {
  return Effect.gen(function* () {
    const seat = yield* currentJobSeat(call)
    const operation = declaredOperation(call, command)
    let plan
    if (!("kind" in command)) {
      plan = yield* programCommandPlan(
        "workload" in command
          ? {
              tool: command.workload.tool,
              catalogFingerprint: command.workload.catalogFingerprint,
              require: command.require,
            }
          : {
              command: command.command,
              require: command.require,
            },
      ).pipe(Effect.mapError(invalid))
      if (!plan) return yield* Effect.fail(noJobPlace())
    }
    return yield* joinCapabilityPlacementBinding({
      bindingId: jobBindingId(
        operation.operationId,
        call.payload.input.kind === "run" || call.payload.input.kind === "tool"
          ? call.payload.executionId
          : undefined,
      ),
      operation: {
        ...operation,
        address: {
          taskId: call.taskId,
          rootId: call.rootId,
          attemptId: call.attemptId,
        },
      },
      runtimePackRequirementPlan: plan,
      taskSeat: seat,
    }).pipe(Effect.mapError(invalid))
  })
}

function folderAccess(
  call: ProgramJobCall,
  attempt: Attempt,
  binding: ResourceBindingStamp,
  alias: string,
  action: ResourceFolderAction,
) {
  const actor = personRef(call.personId)
  const admission: TaskResourceAdmission = {
    sessionKey: call.sessionKey,
    scope: {
      kind: "task",
      attempt,
      operationId: attempt.operationRef.operationId,
      principal: actor,
      binding,
    },
    taskActions: [action],
    placeActions: [action],
    receipt: call.physical,
    workspace: "private_staging",
  }
  const authorize = () =>
    resourceAccess.authorize({ actor, binding, alias, action, admission })
  return { binding, authorize, scope: admission.scope }
}

export function programFolderAccess(
  call: ProgramJobCall,
  input: FolderOperation,
) {
  return Effect.gen(function* () {
    const actor = personRef(call.personId)
    const attempt = yield* bindingOf(call, input)
    const { alias } = input
    const guide = yield* taskResourceGuide(actor, call.spaceId)
    const binding = guide.bindings.find((item) => item.alias === alias)
    if (!binding || binding.stamp.resource.kind !== "folder")
      return yield* Effect.fail(denied())
    const authorize = (action: ResourceFolderAction) =>
      binding.actions.includes(action) &&
      permitsProgramFolder(
        call.dispatch.bindings,
        input,
        binding.stamp.resource,
        binding.mode,
        action,
      )
        ? folderAccess(call, attempt, binding.stamp, alias, action).authorize()
        : Effect.fail(denied())
    return {
      actor,
      alias,
      binding: binding.stamp,
      folder: binding.stamp.resource,
      mode: binding.mode,
      scope: folderAccess(call, attempt, binding.stamp, alias, "list").scope,
      rulesRevision: guide.revision,
      authorize,
    }
  })
}

export function listProgramFolder(
  call: ProgramJobCall,
  input: Extract<FolderOperation, { kind: "folder_list" }>,
) {
  return Effect.gen(function* () {
    const { actor, binding, alias, scope, authorize } =
      yield* programFolderAccess(call, input)
    const { provider, resource } = yield* authorizedFolderReader({
      actor,
      binding,
      scope,
      alias,
      action: "list",
      authorize: () => authorize("list"),
    })
    type RequestPage = { prefix?: string; cursor?: string }
    const page: RequestPage = {}
    if (input.path !== undefined) page.prefix = input.path
    if (input.cursor !== undefined) page.cursor = input.cursor
    let limit = input.limit ?? 32
    for (;;) {
      const listing = yield* provider.list(scope, {
        folder: resource,
        limit,
        ...page,
      })
      if (
        new TextEncoder().encode(JSON.stringify(listing)).byteLength <=
        24 * 1024
      ) {
        yield* authorize("list")
        return { ok: true as const, listing }
      }
      if (limit === 1)
        return yield* Effect.fail(
          jobFailure(
            "unsupported",
            "This Folder entry exceeds the response limit.",
          ),
        )
      limit = Math.max(1, Math.floor(limit / 2))
    }
  })
}

export function readProgramFolder(
  call: ProgramJobCall,
  input: FolderRead,
  taskPiece: NonNullable<BoundRead<never>["taskPiece"]>,
) {
  return Effect.gen(function* () {
    const { path, offset = 0, length = 12 * 1024 } = input
    const { actor, alias, authorize, binding, scope } =
      yield* programFolderAccess(call, input)
    const { provider, resource } = yield* authorizedFolderReader({
      actor,
      alias,
      taskPiece,
      binding,
      scope,
      authorize: () => authorize("read"),
    })
    const pin = yield* provider.resolve(scope, { folder: resource, path })
    const { revision } = pin.file
    if (
      input.revision !== undefined &&
      canonicalJson(input.revision) !== canonicalJson(revision)
    )
      return yield* Effect.fail(
        jobFailure(
          "stale_revision",
          "This Folder file changed. Start again at the first page.",
        ),
      )
    const start = byteCount(offset),
      total = byteCount(pin.bytes)
    if (start > total)
      return yield* Effect.fail(
        jobFailure(
          "invalid_request",
          "The requested page starts after the end of the file.",
        ),
      )
    const amount =
      total - start < BigInt(length) ? Number(total - start) : length
    const data =
      amount === 0
        ? new Uint8Array()
        : yield* provider.read(scope, pin, { offset, length: amount })
    if (data.byteLength !== amount)
      return yield* Effect.fail(
        jobFailure(
          "identity_mismatch",
          "The Folder did not confirm the complete page.",
        ),
      )
    yield* authorize("read")
    const page = {
      revision,
      bytes: pin.bytes,
      offset,
      contentBase64: Base64.encode(data),
    }
    const end = start + BigInt(amount)
    if (end === total) return { ok: true as const, page }
    const nextOffset = yield* Schema.decodeUnknownEffect(
      FolderByteRangeSchema.fields.offset,
    )(wireByteCount(end)).pipe(Effect.mapError(invalid))
    return { ok: true as const, page: { ...page, nextOffset } }
  })
}

function scopedFiles(call: ProgramJobCall, attempt: Attempt, command: Work) {
  return Effect.gen(function* () {
    const actor = personRef(call.personId)
    const guide = yield* taskResourceGuide(actor, call.spaceId)
    const aliases = new Map<string, string>()
    const stamps = new Map<
      string,
      DeclaredJobRequest["job"]["bindings"][number]
    >()
    if ("workload" in command && command.binding)
      stamps.set(canonicalJson(command.binding.resource), command.binding)
    const tasks = new Set<ResourceFolderAction>()
    const actions = (
      file: { readonly alias: string; readonly mode?: "versioned" | "volume" },
      action: "read" | "stage",
    ) =>
      Effect.gen(function* () {
        const { alias } = file
        const match = guide.bindings.find((item) => item.alias === alias)
        if (
          !match ||
          match.stamp.resource.kind !== "folder" ||
          !match.actions.includes(action) ||
          !permitsProgramFolder(
            call.dispatch.bindings,
            file,
            match.stamp.resource,
            match.mode,
            action,
          )
        )
          return yield* Effect.fail(denied())
        const binding = match.stamp
        const id = binding.resource.id
        if (aliases.has(id) && aliases.get(id) !== alias)
          return yield* Effect.fail(invalid())
        aliases.set(id, alias)
        stamps.set(canonicalJson(binding.resource), binding)
        tasks.add(action)
        if (action === "stage") {
          if (match.ceiling !== "read_write")
            return yield* Effect.fail(denied())
          const publish = match.mode === "volume" ? "publish" : "merge"
          if (
            match.actions.includes(publish) &&
            permitsProgramFolder(
              call.dispatch.bindings,
              file,
              match.stamp.resource,
              match.mode,
              publish,
            )
          )
            tasks.add(publish)
        }
        return folderAccess(call, attempt, binding, alias, action)
      })
    const inputs = new Map<string, ResolvedFolderFile>()
    for (const [key, input] of Object.entries(command.inputs ?? {})) {
      const access = yield* actions(input, "read")
      const reader = yield* authorizedFolderReader({ actor, ...access })
      const file = yield* reader.provider.resolve(reader.scope, {
        folder: reader.resource,
        path: input.path,
      })
      if (
        input.revision &&
        canonicalJson(input.revision) !== canonicalJson(file.file.revision)
      )
        return yield* Effect.fail(
          jobFailure(
            "stale_revision",
            "The input file no longer matches the requested revision.",
          ),
        )
      inputs.set(key, file)
    }
    const outputs = new Map<string, FolderPublishFile>()
    const targets = new Set<string>()
    for (const [key, output] of Object.entries(command.outputs ?? {})) {
      const access = yield* actions(output, "stage")
      const folder = yield* access.authorize()
      const target = canonicalJson([folder, output.path])
      if (targets.has(target)) return yield* Effect.fail(invalid())
      targets.add(target)
      outputs.set(key, {
        schemaVersion: "outer.folder-file-ref.v1",
        intent: "publish",
        folder,
        path: output.path,
        expected: output.expected ?? { kind: "absent" },
      })
    }
    const allowed = [...tasks].sort()
    return {
      files: {
        inputs: Object.fromEntries(inputs),
        outputs: Object.fromEntries(outputs),
        bindings: [...stamps.keys()].sort().map((key) => stamps.get(key)!),
      },
      access: {
        aliases: Object.fromEntries(aliases),
        taskActions: allowed,
        placeActions: allowed,
      },
      rulesRevision: guide.revision,
    }
  })
}

export function checkedJobTarget(input: {
  call: ProgramJobCall
  target: Target
}) {
  return Effect.gen(function* () {
    const { call, target } = input
    const places = yield* TaskPlaceAuthority
    const choice = {
      placeId: target.placeId,
      host: { computerId: target.computerId },
      source: "chosen",
    } as const
    const check = yield* places
      .checkTask(call.taskId, choice, "current-rules")
      .pipe(Effect.mapError(denied))
    if (
      !check ||
      check.refusal ||
      !check.declaration ||
      check.declaration.confinement === "unconfined" ||
      check.declaration.host.computerId !== target.computerId ||
      check.declaration.placeId !== target.placeId ||
      check.waitsForSetup ||
      check.attachment?.computer.computerId !== target.computerId
    )
      return yield* Effect.fail(denied())
    return {
      name: check.declaration.displayName + " on " + check.declaration.hostName,
      gpu: allowedJobGpu(check),
      ...target,
    }
  })
}

export function jobCandidates(
  call: ProgramJobCall,
  placement: NonNullable<ProgramJobCommand["placement"]> = {
    kind: "automatic",
  },
) {
  return Effect.gen(function* () {
    const places = yield* TaskPlaceAuthority
    const order = yield* places
      .launchOrder(call.taskId, { spaceList: true })
      .pipe(Effect.mapError(noJobPlace))
    if (!order || order.refusal) return yield* Effect.fail(noJobPlace())

    const candidates = new Map<string, Target>()
    for (const entry of order.entries) {
      const target = jobPlaceTarget(entry)
      if (!target) continue
      if (
        placement.kind === "pinned" &&
        canonicalJson(placement.place) !== canonicalJson(target)
      )
        continue
      candidates.set(canonicalJson(target), target)
    }
    return { order, candidates }
  })
}

type JobProbe<R> = (
  target: Target,
  attempt: Attempt,
) => Effect.Effect<Offer | null, never, R>

const probeDeadline = Effect.map(
  Clock.currentTimeNanos,
  (now) => now + 8_000_000_000n,
)

function probeCandidates<R>(
  call: ProgramJobCall,
  attempt: Attempt,
  targets: Iterable<Target>,
  probe: JobProbe<R>,
  deadline: bigint,
) {
  return Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        const remaining = deadline - (yield* Clock.currentTimeNanos)
        if (remaining <= 0n) return null
        return yield* Effect.gen(function* () {
          yield* checkedJobTarget({ call, target })
          const offered = yield* probe(target, attempt)
          if (!offered) return null
          const place = yield* checkedJobTarget({ call, target })
          if ((yield* Clock.currentTimeNanos) >= deadline) return null
          return { target, place, offered }
        }).pipe(
          Effect.timeout(Duration.nanos(remaining)),
          Effect.orElseSucceed(() => null),
        )
      }),
    { concurrency: 4 },
  )
}

export function discoverJobCommand<R>(
  call: ProgramJobCall,
  name: string,
  probe: JobProbe<R>,
) {
  return Effect.gen(function* () {
    const deadline = yield* probeDeadline
    const { attempt, candidates } = yield* Effect.gen(function* () {
      const attempt = yield* bindingOf(call, { command: [name] })
      const { candidates } = yield* jobCandidates(call)
      return { attempt, candidates }
    }).pipe(Effect.timeout("8 seconds"))
    const results = yield* probeCandidates(
      call,
      attempt,
      candidates.values(),
      probe,
      deadline,
    )
    if (results.some((result) => result?.offered.executable === "present"))
      return "present" as const
    if (
      results.length > 0 &&
      results.every((result) => result?.offered.executable === "absent")
    )
      return "absent" as const
    return "unknown" as const
  }).pipe(Effect.orElseSucceed(() => "unknown" as const))
}

function toolCustodians(
  personId: string,
  holder: string,
  bindings: DeclaredJobRequest["job"]["bindings"],
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const services = yield* ComputerServiceCalls
    const checked = new Set([holder])
    const custodians = new Map<string, string>()
    for (const { resource } of bindings) {
      if (resource.kind !== "folder") continue
      const computerId = yield* jobFolderCustodian(actor, resource)
      if (!checked.has(computerId)) {
        const offered = yield* services.offers({
          personId,
          computerId,
          service: TOOL_JOB_SERVICE,
        })
        if (!offered)
          return yield* Effect.fail(
            jobFailure(
              "unsupported",
              "A Folder host has not confirmed support for tool jobs. Reconnect or update it before starting the tool.",
            ),
          )
        checked.add(computerId)
      }
      custodians.set(resource.id, computerId)
    }
    return custodians
  })
}

export function planDeclaredJob<R>(
  call: ProgramJobCall,
  command: Work,
  probe: JobProbe<R>,
  gpu = false,
) {
  return Effect.gen(function* () {
    const { spaceId } = call
    const attempt = yield* bindingOf(call, command)
    const { files, access, rulesRevision } = yield* scopedFiles(
      call,
      attempt,
      command,
    )
    const actor = personRef(call.personId)
    const placement = command.placement ?? { kind: "automatic" }
    const custodians = yield* "workload" in command
      ? toolCustodians(
          call.personId,
          attempt.taskSeat.holderComputer.computerId,
          files.bindings,
        )
      : Effect.succeed(undefined)
    const { order, candidates } = yield* jobCandidates(call, placement)
    if ("workload" in command && command.localOnly)
      for (const [key, target] of candidates)
        if (target.computerId !== attempt.taskSeat.holderComputer.computerId)
          candidates.delete(key)
    const ordered = order.automatic === "ordered"
    const localBytes = new Map<string, bigint>()
    let pinnedBytes = 0n
    for (const input of Object.values(files.inputs)) {
      const bytes = byteCount(input.bytes)
      pinnedBytes += bytes
      if (ordered || candidates.size < 2) continue
      const custodian = custodians
        ? custodians.get(input.file.folder.id)
        : yield* jobFolderCustodian(actor, input.file.folder).pipe(
            Effect.orElseSucceed(() => null),
          )
      if (custodian)
        localBytes.set(custodian, (localBytes.get(custodian) ?? 0n) + bytes)
    }
    const offers = yield* probeCandidates(
      call,
      attempt,
      candidates.values(),
      probe,
      yield* probeDeadline,
    )
    const { selected, missing } = planCapabilityPlacement({
      stage: "declared_job",
      binding: attempt,
      command,
      offers: gpu
        ? offers.filter(
            (offer) => offer?.offered.accelerator && offer.place.gpu,
          )
        : offers,
      ordered,
      pinnedBytes,
      localBytes,
    })
    if (!selected && "workload" in command)
      return yield* Effect.fail(
        jobFailure(
          "unavailable",
          "No authorized worker confirmed this tool, catalog and capacity. Update incompatible computers or wait for an eligible Place.",
        ),
      )
    if (!selected && missing.has("unknown"))
      return yield* Effect.fail(
        jobFailure(
          "unavailable",
          `An eligible ${gpu || command.require?.accelerator ? "GPU Place" : "Place"} could not confirm the command. Start its environment or select that Place explicitly to verify the command before execution.`,
        ),
      )
    if (!selected && missing.has("absent"))
      return yield* Effect.fail(
        jobFailure(
          "unavailable",
          "The eligible Places that checked their PATH could not find the command. Check the command name or provide a compatible Runtime Pack.",
        ),
      )
    if (!selected)
      return yield* Effect.fail(
        gpu || command.require?.accelerator
          ? jobFailure(
              "unavailable",
              "No available Place met the GPU requirements. Check the device allowed for this Space and Place, free GPU memory and worker capacity.",
            )
          : command.resources
            ? jobFailure(
                "unavailable",
                "No eligible Place confirmed this command and its CPU and memory reservation. Check capacity and worker support.",
              )
            : noJobPlace(),
      )
    let require = command.require ?? {}
    if (gpu && !require.accelerator) {
      const device = selected.place.gpu?.device
      if (!device) return yield* Effect.fail(noJobPlace())
      require = {
        ...require,
        accelerator: { kind: "gpu", device },
        devices: [...new Set([...(require.devices ?? []), device])].sort(),
      }
    }
    const confinement = yield* attemptRequirement({
      asOwner: false,
      directNetwork: false,
    }).pipe(Effect.mapError(invalid))
    const policy: DeclaredJobPolicy = {
      schemaVersion: "outer.job-policy.v1",
      rulesRevision,
      confinement,
      network: "locked",
      egressPolicy: jobEgressPolicy,
      residency: { kind: "allow", computers: [selected.target.computerId] },
      resources: selected.offered.resources,
    }
    const request = yield* Schema.decodeUnknownEffect(
      DeclaredJobRequestSchema,
      { onExcessProperty: "error" },
    )({
      principal: actor,
      spaceId,
      attempt,
      executor: selected.target,
      job: {
        schemaVersion: "outer.job-requirements.v2",
        operationId: attempt.operationRef.operationId,
        spaceId,
        ...files,
        workload:
          "workload" in command
            ? command.workload
            : { kind: "command", argv: command.command },
        require,
        prefer: command.prefer ?? {},
        placement,
        policy,
        policyDigest: jobPolicyDigestV1(policy),
      },
    }).pipe(Effect.mapError(invalid))
    yield* checkJobInputBases(actor, request)
    const description = Object.entries({
      ...command.inputs,
      ...command.outputs,
    })
      .map(([key, target]) => key + " = " + target.alias + "/" + target.path)
      .join("\n")
    if ("workload" in command) {
      const { workload, serverId, toolName } = command
      if (call.payload.input.kind !== "tool")
        return yield* Effect.fail(denied())
      const inputDigest = leadDigest(
        canonicalJson([workload, files, policy, access]),
      )
      const reviewReceipt = yield* uncertainTool(call, workload.tool)
      const approved = yield* call.authorize({
        permission: "mcp",
        reviewReceipt,
        tool: { serverId, toolName, listed: command.listed },
        inputDigest,
        pattern: mcpCallPattern({
          serverId,
          toolName,
          arguments: call.payload.input.arguments,
          scope: inputDigest,
        }),
        place: { name: selected.place.name, ...selected.target },
        message:
          (reviewReceipt
            ? "Check unconfirmed receipt " +
              reviewReceipt +
              " and its effects before approving another call.\n\n"
            : "") +
          "Run " +
          serverId +
          "." +
          toolName +
          (workload.provider ? " with " + workload.provider.id : "") +
          (command.model ? " (" + command.model + ")" : "") +
          " in a private offline workspace on " +
          selected.place.name +
          "?\n" +
          description,
      })
      if (!approved) return yield* Effect.fail(denied())
      yield* checkedJobTarget({ call, target: selected.target })
      yield* checkJobInputBases(actor, request)
      const current = yield* resolveJobTool(call, workload.tool)
      if (current.catalogFingerprint !== workload.catalogFingerprint)
        return yield* Effect.fail(denied())
      return { request, access }
    }
    const pattern = command.command
      .map((word) => "'" + word.replaceAll("'", "'\"'\"'") + "'")
      .join(" ")
    const packs = command.require?.runtimePacks
      ?.map(
        (pack) =>
          pack.packId + "@" + pack.versionRange + " (" + pack.entrypoint + ")",
      )
      .join(", ")
    const reviewReceipt = yield* uncertainCommand(call, command.command)
    const approved = yield* call.authorize({
      reviewReceipt,
      permission: "bash",
      inputDigest: leadDigest(
        canonicalJson([{ ...command, require }, files, policy, access]),
      ),
      pattern,
      place: { name: selected.place.name, ...selected.target },
      message:
        (reviewReceipt
          ? "A worker stopped before confirming the outcome of this command. Check receipt " +
            reviewReceipt +
            " and any effects before approving another run.\n\n"
          : "") +
        "Run this command in a private workspace on " +
        selected.place.name +
        "?\n" +
        pattern +
        "\n" +
        description +
        (packs ? "\nRuntime Packs: " + packs : "") +
        ((require.accelerator || command.prefer?.accelerator) &&
        selected.place.gpu
          ? "\nAllow this command to use " +
            selected.place.gpu.name +
            " in this Space."
          : ""),
    })
    if (!approved)
      return yield* Effect.fail(
        jobFailure("denied", "Command permission was declined."),
      )
    yield* checkedJobTarget({ call, target: selected.target })
    yield* checkJobInputBases(actor, request)
    return { request, access }
  })
}
