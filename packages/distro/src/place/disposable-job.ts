import { openExecJob } from "@outer/exec-server"
import { localPlaceHub } from "@outer/services/host-process"
import type { ExecutionCellLaunchRequest } from "@outer/gate/contracts/execution-host"
import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts/execution-surface-placement"
import { TASK_PLACE_SCHEMA_VERSION } from "@outer/gate/contracts/place"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import {
  placeError,
  type PlacePreparationInput,
  validateExecutionHostReceiptBinding,
} from "@outer/services/place"
import type {
  RuntimeExecutableAdmissionEnvelope,
  RuntimeExecutableEnvironmentProjection,
} from "@outer/services/runtime-executable"
import {
  Clock,
  type Context,
  Effect,
  Exit,
  Option,
  Schema,
  Scope,
} from "effect"
import {
  fingerprint,
  physicalReceiptFromEvidence,
} from "#outer/execution-host/local-physical-validator"
import type { ExecutionHostCandidate } from "#outer/execution-host/registry"
import { invocationRuntimeAdmission } from "#outer/place/invocation-runtime-admission"
import type { TaskPlaceRuntime } from "#outer/place/runtime"
import type { TaskPlaceSessionServices } from "#outer/place/session-attach"

const refused = () =>
  placeError({
    code: "validation_failed",
    message:
      "This Place cannot prove a fresh, isolated environment for the job.",
  })

export type JobLifetime = { retire?: Effect.Effect<boolean> }

export function openDisposableJob(input: {
  readonly lifetime: JobLifetime
  readonly request: DeclaredJobRequest
  readonly reservation: ExecutionSurfaceReservationReceipt
  readonly services: TaskPlaceSessionServices
  readonly acquireJob: Context.Service.Shape<
    typeof TaskPlaceRuntime
  >["acquireJob"]
  readonly launchRequest: (
    admission: RuntimeExecutableAdmissionEnvelope,
    projection: RuntimeExecutableEnvironmentProjection,
  ) => ExecutionCellLaunchRequest
  readonly validatorFingerprint: `sha256:${string}`
  readonly candidate: ExecutionHostCandidate
  readonly directory: string
}) {
  return Effect.gen(function* () {
    const { request, reservation, services, validatorFingerprint } = input
    const { profile, capabilities } = input.candidate
    const { job, executor, principal, spaceId } = request
    const { taskId, attemptId } = request.attempt.operationRef
    const { resources, reservationId } = reservation
    if (
      Option.isNone(services.hostBroker) ||
      Option.isNone(services.contents) ||
      job.require.accelerator ||
      job.require.runtimePacks?.length ||
      !profile.environmentProjectionClasses.includes("isolated_cell") ||
      profile.validatorRequirement.kind !== "kernel_local" ||
      !profile.validatorRequirement.independentFromProvider ||
      !profile.supportedWorkspaceKinds.includes("packet_only") ||
      !profile.supportedWorkspaceIsolationOwners.includes("place_owned") ||
      profile.claims.resources !== "kernel_enforced" ||
      profile.claims.transport !== "local_authenticated" ||
      !Number.isSafeInteger(resources.cpuMillis / 1000)
    )
      return yield* refused()
    const broker = services.hostBroker.value
    const host = broker.place
    if (!host) return yield* refused()
    const { provider } = capabilities
    const binding = {
      provider,
      profileId: profile.profileId,
      profileFingerprint: profile.profileFingerprint,
      validatorFingerprint,
      requirement: profile.validatorRequirement,
    }
    const artifact = yield* broker.runtimeArtifact(binding)
    if (!artifact || artifact.manifest.identity.platform !== "linux")
      return yield* refused()
    const runtime = artifact.manifest.identity
    const identity = fingerprint({
      reservationId,
      resources,
      taskId,
      attemptId,
      spaceId,
      executor,
      provider,
      profile: profile.profileFingerprint,
    })
    const preparation: PlacePreparationInput = {
      taskId,
      identity,
      spaceId,
      ownerPrincipal: principal,
      placeId: executor.placeId,
      provider,
      profileId: profile.profileId,
      profileFingerprint: profile.profileFingerprint,
      networkPosture: job.policy.network,
      placeSize: {
        cpuCount: resources.cpuMillis / 1000,
        memoryBytes: resources.memoryBytes,
      },
      disposableJob: { reservationId, resources },
      expiresAtEpochMs: Date.parse(reservation.expiresAt),
    }
    const charge = yield* host.capacity({ binding, preparation })
    if (!charge || charge.units <= 0) return yield* refused()
    const hub = yield* localPlaceHub
    const capacity = yield* Scope.make()
    let closeProvider: Effect.Effect<boolean> | undefined
    input.lifetime.retire = Effect.gen(function* () {
      const closed = !closeProvider || (yield* closeProvider)
      if (!(yield* hub.retireJob(reservationId)) || !closed) return false
      yield* Scope.close(capacity, Exit.void)
      return true
    })
    if (
      !(yield* input
        .acquireJob(reservationId, {
          host: executor.computerId,
          source: provider.providerId,
          active: charge.active,
          charge,
        })
        .pipe(Scope.provide(capacity))) ||
      preparation.expiresAtEpochMs <= (yield* Clock.currentTimeMillis)
    )
      return yield* refused()
    const admission = yield* invocationRuntimeAdmission({
      parentExecutable: runtime,
      artifactContentAddress: runtime.sha256,
      authority: {
        kind: "processor-session",
        taskId,
        identity,
        spaceId,
        ownerPrincipal: principal,
      },
      scope: `place:${identity}`,
    })
    const validation = input.launchRequest(
      admission,
      yield* services.runtimeExecutable.environmentProjection(
        "isolated_cell",
        {},
      ),
    )
    const { physical, retireJob } = yield* host.prepare({
      binding,
      preparation,
      place: {
        schemaVersion: TASK_PLACE_SCHEMA_VERSION,
        placeId: "job-" + identity.slice(7),
        taskId,
        generation: 1,
        fence: 1,
        workspaceIsolationOwner: "place_owned",
        providerId: provider.providerId,
        profileId: profile.profileId,
        bindingFingerprint: identity,
      },
      artifact,
      runtimeAdmission: admission,
      instanceFolder: input.directory,
      workspace: {
        hostBinding: {
          cwd: null,
          allowedReadPaths: [],
          allowedWritePaths: [],
          environment: {},
          mounts: [],
        },
        logicalWorkspaces: [],
      },
      content: services.contents.value,
    })

    closeProvider = retireJob
    const { startProcess, environmentDigest } = physical
    if (
      !retireJob ||
      !startProcess ||
      physical.receipt !== null ||
      physical.sharedHostFolder !== undefined ||
      physical.workspacePathBindings?.length ||
      physical.leavesSandbox ||
      !physical.recoveryHandle ||
      !environmentDigest ||
      (yield* physical.observe).status !== "ready"
    )
      return yield* refused()
    const recovery = yield* Schema.decodeUnknownEffect(Schema.Json)(
      physical.recoveryHandle,
    )
    const { evidence, ...commands } = yield* openExecJob({
      start: startProcess,
      fileSystem: services.fileSystem,
      owner: {
        taskId,
        attemptId,
        placeId: executor.placeId,
        toolCallId: job.operationId,
      },
      challenge: validation.receiptChallengeFingerprint.slice(7),
    })
    if (
      evidence.execServer !== artifact.execServer.sha256 ||
      evidence.bytes !== artifact.execServer.byteCount ||
      evidence.cpuCount !== resources.cpuMillis / 1000 ||
      evidence.memoryBytes <= 0 ||
      evidence.memoryBytes > resources.memoryBytes ||
      preparation.expiresAtEpochMs <= (yield* Clock.currentTimeMillis)
    )
      return yield* refused()
    const receipt = yield* validateExecutionHostReceiptBinding({
      request: validation,
      receipt: physicalReceiptFromEvidence({
        request: validation,
        profile,
        validatorFingerprint,
        evidenceFingerprint: fingerprint({
          evidence,
          preparation,
          recovery,
          environmentDigest,
          runtime: runtime.sha256,
          projection: validation.place.projectionDigest,
        }),
      }),
      profile,
      validatorFingerprint,
      supportedCustodies: capabilities.supportedCustodies,
    })
    return { receipt, ...commands }
  })
}
