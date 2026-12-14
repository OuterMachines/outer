import { permittedProgramFolders } from "#outer/execution-host/program-folders"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import type {
  TaskVolumePieceRequest,
  TaskVolumePieceReply,
  VolumeBoundRequest,
} from "@outer/gate/contracts/volume"
import {
  programResourceOptions,
  type ProgramJobInput,
} from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Duration, Effect, Equal, Option } from "effect"
import type {
  PieceCall,
  ProgramJobCall,
} from "#outer/execution-host/declared-job-peer"
import {
  currentJobSeat,
  programFolderAccess,
  readProgramFolder,
} from "#outer/execution-host/declared-job-plan"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import {
  confirmTaskFile,
  withFileApproval,
  type FileApprovals,
} from "#outer/execution-host/program-file-host"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  fileComputer,
  fileFailure,
  fileWait,
} from "#outer/folders/job-file-identity"
import { boundVolumePiece } from "#outer/folders/volume-provider"
import { volumeSnapshot, volumeSources } from "#outer/folders/volume-storage"
import { LeadMembers } from "#outer/lead/lead-members"
import {
  authorizeTaskFileAtCustodian,
  programFolderDescriptors,
} from "#outer/spaces/resource-access"
import { checkTaskSeat } from "#outer/spaces/resource-seat"

type FolderRead = Extract<ProgramJobInput, { kind: "folder_read" }>
type Approval = Omit<
  Extract<TaskVolumePieceRequest, { kind: "read" }>,
  "protocol" | "kind" | "approvalId"
>
const approvalFor = ({ request, receipt, rulesRevision }: Approval) =>
  leadDigest(
    canonicalJson([
      "outer.task-volume-read.v1",
      request,
      receipt,
      rulesRevision,
    ]),
  )
const denied = () => jobFailure("denied", "This Task cannot read that Volume.")
const unsupported = () =>
  jobFailure(
    "unsupported",
    "Update the Volume host before reading its files from this Task.",
  )

export function listProgramVolumes(
  call: ProgramJobCall,
  input: Extract<ProgramJobInput, { kind: "volume_list" }>,
) {
  return Effect.gen(function* () {
    const { rows, folders, revision } = yield* programFolderDescriptors({
      ...call,
      actor: personRef(call.personId),
      seat: yield* currentJobSeat(call),
      commandPlanning: false,
    })
    const { volumes } = programResourceOptions(
      call.dispatch.bindings
        ? permittedProgramFolders(call.dispatch.bindings, folders)
        : rows,
    )
    const cursor = (offset: number) =>
      offset +
      "-" +
      leadDigest(
        canonicalJson([
          "outer.task-volume-list.v1",
          call.personId,
          call.spaceId,
          call.taskId,
          call.attemptId,
          revision,
          volumes,
          offset,
        ]),
      )
    const start =
      input.cursor === undefined ? 0 : Number(input.cursor.split("-")[0])
    if (
      input.cursor !== undefined &&
      (!Number.isSafeInteger(start) ||
        start <= 0 ||
        start >= volumes.length ||
        input.cursor !== cursor(start))
    )
      return yield* Effect.fail(
        jobFailure(
          "stale_revision",
          "The Volume list changed. Start again at the first page.",
        ),
      )
    const aliases = volumes.slice(start, start + (input.limit ?? 32))
    const end = start + aliases.length
    return {
      ok: true as const,
      volumes:
        end < volumes.length
          ? { aliases, nextCursor: cursor(end) }
          : { aliases },
    }
  })
}

export function describeProgramVolume(
  call: ProgramJobCall,
  input: Extract<ProgramJobInput, { kind: "volume_describe" }>,
) {
  return Effect.gen(function* () {
    const { actor, alias, folder, mode, authorize } =
      yield* programFolderAccess(call, input)
    if (mode !== "volume") return yield* Effect.fail(denied())
    yield* authorize("list")
    const { catalog } = yield* volumeSnapshot(actor, folder.id)
    if (!catalog || !Equal.equals(catalog.resource, folder))
      return yield* Effect.fail(denied())
    const members = yield* LeadMembers
    const { writer, generation } = catalog
    const replicas: string[] = []
    for (const computer of volumeSources(catalog)) {
      const key = yield* members.keyOf({ owner: actor, computer })
      if (computer === writer) {
        if (Option.isNone(key)) return yield* Effect.fail(fileWait())
      } else if (Option.isSome(key)) replicas.push(computer)
    }
    yield* authorize("read")
    return {
      ok: true as const,
      volume: { alias, writer, generation, replicas },
    }
  })
}

export function serveTaskVolumePiece({
  personId,
  fromComputer,
  message,
}: PieceCall) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const members = yield* LeadMembers
    const key = members.keyOf({ owner: actor, computer: fromComputer })
    const before = yield* key
    if (Option.isNone(before)) return yield* Effect.fail(denied())
    if (message.kind === "support")
      return { protocol: 1, kind: "supported" } satisfies TaskVolumePieceReply
    const { approvalId, request, receipt, rulesRevision } = message
    const { transfer, alias, binding } = request
    const { scope, source, destination, object: pin } = transfer
    if (
      approvalId !== approvalFor(message) ||
      scope.kind !== "task" ||
      scope.attempt.taskSeat.holderComputer.computerId !== fromComputer ||
      destination !== fromComputer ||
      source !== (yield* fileComputer) ||
      canonicalJson(scope.binding) !== canonicalJson(binding) ||
      !("file" in pin) ||
      pin.file.revision.mode !== "volume"
    )
      return yield* Effect.fail(denied())
    const verify = confirmTaskFile(personId, fromComputer, approvalId)
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const authorize = authorizeTaskFileAtCustodian(
      actor,
      {
        holder: fromComputer,
        mutation: {
          scope,
          custodian: source,
          receipt,
          rulesRevision,
          operation: { kind: "folder_read", alias, path: pin.file.path },
        },
        confirm: verify.pipe(Effect.provide(context)),
      },
      "read",
    )
    const services = yield* Effect.context<Effect.Services<typeof authorize>>()
    const part = yield* boundVolumePiece(actor, fromComputer, request, {
      scope,
      authorize: authorize.pipe(Effect.provide(services)),
    })
    if (!Equal.equals(before, yield* key)) return yield* Effect.fail(denied())
    return {
      protocol: 1,
      kind: "read",
      approvalId,
      part,
    } satisfies TaskVolumePieceReply
  }).pipe(Effect.mapError(fileFailure))
}

function requestTaskVolumePiece(
  approvals: FileApprovals,
  call: ProgramJobCall,
  input: FolderRead,
  request: VolumeBoundRequest,
) {
  return Effect.gen(function* () {
    const { personId, taskId } = call
    const { actor, binding, scope, rulesRevision, authorize } =
      yield* programFolderAccess(call, input)
    const { transfer, alias, index } = request
    const { source, destination, object: pin } = transfer
    if (
      alias !== input.alias ||
      !("file" in pin) ||
      pin.file.path !== input.path ||
      pin.file.revision.mode !== "volume" ||
      (input.revision !== undefined &&
        canonicalJson(input.revision) !== canonicalJson(pin.file.revision)) ||
      canonicalJson(request.binding) !== canonicalJson(binding) ||
      canonicalJson(scope) !== canonicalJson(transfer.scope) ||
      destination !== (yield* fileComputer) ||
      destination === source
    )
      return yield* Effect.fail(denied())
    const ask = (value: TaskVolumePieceRequest) =>
      Effect.gen(function* () {
        const reply = yield* askComputerService({
          personId,
          computerId: source,
          computerName: source,
          service: "resource-file-pieces-v1",
          name: "resource-file-piece.request",
          value,
          within: Duration.seconds(30),
          changes: false,
          lane: value.kind === "read" ? "bulk" : "calls",
          what: "Reading a committed Volume file for a Task",
          cannot: "reach the Volume host",
        }).pipe(
          Effect.mapError((cause) =>
            cause.older ? unsupported() : fileWait(),
          ),
        )
        if ("_tag" in reply) return yield* Effect.fail(reply)
        return reply
      })
    const verify = Effect.gen(function* () {
      const seat = yield* currentJobSeat(call)
      if (
        seat.holderComputer.computerId !== destination ||
        canonicalJson(seat) !== canonicalJson(scope.attempt.taskSeat)
      )
        return yield* Effect.fail(denied())
      yield* checkTaskSeat(actor, {
        protocol: 1,
        kind: "task",
        taskId,
        spaceId: binding.spaceId,
        seat,
        executor: source,
        rulesRevision,
      })
      yield* authorize("read")
      return yield* Effect.void
    })
    yield* verify
    if (index === null) {
      const support = yield* ask({ protocol: 1, kind: "support" })
      if (support.kind !== "supported") return yield* Effect.fail(unsupported())
    }
    const proposal = { request, rulesRevision, receipt: call.physical }
    const approvalId = approvalFor(proposal)
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const response = yield* withFileApproval(
      approvals,
      approvalId,
      {
        personId,
        custodian: source,
        confirm: verify.pipe(Effect.provide(context)),
      },
      ask({ protocol: 1, kind: "read", approvalId, ...proposal }),
    )
    if (response.kind !== "read" || response.approvalId !== approvalId)
      return yield* Effect.fail(denied())
    const { part } = response
    if (part.kind === "unavailable") return yield* Effect.fail(fileWait())
    if (
      index === null
        ? part.kind !== "manifest"
        : part.kind !== "piece" || part.index !== index
    )
      return yield* Effect.fail(denied())
    yield* verify
    return part
  }).pipe(Effect.mapError(fileFailure))
}
export function readScopedProgramFolder(
  approvals: FileApprovals,
  call: ProgramJobCall,
  input: FolderRead,
) {
  return Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof requestTaskVolumePiece>>
      >()
    return yield* readProgramFolder(call, input, (request) =>
      requestTaskVolumePiece(approvals, call, input, request).pipe(
        Effect.provide(context),
      ),
    )
  })
}
