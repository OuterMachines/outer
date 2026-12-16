import type {
  ProgramFolderScope,
  ProgramFolder,
} from "#outer/execution-host/program-folders"
import type {
  DeclaredJobPeerRequest,
  DeclaredJobPeerReply,
} from "@outer/gate/contracts/space-resources/job-peer"
import type {
  SpaceResourceFailure,
  TaskFilePeerRequest,
  TaskFilePeerReply,
} from "@outer/gate/contracts/space-resources"
import type {
  TaskVolumePieceRequest,
  TaskVolumePieceReply,
} from "@outer/gate/contracts/volume"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import type { ManagedMcpServerTool } from "@outer/gate/contracts/mcp"
import type {
  RunnerPlaceListResult,
  RunnerJobPayload,
  ProgramJobCommand,
  ProgramJobInput,
  ProgramWorkItem,
  RunnerJobResult,
} from "@outer/services/sandbox/runner"
import { Context, Effect, Layer, Option } from "effect"
import {
  jobFailure,
  type RecordedJob,
} from "#outer/execution-host/declared-job-store"

export type JobCall = {
  readonly toolService?: boolean
  readonly personId: string
  readonly fromComputer: string
  readonly message: DeclaredJobPeerRequest
}

export type PieceCall = Omit<JobCall, "message"> & {
  readonly message: TaskVolumePieceRequest
}
export type FileCall = Omit<JobCall, "message"> & {
  readonly message: TaskFilePeerRequest
}
type ChildOperation = Extract<
  ProgramJobInput,
  { kind: "list" | "cancel_child" }
>
type ChildWork = Extract<ProgramWorkItem, { taskId: string }>
export type ProgramDispatch = {
  readonly admitsTool: (address: string) => Effect.Effect<boolean>
  readonly bindings?: ProgramFolderScope | undefined
  readonly children: (operation: ChildOperation) => Effect.Effect<
    {
      readonly work: readonly ChildWork[]
      readonly nextCursor?: string
    },
    SpaceResourceFailure
  >
  readonly workspace: (input: {
    readonly command: ProgramJobCommand
    readonly placeId: string
    readonly computerId: string
  }) => Effect.Effect<boolean>
  readonly places: import("#outer/execution-host/task-places").TaskPlacesApi["describe"]
}
export type ProgramJobCall = {
  readonly personId: string
  readonly spaceId: string
  readonly rootId: string
  readonly taskId: string
  readonly attemptId: string
  readonly physical: PhysicalExecutionReceipt
  readonly sessionKey: string
  readonly payload: RunnerJobPayload
  readonly dispatch: ProgramDispatch
  readonly authorize: (input: {
    readonly permission: "bash" | "edit" | "mcp"
    readonly tool?: {
      readonly serverId: string
      readonly toolName: string
      readonly listed: Pick<ManagedMcpServerTool, "annotations">
    }
    readonly reviewReceipt?: string | undefined
    readonly inputDigest?: string
    readonly pattern: string
    readonly message: string
    readonly place: {
      readonly name: string
      readonly placeId: string
      readonly computerId: string
    }
  }) => Effect.Effect<boolean>
}
export type ProgramResourceCall = Omit<
  ProgramJobCall,
  "payload" | "authorize" | "dispatch"
>
export type JobControl = {
  readonly taskId: string
  readonly mode: "check" | "cancel"
  readonly attemptId?: string
  readonly target?: {
    readonly personId: string
    readonly receiptId: string
    readonly spaceId: string
  }
}
export type DeclaredJobHandlers = {
  readonly control: (
    input: JobControl,
  ) => Effect.Effect<ReadonlyArray<RecordedJob>, SpaceResourceFailure>
  readonly resources: (
    call: ProgramResourceCall & { readonly commandPlanning: boolean },
  ) => Effect.Effect<
    {
      readonly rows: NonNullable<RunnerPlaceListResult["resources"]>
      readonly folders: readonly ProgramFolder[]
    },
    SpaceResourceFailure
  >
  readonly servePiece: (
    call: PieceCall,
  ) => Effect.Effect<TaskVolumePieceReply, SpaceResourceFailure>
  readonly serveFile: (
    call: FileCall,
  ) => Effect.Effect<TaskFilePeerReply, SpaceResourceFailure>
  readonly serve: (
    call: JobCall,
  ) => Effect.Effect<DeclaredJobPeerReply, SpaceResourceFailure>
  readonly invoke: (
    call: ProgramJobCall,
  ) => Effect.Effect<RunnerJobResult, SpaceResourceFailure>
}
export class DeclaredJobHost extends Context.Service<
  DeclaredJobHost,
  DeclaredJobHandlers & {
    readonly install: (handlers: DeclaredJobHandlers) => Effect.Effect<void>
  }
>()("@outer/distro/DeclaredJobHost") {}

export const declaredJobHostLayer = Layer.effect(
  DeclaredJobHost,
  Effect.sync(() => {
    let installed: DeclaredJobHandlers | undefined
    const unavailable = () =>
      Effect.fail(
        jobFailure("unavailable", "The Task job host is still starting."),
      )
    return DeclaredJobHost.of({
      install: (handlers) =>
        Effect.sync(() => {
          installed = handlers
        }),
      resources: (call) =>
        installed ? installed.resources(call) : unavailable(),
      servePiece: (call) =>
        installed ? installed.servePiece(call) : unavailable(),
      serveFile: (call) =>
        installed ? installed.serveFile(call) : unavailable(),
      serve: (call) => (installed ? installed.serve(call) : unavailable()),
      control: (input) =>
        installed ? installed.control(input) : unavailable(),
      invoke: (call) => (installed ? installed.invoke(call) : unavailable()),
    })
  }),
)

export function answerDeclaredJob(call: JobCall) {
  return Effect.gen(function* () {
    const host = yield* Effect.serviceOption(DeclaredJobHost)
    if (Option.isNone(host))
      return yield* Effect.fail(
        jobFailure(
          "unsupported",
          "This computer does not accept declared jobs.",
        ),
      )
    return yield* host.value.serve(call)
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<DeclaredJobPeerReply>({
        schemaVersion: "outer.declared-job.v1",
        kind: "refused",
        error,
      }),
    ),
  )
}

export function answerTaskVolumePiece(call: PieceCall) {
  return Effect.gen(function* () {
    const host = yield* Effect.serviceOption(DeclaredJobHost)
    if (Option.isNone(host))
      return yield* Effect.fail(
        jobFailure(
          "unsupported",
          "This computer does not accept scoped Task reads.",
        ),
      )
    return yield* host.value.servePiece(call)
  }).pipe(Effect.catch((error) => Effect.succeed(error)))
}

export function answerTaskFile(call: FileCall) {
  return Effect.gen(function* () {
    const host = yield* Effect.serviceOption(DeclaredJobHost)
    if (Option.isNone(host))
      return yield* Effect.fail(
        jobFailure(
          "unsupported",
          "This computer does not accept scoped Task files.",
        ),
      )
    return yield* host.value.serveFile(call)
  }).pipe(Effect.catch((error) => Effect.succeed(error)))
}
