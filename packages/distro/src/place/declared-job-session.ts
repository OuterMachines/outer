import { declaredJobExecution } from "#outer/execution-host/declared-job-profile"
import {
  type JobLifetime,
  openDisposableJob,
} from "#outer/place/disposable-job"
import type { TaskPlaceRuntime } from "#outer/place/runtime"
import type { Context } from "effect"
import { currentJobRenderNode } from "#outer/execution-host/job-gpu"
import {
  EXECUTION_HOST_CONTRACT_SCHEMA_VERSION,
  type ExecutionCellLaunchRequest,
} from "@outer/gate/contracts/execution-host"
import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts/execution-surface-placement"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import {
  hostProcessFingerprint,
  type HostProcessPlacePayload,
} from "@outer/services/host-process"
import {
  PlaceCapacityError,
  PlaceError,
  placeError,
  type PlacePoolPreparationInput,
  validateExecutionHostReceiptBinding,
} from "@outer/services/place"
import {
  RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES,
  type RuntimeExecutableAdmissionEnvelope,
  type RuntimeExecutableEnvironmentProjection,
} from "@outer/services/runtime-executable"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as Crypto from "@outer/utils/crypto"
import { Clock, Effect, Option, Schema } from "effect"
import { attemptRequirement } from "#outer/execution-host/capability-placement"
import {
  fingerprint,
  validateLocalPhysicalExecution,
} from "#outer/execution-host/local-physical-validator"
import { isolatedLaunchDeclaration } from "#outer/execution-host/own-place-launch"
import type { PlaceRegistryApi } from "#outer/execution-host/registry"
import { decodeHostProcessPhysicalValue } from "#outer/execution-host/runner-host"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { RuntimePackPreparationAuthority } from "#outer/runtime-packs/preparation-authority"
import type { PlacePreparationInput } from "@outer/services/place"
import { hostInstanceLauncher } from "#outer/place/host-session"
import { invocationRuntimeAdmission } from "#outer/place/invocation-runtime-admission"
import {
  runtimePackContentRoot,
  runtimePackStoreRoot,
} from "#outer/runtime/storage-roots"
import type { TaskPlaceSessionServices } from "#outer/place/session-attach"

export const jobEgressPolicy = "outer.job.offline.v1"

const invalid = () =>
  placeError({
    code: "validation_failed",
    message:
      "The reserved worker cannot prove the required private workspace and offline execution policy.",
  })

const validatorDigest = Schema.decodeUnknownEffect(
  Schema.TemplateLiteral(["sha256:", Schema.String]).check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
)

function jobRuntimePacks(
  request: DeclaredJobRequest,
  preparation: PlacePreparationInput,
) {
  return Effect.gen(function* () {
    const requirements = request.job.require.runtimePacks
    if (!requirements?.length) return undefined
    const owner = {
      operationKind: "processor-session",
      operationId: "job:" + request.job.operationId,
      taskId: preparation.taskId,
      spaceId: preparation.spaceId,
    } as const
    const selectedComputerId = request.executor.computerId
    yield* (yield* RuntimePackPreparationAuthority).register({
      owner,
      preparation,
      selectedComputerId,
    })
    const authority = yield* RuntimePackOperationAuthority
    const lease = yield* Effect.acquireRelease(
      authority.open({
        owner,
        selectedComputerId,
        requirements,
        environment: yield* runtimePackHostEnvironment,
        trigger: "operation-admission",
      }),
      (opened) => opened.release.pipe(Effect.ignore),
    )
    if (lease.selectedComputerId !== selectedComputerId) return yield* invalid()
    const commands = new Map<string, string>()
    const readPaths = new Set<string>()
    const executablePaths = new Set<string>()
    const environment = new Map<string, string>()
    for (const required of requirements) {
      const member = lease.members.find(
        (m) =>
          m.packId === required.packId &&
          m.entrypoint === required.entrypoint &&
          Bun.semver.satisfies(m.version, required.versionRange),
      )
      if (!member || commands.has(member.entrypoint)) return yield* invalid()
      const launch = yield* Effect.acquireRelease(
        lease.redeem({
          grantRef: member.grantRef,
          redemptionId: owner.operationId + ":" + member.grantRef,
        }),
        (redeemed) => redeemed.release.pipe(Effect.ignore),
      )
      if (launch.resolutionSetFingerprint !== member.resolutionSetFingerprint)
        return yield* invalid()
      commands.set(member.entrypoint, launch.command)
      for (const path of launch.readPaths ?? [launch.command])
        readPaths.add(path)
      for (const path of launch.executablePaths ?? [launch.command])
        executablePaths.add(path)
      for (const [name, value] of Object.entries(launch.environment)) {
        if (environment.has(name) && environment.get(name) !== value)
          return yield* invalid()
        environment.set(name, value)
      }
    }
    const validate = lease.validateAuthority ?? Effect.void
    yield* validate
    return {
      commands,
      readPaths: [...readPaths],
      executablePaths: [...executablePaths],
      environment: Object.fromEntries(environment),
      validate,
    }
  })
}

export function makeDeclaredJobOpener(
  services: TaskPlaceSessionServices,
  registry: PlaceRegistryApi,
  crypto: Crypto.Crypto,
  acquireJob: Context.Service.Shape<typeof TaskPlaceRuntime>["acquireJob"],
) {
  return (input: {
    readonly request: DeclaredJobRequest
    readonly reservation: ExecutionSurfaceReservationReceipt
    readonly lifetime: JobLifetime
    readonly directory: string
    readonly toolEntry?: string
  }) =>
    Effect.gen(function* () {
      const { request, reservation, directory, toolEntry } = input
      const { attempt, principal, executor, spaceId, job } = request
      const { resources, offer } = reservation
      const { taskId, attemptId } = attempt.operationRef
      const { fileSystem: fs, path, runtimeExecutable } = services
      const now = yield* Clock.currentTimeMillis
      const expiresAtEpochMs = Date.parse(reservation.expiresAt)
      const requirement = yield* attemptRequirement({
        asOwner: false,
        directNetwork: false,
      })
      if (
        principal.kind !== "context_identity" ||
        offer.targetComputer.computerId !== executor.computerId ||
        (yield* services.places.localComputerId) !== executor.computerId ||
        expiresAtEpochMs <= now ||
        job.policy.network !== "locked" ||
        job.policy.egressPolicy !== jobEgressPolicy ||
        canonicalJson(requirement) !== canonicalJson(job.policy.confinement) ||
        canonicalJson(resources) !== canonicalJson(job.policy.resources) ||
        canonicalJson(reservation.operationRef) !==
          canonicalJson(attempt.operationRef) ||
        canonicalJson(reservation.taskSeat) !== canonicalJson(attempt.taskSeat)
      )
        return yield* invalid()
      const resolved = yield* registry.resolve({
        exactBinding: {
          providerId: offer.providerId,
          profileId: offer.profileId,
          selectedComputerId: executor.computerId,
        },
      })
      const { profile, capabilities } = resolved.candidate
      const mode = declaredJobExecution(
        profile,
        job.require.runtimePacks?.length ?? 0,
      )
      if (
        !mode ||
        (job.workload.kind === "tool"
          ? mode !== "host" || !toolEntry
          : toolEntry !== undefined) ||
        profile.place?.placeId !== executor.placeId ||
        profile.profileFingerprint !== offer.profileFingerprint ||
        capabilities.provider.providerFingerprint !== offer.providerFingerprint
      )
        return yield* invalid()
      const slotId = reservation.reservationId
      const cwd = path.join(directory, "work")
      yield* fs.makeDirectory(cwd, { recursive: true, mode: 0o700 })
      const launchRequest = (
        admission: RuntimeExecutableAdmissionEnvelope,
        projection: RuntimeExecutableEnvironmentProjection,
      ): ExecutionCellLaunchRequest => {
        const grant = admission.grant
        const admitted = admission.hostAuthentication
        return {
          schemaVersion: EXECUTION_HOST_CONTRACT_SCHEMA_VERSION,
          launchId: `launch:${fingerprint({ slotId, nonce: admitted.nonce }).slice(7)}`,
          cellId: slotId,
          ownerPrincipal: principal,
          spaceId,
          executionIdentity: { identityClass: "task", taskId, attemptId },
          ranIn: { placeId: executor.placeId, isolation: { kind: "isolated" } },
          provider: capabilities.provider,
          selectedProfileId: profile.profileId,
          selectedProfileFingerprint: profile.profileFingerprint,
          imageFingerprint: admission.artifactContentAddress,
          authorityFingerprint: fingerprint(admission.authority),
          hostCallGrantFingerprint: fingerprint(grant),
          place: {
            projectionId: projection.projectionId,
            projectionClass: projection.projectionClass,
            projectionDigest: projection.digest,
            sourceTags: [
              ...new Set(projection.entries.map((entry) => entry.source)),
            ].sort(),
          },
          credentialGrants: [],
          egressPolicyRef: job.policy.egressPolicy,
          networkPosture: job.policy.network,
          hostAuthorityGrants: [
            {
              grantId: grant.grantId,
              kind: "host_control",
              grantFingerprint: fingerprint(grant),
            },
          ],
          receiptChallengeFingerprint: fingerprint({
            nonce: admitted.nonce,
            launch: slotId,
          }),
          confinement: requirement,
          resources: {
            memoryBytes: resources.memoryBytes,
            cpuMillis: resources.cpuMillis,
            diskBytes: resources.storageBytes,
            processCount: 64,
            openFileCount: 1024,
          },
          workspaceLease: null,
          transport: {
            kind: "authenticated_pipe",
            protocolVersion: admission.protocolVersion,
          },
          admission: admitted,
          requestedAt: new Date(now).toISOString(),
          expiresAt: reservation.expiresAt,
        }
      }
      if (mode === "disposable") {
        return yield* openDisposableJob({
          lifetime: input.lifetime,
          services,
          acquireJob,
          request,
          reservation,
          candidate: resolved.candidate,
          launchRequest,
          validatorFingerprint: yield* validatorDigest(
            capabilities.validatorFingerprint,
          ),
          directory,
        })
      }
      if (!resolved.registration.hostProcess) return yield* invalid()
      const wantsGpu =
        job.require.accelerator !== undefined ||
        job.prefer.accelerator === "gpu"
      const currentRender = services.places
        .check({
          spaceId,
          author: principal,
          choice: {
            source: "chosen",
            placeId: executor.placeId,
            host: { computerId: executor.computerId },
          },
          isolatedOnly: true,
          needs: ["commands"],
        })
        .pipe(
          Effect.flatMap((checked) =>
            currentJobRenderNode(checked, job.require.accelerator),
          ),
          Effect.mapError(invalid),
        )
      const jobRenderMinor = wantsGpu ? yield* currentRender : undefined
      if (job.require.accelerator && jobRenderMinor === undefined)
        return yield* invalid()
      const identity = yield* hostProcessFingerprint(slotId)
      const slot: PlacePoolPreparationInput = {
        slotId,
        identity,
        spaceId,
        ownerPrincipal: principal,
        placeId: executor.placeId,
        provider: capabilities.provider,
        profileId: profile.profileId,
        profileFingerprint: profile.profileFingerprint,
        networkPosture: job.policy.network,
        expiresAtEpochMs,
      }
      const { slotId: _slotId, ...preparation } = slot
      const packs = yield* jobRuntimePacks(request, { ...preparation, taskId })
      const tool = toolEntry
        ? yield* Effect.gen(function* () {
            const runtime = yield* fs.realPath(process.execPath)
            const entry = path.join(directory, "worker.mjs")
            yield* fs.copyFile(toolEntry, entry)
            yield* fs.chmod(entry, 0o400)
            return { runtime, entry }
          })
        : undefined
      const home = path.join(directory, "home")
      const temporary = path.join(directory, "tmp")
      const admission = yield* invocationRuntimeAdmission({
        parentExecutable: runtimeExecutable.identity,
        artifactContentAddress:
          RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES["invocation-runtime"],
        authority: {
          kind: "processor-pool-slot",
          slotId,
          identity,
          spaceId,
          ownerPrincipal: principal,
        },
        scope: `place:${identity}`,
      })
      const launchPayload: HostProcessPlacePayload = {
        kind: "runtime_executable_internal",
        mode: "invocation-runtime",
        options: {
          cwd,
          environmentProjection: yield* runtimeExecutable.environmentProjection(
            "isolated_cell",
            yield* isolatedLaunchDeclaration({}),
          ),
          admission,
        },
        allowedReadPaths: [],
        allowedWritePaths: [],
        allowedExecutablePaths: [],
        runtimePackStore: runtimePackContentRoot(
          path,
          runtimePackStoreRoot(path),
        ),
      }
      const launch = hostInstanceLauncher({
        provider: resolved.registration.provider,
        launchPayload,
        cellId: slotId,
        spaceId,
        personId: principal.contextIdentityId,
        profile,
        instanceFolder: directory,
        services: { ...services, egressBroker: Option.none() },
        developerGitPath: [],
      })
      const execution = yield* launch(
        {
          allowedReadPaths: [
            directory,
            ...(packs?.readPaths ?? []),
            ...(tool ? [tool.runtime] : []),
          ],
          allowedWritePaths: [cwd, home, temporary],
          allowedExecutablePaths: [
            ...(packs?.executablePaths ?? []),
            ...(tool ? [tool.runtime] : []),
          ],
          mcpServerReadPaths: [],
          folderSandbox: {
            ...(jobRenderMinor === undefined ? {} : { jobRenderMinor }),
            taskFolder: cwd,
            readViews: [],
            sharedWritePaths: [home, temporary],
          },
        },
        null,
        crypto,
        0,
        "job",
      )(slot)
      const { physical } = execution
      const { lookupExecutable, startProcess } = physical
      if (
        !physical.confinesCommands ||
        !physical.prepareCommands ||
        !lookupExecutable ||
        !startProcess
      )
        return yield* invalid()
      const projection = execution.launchPayload.options.environmentProjection
      const validation = launchRequest(admission, projection)
      const observed = yield* decodeHostProcessPhysicalValue(physical.value)
      const validatorFingerprint = yield* validatorDigest(
        capabilities.validatorFingerprint,
      )
      const constructed = yield* validateLocalPhysicalExecution({
        runtimeExecutable,
        validatorFingerprint,
        request: validation,
        evidence: {
          processId: observed.processId,
          profile,
          payload: observed.payload ?? execution.launchPayload,
          preparation: slot,
          recoveryHandle: physical.recoveryHandle ?? null,
        },
      }).pipe(Effect.raceFirst(execution.worker.failed))
      const receipt = yield* validateExecutionHostReceiptBinding({
        request: validation,
        receipt: constructed,
        profile,
        validatorFingerprint,
        supportedCustodies: capabilities.supportedCustodies,
      })
      const environment = {
        ...packs?.environment,
        HOME: home,
        TMPDIR: temporary,
        TEMP: temporary,
        TMP: temporary,
        PATH: packs?.environment.PATH
          ? packs.environment.PATH + ":" + execution.commandPath
          : execution.commandPath,
      }
      yield* physical.prepareCommands(cwd)
      const checkGpu = Effect.gen(function* () {
        if (jobRenderMinor === undefined) return
        if (
          (yield* currentRender) !== jobRenderMinor ||
          !physical.verifyJobRenderNode ||
          (yield* physical.verifyJobRenderNode(jobRenderMinor)) !== "present"
        )
          yield* invalid()
      })
      yield* checkGpu
      const owner = {
        taskId,
        attemptId,
        placeId: executor.placeId,
        toolCallId: job.operationId,
      }
      return {
        receipt,
        delivery: undefined,
        runTool: tool
          ? checkGpu.pipe(
              Effect.andThen(packs?.validate ?? Effect.void),
              Effect.andThen(
                startProcess({
                  argv: [tool.runtime, tool.entry],
                  cwd,
                  environment: {
                    ...environment,
                    BUN_BE_BUN: "1",
                    OUTER_DECLARED_TOOL: job.operationId,
                  },
                  owner,
                }),
              ),
            )
          : undefined,
        lookup: (name: string) =>
          packs?.commands.has(name)
            ? packs.validate.pipe(
                Effect.as("present" as const),
                Effect.orElseSucceed(() => "unknown" as const),
              )
            : lookupExecutable({ name, cwd, environment }),
        run: (argv: ReadonlyArray<string>) =>
          checkGpu.pipe(
            Effect.andThen(
              startProcess({
                argv: [
                  packs?.commands.get(argv[0]!) ?? argv[0]!,
                  ...argv.slice(1),
                ],
                cwd,
                environment,
                owner,
              }),
            ),
          ),
      }
    }).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.mapError((error) =>
        error instanceof PlaceCapacityError ||
        (error instanceof PlaceError && error.code === "resource_exhausted")
          ? placeError({
              code: "resource_exhausted",
              message: "The Place has no free capacity for this job.",
              retryable: true,
            })
          : invalid(),
      ),
    )
}
