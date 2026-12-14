import {
  HostProcessPlacePayloadSchema,
  type HostProcessFolderSandbox,
  HostProcessExitSchema,
} from "@outer/services/host-process"
import { type AttemptApiEgressRoute } from "#outer/egress/attempt-api-egress"
import type { AttemptApiAuthorityError } from "#outer/task/invocation/attempt-api-grant"
import { rewriteExecutionCellFramePaths } from "#outer/execution-host/execution-cell-frame-paths"
import {
  CellEgressBroker,
  type CellEgressNetworkPosture,
} from "#outer/egress/cell-egress-broker"
import { type SpaceNetworkPosture } from "@outer/gate/contracts/execution-egress"
import { cellEgressExecEgress } from "#outer/execution-host/cell-egress-exec-bridge"
import { cellEgressNetworkPosture } from "#outer/execution-host/space-network-posture"
import type { RepositoryRouteLaunchBinding } from "#outer/egress/repository-route-grant"
import {
  type BoundCellEgressAttachment,
  type CellEgressLaunchAttachment,
  listenCellEgressLaunch,
} from "#outer/execution-host/cell-egress-launch"
import { EXECUTION_EXEC_EGRESS_DEVICE } from "@outer/gate/contracts/execution-host"
import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import type { TaskWithFolder } from "@outer/gate/contracts/space-folders"
import {
  encodeRunnerEnvelope,
  makeRunnerTransportAdmission,
  runnerEnvelopeAttemptId,
  runnerSaidOf,
  type RunnerEnvelope,
  type RunnerError,
  RunnerErrorSchema,
  type RunnerTransportPolicy,
  type RunnerTransportReservation,
  runnerTransportPriority,
  RunnerTransportResourceExhaustedError,
  isRunnerEnvelopeTooLarge,
  RUNNER_ENVELOPE_TOO_LARGE_REFUSAL,
  type ReceivedRunnerEnvelope,
  splitRunnerFramePayload,
} from "@outer/invocation-runtime-protocol"
import { runnerProtocolError } from "@outer/invocation-runtime-protocol/codec"
import { decodeWellFormedRunnerEnvelope } from "#outer/execution-host/runner-text-repair"
import {
  encodeFrame,
  encodeTextFrame,
  type Frame,
  FRAME_LENGTH_BYTES,
  FrameError,
  makeFrameReader,
} from "@outer/process-environment/frame"
import {
  type PlaceError,
  type PlaceExecEgress,
  type PlaceFrame,
  type VmSetupEgressReceipt,
  type PlaceResource,
  placeError,
} from "@outer/services/place"
import {
  type RunnerChannel,
  type SandboxRunInput,
} from "@outer/services/sandbox"
import {
  Effect,
  Context as EffectContext,
  Fiber,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
  Semaphore,
  type Scope,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { layer as pathLayer } from "effect/Path"
import { TaskPlaceHandOff } from "#outer/execution-host/place-hand-off"
import { TaskPlaceRepository } from "#outer/place/repository"
import {
  TASK_OUTER,
  TASK_TEMPORARY,
} from "#outer/folders/copy-on-edit/task-folder"

export function ownFilesStoreOf(
  input: Pick<SandboxRunInput, "folderExecutionDirectory">,
) {
  const directory = input.folderExecutionDirectory
  if (directory?.kind === "task_folder") return directory.ownFiles
  if (directory?.kind !== "folder_workspace") return undefined
  return directory.mounts.flatMap((mount) =>
    mount.placement === "on_disk" && mount.ownFiles !== undefined
      ? [mount.ownFiles]
      : [],
  )[0]
}

function laidOutTaskFolder(folder: string) {
  return [folder, `${folder}/${TASK_OUTER}`]
}

function taskFolderSandbox(input: {
  readonly taskFolder: string
  readonly readViews: ReadonlyArray<string>
  readonly sharedWritePaths: ReadonlyArray<string>
  readonly ownFiles: string | undefined
  readonly withTask: TaskWithFolder | undefined
}): HostProcessFolderSandbox {
  const { taskFolder, withTask } = input
  const theirFolder = withTask?.folder === undefined ? [] : [withTask.folder]
  const ownFiles = input.ownFiles === undefined ? [] : [input.ownFiles]
  const sandbox: HostProcessFolderSandbox = {
    taskFolder,
    laidOutFolders: [taskFolder, ...theirFolder].flatMap(laidOutTaskFolder),
    readViews: [
      ...input.readViews,
      ...(withTask?.readPaths ?? []),
      ...theirFolder,
    ],
    sharedWritePaths: [...input.sharedWritePaths, ...theirFolder, ...ownFiles],
  }
  if (withTask?.access !== "read_only") return sandbox
  return {
    ...sandbox,
    readViews: [...sandbox.readViews, ...ownFiles],
    sharedWritePaths: input.sharedWritePaths,
    readOnly: { writablePaths: [`${taskFolder}/${TASK_TEMPORARY}`] },
  }
}

export function folderSandboxOf(
  input: Pick<
    SandboxRunInput,
    "folderExecutionDirectory" | "temporaryAdditionalMounts"
  >,
): HostProcessFolderSandbox | null {
  const directory = input.folderExecutionDirectory
  if (directory?.kind === "task_folder")
    return taskFolderSandbox({
      taskFolder: directory.taskFolder,
      readViews: [],
      sharedWritePaths: [],
      ownFiles: directory.ownFiles,
      withTask: directory.withTask,
    })
  if (directory?.kind !== "folder_workspace") return null
  const onDisk = directory.mounts.flatMap((mount) =>
    mount.placement === "on_disk" ? [mount] : [],
  )
  const first = onDisk[0]
  if (first === undefined) return null
  return taskFolderSandbox({
    taskFolder: first.taskFolder,
    readViews: onDisk.flatMap((mount) => [
      ...(mount.access === "read_only" ? [mount.readView] : []),
      ...(mount.sharedReadPaths ?? []),
      ...(mount.accountFiles === undefined ? [] : [mount.accountFiles]),
    ]),
    sharedWritePaths: onDisk.flatMap((mount) =>
      mount.access === "read_write" ? mount.sharedWritePaths : [],
    ),
    ownFiles: ownFilesStoreOf(input),
    withTask: directory.withTask,
  })
}

const HostProcessPhysicalValueSchema = Schema.Struct({
  processId: Schema.Number,
  execServerProcessId: Schema.Number,
  payload: Schema.optional(HostProcessPlacePayloadSchema),
})

const RunnerDebugEnvelopeSchema = Schema.Struct({
  kind: Schema.optional(Schema.String),
  sentAt: Schema.optional(Schema.String),
  payload: Schema.optional(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      method: Schema.optional(Schema.String),
      request: Schema.optional(
        Schema.Struct({ method: Schema.optional(Schema.String) }),
      ),
      state: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      error: Schema.optional(
        Schema.Struct({
          code: Schema.optional(Schema.String),
          message: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
})

export const decodeHostProcessPhysicalValue = Schema.decodeUnknownEffect(
  HostProcessPhysicalValueSchema,
)
const decodeRunnerDebugEnvelope = Schema.decodeUnknownOption(
  RunnerDebugEnvelopeSchema,
)
const ExecutionHostedRunnerFailurePointSchema = Schema.Literals([
  "host.admission_binding",
  "host.admission_place",
  "host.admission_policy",
  "host.admission_provider",
  "host.binding_commit",
  "host.binding_release",
  "host.launch",
  "host.launch_artifact",
  "host.launch_reservation",
  "host.settlement",
  "host.surface_placement_current",
  "host.surface_placement_load",
  "host.surface_placement_release",
  "host.transport_decode",
  "host.transport_receive",
  "host.transport_send",
  "host.unlaunched_release",
  "host.workspace_fingerprint",
  "orchestrator.logical_roots",
  "orchestrator.logical_inputs",
  "orchestrator.logical_checkpoint",
  "orchestrator.prepare_input",
  "orchestrator.prepare_projection",
  "orchestrator.prepare_provider",
  "orchestrator.workspace_witness",
  "orchestrator.capture_workspaces",
  "orchestrator.settlement",
])
type ExecutionHostedRunnerFailurePoint = Schema.Schema.Type<
  typeof ExecutionHostedRunnerFailurePointSchema
>

type ExecutionHostedRunnerErrorDetails = {
  readonly failurePoint: ExecutionHostedRunnerFailurePoint
  readonly cause: unknown
  refusal?: { readonly code: string }
  exitSignal?: string
  cellEnd?: string
}

function executionHostedRunnerError(input: {
  readonly failurePoint: ExecutionHostedRunnerFailurePoint
  readonly cause?: unknown
  readonly code: RunnerError["code"]
  readonly message: string
  readonly fatal?: boolean
  readonly retryable?: boolean
  readonly refusal?: { readonly code: string }
  readonly exitSignal?: string | undefined
  readonly cellEnd?: string | undefined
}): RunnerError {
  const details: ExecutionHostedRunnerErrorDetails = {
    failurePoint:
      Schema.is(RunnerErrorSchema)(input.cause) &&
      Schema.is(ExecutionHostedRunnerFailurePointSchema)(
        input.cause.details?.failurePoint,
      )
        ? input.cause.details.failurePoint
        : input.failurePoint,
    cause: input.cause,
  }
  if (input.refusal) details.refusal = input.refusal
  if (input.exitSignal !== undefined) details.exitSignal = input.exitSignal
  if (input.cellEnd !== undefined) details.cellEnd = input.cellEnd
  return runnerProtocolError({
    code: input.code,
    message: input.message,
    fatal: input.fatal ?? true,
    retryable: input.retryable ?? false,
    details,
  })
}

const STDERR_LINES_KEPT = 20

const decodeExecutionCellExit = Schema.decodeUnknownOption(
  Schema.fromJsonString(HostProcessExitSchema),
)

const RUNNER_SAID = "[invocation-runtime] "
const RUNNER_SAID_MAX = 4096

export function channelForPhysicalResource(
  physical: Omit<PlaceResource, "request">,
  policy: RunnerTransportPolicy,
  placeFault?: Effect.Effect<never, RunnerError>,
): Effect.Effect<RunnerChannel, never, Scope.Scope> {
  return Effect.gen(function* () {
    const bufferedEnvelopes: Array<{
      readonly envelope: ReceivedRunnerEnvelope
      readonly repairedCharacters: number
      readonly transportReservation: RunnerTransportReservation
    }> = []
    const stderr = yield* Ref.make("")
    let stderrLine = ""
    const frameReader = makeFrameReader({
      maxFrameBytes: policy.maxQueuedBytes.runnerToHost,
      framesViewPushedChunks: true,
    })
    const frameText = new TextDecoder("utf-8", { fatal: true })
    const transportAdmission = makeRunnerTransportAdmission(policy)
    const sendPermit = yield* Semaphore.make(1)
    const channelScope = yield* Effect.scope
    let sequence = 0
    const currentBindings = () => physical.workspacePathBindings ?? []
    const admitFrames = (frames: ReadonlyArray<Frame>) => {
      const admitted: typeof bufferedEnvelopes = []
      try {
        for (const { payload } of frames) {
          const { encoded, attachment } = splitRunnerFramePayload(payload)
          const line = frameText.decode(encoded)
          if (!line.trim()) continue
          const decoded = decodeWellFormedRunnerEnvelope(line)
          const envelope = decoded.envelope
          const incoming = decoded
          admitted.push({
            envelope:
              attachment === undefined
                ? incoming.envelope
                : Object.assign(incoming.envelope, { attachment }),
            repairedCharacters: incoming.repairedCharacters,
            transportReservation: transportAdmission.reserveFrame({
              direction: "runnerToHost",
              encodedBytes: payload.byteLength,
              priority: runnerTransportPriority(envelope),
              kind: envelope.kind,
            }),
          })
        }
        return admitted
      } catch (error) {
        for (const entry of admitted) {
          entry.transportReservation.release()
        }
        throw error
      }
    }
    const receiveRefused = (cause: unknown) =>
      executionHostedRunnerError({
        failurePoint: "host.transport_receive",
        cause,
        code:
          cause instanceof RunnerTransportResourceExhaustedError ||
          (cause instanceof FrameError && cause.code === "frame_too_large")
            ? "resource_exhausted"
            : "invalid_envelope",
        message: cause instanceof Error ? cause.message : String(cause),
      })
    const receiveLost = (error: PlaceError) =>
      executionHostedRunnerError({
        failurePoint: "host.transport_receive",
        cause: error,
        code: "channel_closed",
        message: error.message,
        retryable: error.retryable,
      })
    const received = physical.channel.receive.pipe(Effect.mapError(receiveLost))
    const receivedFrame =
      placeFault === undefined
        ? received
        : Effect.raceFirst(placeFault, received)
    const readFrame = (
      frame: PlaceFrame,
    ): Effect.Effect<ReceivedRunnerEnvelope, RunnerError> => {
      if (frame.streamId === "stdout" && frame.kind === "data") {
        try {
          const read = Result.getOrThrow(
            frameReader.push(frame.payload ?? new Uint8Array()),
          )
          for (const entry of admitFrames(read)) bufferedEnvelopes.push(entry)
        } catch (cause) {
          return Effect.fail(receiveRefused(cause))
        }
        return readEnvelope
      }
      if (frame.streamId === "stderr" && frame.kind === "data") {
        const text = new TextDecoder().decode(frame.payload ?? new Uint8Array())
        const lines = (stderrLine + text).split("\n")
        stderrLine = (lines.pop() ?? "").slice(-RUNNER_SAID_MAX)
        return Ref.update(stderr, (current) =>
          (current + text).slice(-32_768),
        ).pipe(
          Effect.andThen(
            Effect.forEach(
              lines.filter((line) => line.startsWith(RUNNER_SAID)),
              (line) =>
                Effect.logInfo(
                  "A Task's runner said this.",
                  runnerSaidOf(
                    line.slice(
                      RUNNER_SAID.length,
                      RUNNER_SAID.length + RUNNER_SAID_MAX,
                    ),
                  ),
                ),
              { discard: true },
            ),
          ),
          Effect.andThen(readEnvelope),
        )
      }
      if (frame.streamId === "lifecycle" || frame.kind === "end") {
        const exitSignal = Option.getOrUndefined(
          decodeExecutionCellExit(
            new TextDecoder().decode(frame.payload ?? new Uint8Array()),
          ),
        )?.exitSignal
        return Ref.get(stderr).pipe(
          Effect.flatMap((capturedStderr) =>
            Effect.fail(
              executionHostedRunnerError({
                failurePoint: "host.transport_receive",
                code: "channel_closed",
                exitSignal,
                cellEnd: frame.error?.code,
                message: [
                  frame.error?.message ??
                    "Execution cell stopped before another runner envelope was available.",
                  ...capturedStderr
                    .trim()
                    .split("\n")
                    .slice(-STDERR_LINES_KEPT),
                ]
                  .filter((part) => part.length > 0)
                  .join("\n"),
              }),
            ),
          ),
        )
      }
      return readEnvelope
    }
    const readEnvelope: Effect.Effect<ReceivedRunnerEnvelope, RunnerError> =
      Effect.suspend(() => {
        const entry = bufferedEnvelopes.shift()
        if (entry === undefined) return Effect.flatMap(receivedFrame, readFrame)
        entry.transportReservation.release()
        if (entry.repairedCharacters === 0)
          return Effect.succeed(entry.envelope)
        return Effect.logWarning(
          "Text from the runner held lone UTF-16 surrogates, which are not valid Unicode, and each was replaced with U+FFFD.",
          {
            kind: entry.envelope.kind,
            attemptId: runnerEnvelopeAttemptId(entry.envelope),
            characters: entry.repairedCharacters,
          },
        ).pipe(Effect.as(entry.envelope))
      })
    const outboundFrame = (envelope: RunnerEnvelope) => {
      const encoded = encodeRunnerEnvelope(envelope)
      const sentBindings = currentBindings()
      if (sentBindings.length === 0) return encodeTextFrame(encoded)
      const original = new TextEncoder().encode(encoded)
      return encodeFrame(
        rewriteExecutionCellFramePaths({
          payload: original,
          bindings: sentBindings,
        }) ?? original,
      )
    }
    const sendRefused = (cause: unknown) =>
      executionHostedRunnerError({
        failurePoint: "host.transport_send",
        cause,
        code:
          cause instanceof RunnerTransportResourceExhaustedError
            ? "resource_exhausted"
            : "invalid_envelope",
        message: cause instanceof Error ? cause.message : String(cause),
        ...(isRunnerEnvelopeTooLarge(cause)
          ? {
              fatal: false,
              refusal: { code: RUNNER_ENVELOPE_TOO_LARGE_REFUSAL },
            }
          : {}),
      })
    const sendLost = (error: PlaceError) =>
      executionHostedRunnerError({
        failurePoint: "host.transport_send",
        cause: error,
        code: "channel_closed",
        message: error.message,
        retryable: error.retryable,
      })
    const sendFrame = (envelope: RunnerEnvelope) =>
      Effect.suspend(() => {
        let payload: Uint8Array
        let transportReservation: RunnerTransportReservation
        try {
          payload = outboundFrame(envelope)
          transportReservation = transportAdmission.reserveFrame({
            direction: "hostToRunner",
            encodedBytes: payload.byteLength - FRAME_LENGTH_BYTES,
            priority: runnerTransportPriority(envelope),
            kind: envelope.kind,
          })
        } catch (cause) {
          return Effect.fail(sendRefused(cause))
        }
        return physical.channel
          .send({
            streamId: "stdin",
            sequence: sequence++,
            kind: "data",
            payload,
          })
          .pipe(
            Effect.mapError(sendLost),
            Effect.ensuring(Effect.sync(transportReservation.release)),
          )
      })

    const send = (envelope: RunnerEnvelope) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* restore(sendPermit.take(1))
          const writing = yield* sendFrame(envelope).pipe(
            Effect.ensuring(sendPermit.release(1)),
            Effect.interruptible,
            Effect.forkIn(channelScope, { startImmediately: true }),
          )
          return yield* restore(Fiber.join(writing))
        }),
      )

    return {
      placeQuietForMs: physical.quietForMs,
      send,
      receive: readEnvelope.pipe(
        Effect.tap((received) =>
          Effect.sync(() => {
            if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
              const line = JSON.stringify(received)
              const envelope = decodeRunnerDebugEnvelope(received)
              process.stderr.write(
                Option.isNone(envelope)
                  ? `[runner-host-frame] ${line.slice(0, 1_024)}\n`
                  : `[runner-host-frame] ${JSON.stringify({
                      receivedAt: new Date().toISOString(),
                      sentAt: envelope.value.sentAt,
                      bytes: new TextEncoder().encode(line).byteLength,
                      kind: envelope.value.kind,
                      type: envelope.value.payload?.type,
                      method:
                        envelope.value.payload?.request?.method ??
                        envelope.value.payload?.method,
                      state: envelope.value.payload?.state,
                      status: envelope.value.payload?.status,
                      errorCode: envelope.value.payload?.error?.code,
                      errorMessage:
                        envelope.value.payload?.error?.message?.slice(0, 2048),
                    })}\n`,
              )
            }
          }),
        ),
      ),
      close: (reason) =>
        Effect.sync(() => {
          for (const entry of bufferedEnvelopes.splice(0)) {
            entry.transportReservation.release()
          }
          frameReader.reset()
        }).pipe(
          Effect.andThen(
            Ref.get(stderr).pipe(
              Effect.flatMap((capturedStderr) =>
                Effect.sync(() => {
                  if (process.env.OUTER_DEBUG_SPACE_FOLDER_PROVIDER === "1") {
                    process.stderr.write(
                      `[runner-host-channel] ${JSON.stringify({ event: "close", code: reason.code, message: reason.message, stderr: capturedStderr.slice(-2_048) })}\n`,
                    )
                  }
                }),
              ),
            ),
          ),
          Effect.andThen(
            physical.shutdown(
              placeError({
                code: "shutdown",
                message: reason.message ?? reason.code,
              }),
            ),
          ),
          Effect.asVoid,
        ),
    }
  })
}

export type ExecutionHostedRunnerServiceApi = {
  readonly releaseKept: (taskId: string) => Effect.Effect<void, RunnerError>
}

export class ExecutionHostedRunnerService extends EffectContext.Service<
  ExecutionHostedRunnerService,
  ExecutionHostedRunnerServiceApi
>()("@outer/distro/ExecutionHostedRunnerService") {}

export function cellEgressLaunchEligibility<E>(input: {
  readonly hostProcess: boolean
  readonly ownPlace: boolean
  readonly profile: {
    readonly claims: { readonly network: { readonly direct: string } }
    readonly brokerSupport: { readonly egress: string }
    readonly placeCapabilities?:
      | { readonly devices: ReadonlyArray<string> }
      | undefined
  }
  readonly apiAuthority: boolean
  readonly runtimeArtifact: boolean
  readonly nativeHostBroker: boolean
  readonly cellEgressServices: boolean
  readonly supportsExecEgress: Effect.Effect<boolean, E>
}) {
  return Effect.gen(function* () {
    const brokerEnforced =
      input.profile.claims.network.direct === "denied" &&
      input.profile.brokerSupport.egress === "enforced"
    const brokerCooperative =
      input.profile.claims.network.direct === "ambient" &&
      input.profile.brokerSupport.egress === "cooperative"
    const local =
      input.hostProcess &&
      ((input.ownPlace && input.apiAuthority) ||
        (!input.ownPlace && (brokerEnforced || brokerCooperative))) &&
      input.cellEgressServices
    const execEgress =
      !local &&
      !input.ownPlace &&
      (brokerEnforced || brokerCooperative) &&
      input.runtimeArtifact &&
      input.nativeHostBroker &&
      input.cellEgressServices &&
      (input.profile.placeCapabilities?.devices ?? []).includes(
        EXECUTION_EXEC_EGRESS_DEVICE,
      ) &&
      (yield* input.supportsExecEgress)
    return { local, execEgress }
  })
}

export function cellEgressLaunchPosture(input: {
  readonly commandNetwork: boolean
  readonly isolated: boolean
  readonly hostNetwork: boolean
  readonly spaceNetworkPosture: SpaceNetworkPosture | undefined
}): CellEgressNetworkPosture {
  if (!input.commandNetwork) return "off"
  if (input.hostNetwork) return "direct"
  return input.isolated
    ? cellEgressNetworkPosture(input.spaceNetworkPosture)
    : "locked"
}

export function cellEgressEnforcement(input: {
  readonly ownPlace: boolean
  readonly networkPosture: SpaceNetworkPosture | undefined
  readonly directNetwork: boolean
}): "cooperative" | "enforced" {
  return input.ownPlace ||
    input.networkPosture === "direct" ||
    input.directNetwork
    ? "cooperative"
    : "enforced"
}

type BoundCellEgressLaunch = {
  readonly attachment: BoundCellEgressAttachment
  readonly trustDirectory: string
  readonly release: Effect.Effect<void>
}

function egressLaunchFailed(message: string) {
  return (cause: { readonly message: string }) =>
    placeError({
      code: "launch_failed",
      message: `${message}: ${cause.message}`,
      retryable: false,
      cause,
    })
}

export function bindCellEgressLaunch(input: {
  readonly listened?: CellEgressLaunchAttachment
  readonly packageCache?: boolean
  readonly apiRoute?: Effect.Effect<
    AttemptApiEgressRoute | undefined,
    AttemptApiAuthorityError
  >
  readonly enforcement?: "cooperative" | "enforced"
  readonly networkPosture?: CellEgressNetworkPosture
  readonly resolveNetworkPosture?: Effect.Effect<
    Option.Option<CellEgressNetworkPosture>
  >
  readonly broker: EffectContext.Service.Shape<typeof CellEgressBroker>
  readonly binding: RepositoryRouteLaunchBinding
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly fileSystem: FileSystem
}): Effect.Effect<BoundCellEgressLaunch, PlaceError> {
  return Effect.gen(function* () {
    const listened =
      input.listened ??
      (yield* listenCellEgressLaunch({ broker: input.broker }).pipe(
        Effect.provideService(FileSystem, input.fileSystem),
        Effect.provide(pathLayer),
        Effect.mapError(
          egressLaunchFailed(
            "The cell egress broker could not listen for the isolated launch",
          ),
        ),
      ))
    const apiRoute = input.apiRoute
      ? yield* input.apiRoute.pipe(
          Effect.mapError((cause) =>
            placeError({
              code: "launch_failed",
              message: `The committed Attempt API route is unavailable: ${cause.code}${cause.reason ? ` (${cause.reason})` : ""}.`,
              retryable: false,
              cause,
            }),
          ),
          Effect.onError(() => listened.release),
        )
      : undefined
    const release = listened.release.pipe(
      Effect.andThen(apiRoute?.close ?? Effect.void),
    )
    const attachment = yield* listened
      .bind({
        ...input.binding,
        taskId: input.taskId,
        spaceId: input.spaceId,
        personId: input.personId,
        enforcement: input.enforcement ?? "enforced",
        networkPosture: input.networkPosture ?? "locked",
        resolveNetworkPosture: input.resolveNetworkPosture,
        packageCache: input.packageCache,
        apiRoute,
      })
      .pipe(
        Effect.mapError(
          egressLaunchFailed(
            "The cell egress broker could not be bound to the isolated launch",
          ),
        ),
        Effect.onError(() => release),
      )
    const bound: BoundCellEgressLaunch = {
      attachment,
      trustDirectory: listened.trustDirectory,
      release,
    }
    return bound
  })
}

export function bindVmSetupEgress(input: {
  readonly broker: EffectContext.Service.Shape<typeof CellEgressBroker>
  readonly binding: RepositoryRouteLaunchBinding
  readonly taskId: string
  readonly spaceId: string
  readonly personId: string
  readonly fileSystem: FileSystem
  readonly enforcement: "cooperative" | "enforced"
}): Effect.Effect<
  {
    readonly egress: PlaceExecEgress
    readonly networkPosture: CellEgressNetworkPosture
    readonly receipts: Effect.Effect<ReadonlyArray<VmSetupEgressReceipt>>
    readonly release: Effect.Effect<void>
  },
  PlaceError
> {
  return Effect.gen(function* () {
    const bound = yield* bindCellEgressLaunch({
      broker: input.broker,
      packageCache: true,
      networkPosture: "open",
      personId: input.personId,
      enforcement: input.enforcement,
      binding: input.binding,
      taskId: input.taskId,
      spaceId: input.spaceId,
      fileSystem: input.fileSystem,
    })
    const egress = yield* cellEgressExecEgress({
      attachment: bound.attachment,
    }).pipe(Effect.onError(() => bound.release))
    return {
      egress: { ...egress, packageCache: true },
      networkPosture: bound.attachment.launch.networkPosture,
      receipts: bound.attachment.launch.listReceipts().pipe(
        Effect.map((receipts) =>
          receipts.map((receipt) => ({
            method: receipt.method,
            host: receipt.destination?.hostname ?? null,
            outcome: receipt.outcome,
            httpStatus: receipt.httpStatus,
          })),
        ),
      ),
      release: bound.release,
    }
  })
}

export const executionHostedRunnerServiceLayer = Layer.effect(
  ExecutionHostedRunnerService,
  Effect.gen(function* () {
    const placeHandOff = yield* Effect.serviceOption(TaskPlaceHandOff)
    const placeRepository = yield* TaskPlaceRepository
    const keptForChild = (
      binding: Pick<TaskPlaceBinding, "taskId" | "placeId">,
    ) =>
      Option.isSome(placeHandOff)
        ? placeHandOff.value
            .keptForChild(binding.taskId)
            .pipe(Effect.map((kept) => kept === binding.placeId))
        : Effect.succeed(false)
    const releaseBinding = (binding: TaskPlaceBinding) =>
      placeRepository.get(binding.placeId).pipe(
        Effect.mapError((cause) =>
          executionHostedRunnerError({
            failurePoint: "host.binding_release",
            cause,
            code: "runner_failed",
            message: cause.message,
          }),
        ),
        Effect.flatMap((current) =>
          current?.state === "active" &&
          JSON.stringify(current.binding) === JSON.stringify(binding)
            ? keptForChild(binding).pipe(Effect.map((kept) => !kept))
            : Effect.succeed(false),
        ),
        Effect.flatMap((releases) =>
          releases
            ? placeRepository.beginRelease({ binding }).pipe(
                Effect.flatMap(() =>
                  placeRepository.completeRelease({ binding }),
                ),
                Effect.mapError((cause) =>
                  executionHostedRunnerError({
                    failurePoint: "host.binding_release",
                    cause,
                    code: "runner_failed",
                    message: cause.message,
                  }),
                ),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      )
    return ExecutionHostedRunnerService.of({
      releaseKept: (taskId) =>
        placeRepository.listRecoverable(taskId).pipe(
          Effect.flatMap((records) =>
            Effect.forEach(
              records.filter((record) => record.state === "active"),
              (record) => releaseBinding(record.binding),
              { discard: true },
            ),
          ),
          Effect.mapError((cause) =>
            executionHostedRunnerError({
              failurePoint: "host.binding_release",
              cause,
              code: "runner_failed",
              message: cause.message,
            }),
          ),
        ),
    })
  }),
)
