import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { type GatewayUnknownValue } from "@outer/gate"
import { createHash } from "node:crypto"
import {
  RuntimePackConvergenceStateSchema,
  RuntimePackFailureSchema,
  RuntimePackManualRemediationSchema,
  RuntimePackResolutionSetSchema,
  RuntimePackResolutionSchema,
  runtimePackResolutionSetFingerprint,
  sanitizeRuntimePackManualRemediation,
  type RuntimePackConvergenceState,
  type RuntimePackFailure,
  type RuntimePackPolicy,
  type RuntimePackProvisionTarget,
  type RuntimePackResolution,
  type RuntimePackResolutionSet,
  RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import { Context, Data, Effect, Layer, Option, Schema, Semaphore } from "effect"
import {
  RuntimePackAcquisitionService,
  runtimePackAcquisitionSettlement,
  runtimePackTargetKey,
  type RuntimePackAcquisitionFailure,
} from "#outer/runtime-packs/acquisition"
import { collectSupersededRuntimePackGenerations } from "#outer/runtime-packs/superseded-generations"
import {
  RuntimePackAmbientWitnessError,
  RuntimePackAmbientWitnessService,
} from "#outer/runtime-packs/ambient-witness"
import {
  RuntimePackRepository,
  RuntimePackRepositoryError,
} from "#outer/runtime-packs/repository"
import {
  RuntimePackError,
  RuntimePackService,
  type RuntimePackManagedRealization,
} from "#outer/runtime-packs/service"
import type { RuntimePackAdmittedInventory } from "#outer/runtime-packs/provision-admission"

export type RuntimePackConvergenceTrigger =
  | "computer-boot"
  | "composition-change"
  | "bundle-lifecycle"
  | "policy-change"
  | "attestation-change"
  | "revocation"
  | "operation-admission"
  | "repair"
  | "reconcile"

type RuntimePackConvergenceRequest = {
  readonly operationId: string
  readonly idempotencyKey: string
  readonly selectedComputerId: string
  readonly scopeKind: string
  readonly scopeId: string
  readonly inventory: RuntimePackAdmittedInventory
  readonly target: RuntimePackProvisionTarget
  readonly policy: RuntimePackPolicy
  readonly productPolicyRevisionId: string
  readonly hostPolicyRevisionId: string
  readonly allowedAmbientRoots: ReadonlyArray<string>
  readonly trigger: RuntimePackConvergenceTrigger
}

export type RuntimePackConvergenceOutcome = {
  readonly operationId: string
  readonly selectedComputerId: string
  readonly convergenceRevision: number
  readonly state: RuntimePackConvergenceState
  readonly resolutionSet: RuntimePackResolutionSet | null
  readonly failure: RuntimePackFailure | null
  readonly remediation: {
    readonly responsibleParty: "user" | "administrator" | "fleet-operator"
    readonly summary: string
    readonly instructions: string
    readonly documentationUrl?: string
  } | null
}

type RuntimePackConvergenceServiceApi = {
  readonly converge: (
    request: RuntimePackConvergenceRequest,
  ) => Effect.Effect<RuntimePackConvergenceOutcome, RuntimePackConvergenceError>
}

export class RuntimePackConvergenceService extends Context.Service<
  RuntimePackConvergenceService,
  RuntimePackConvergenceServiceApi
>()("@outer/distro/RuntimePackConvergenceService") {}

export class RuntimePackConvergenceError extends Data.TaggedError(
  "RuntimePackConvergenceError",
)<{
  readonly code: "invalid_request" | "storage_failed" | "internal"
  readonly message: string
  readonly cause?: unknown
}> {}

function convergenceError(
  code: RuntimePackConvergenceError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackConvergenceError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const canonicalJson = sharedCanonicalJson

function fingerprint(value: GatewayUnknownValue): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`
}

function failure(input: {
  readonly code: RuntimePackFailure["code"]
  readonly message: string
  readonly responsibleParty?: "user" | "administrator" | "fleet-operator" | null
  readonly retryable: boolean
}): RuntimePackFailure {
  return {
    code: input.code,
    message: input.message,
    responsibleParty: input.responsibleParty ?? null,
    retryable: input.retryable,
  }
}

type RuntimePackResolutionCandidate = Omit<
  RuntimePackResolution,
  "privateRealizationRef" | "entrypoints"
> & {
  readonly privateRealizationRef: string
  readonly entrypoints: ReadonlyArray<string>
}

function decodeResolution(candidate: RuntimePackResolutionCandidate) {
  return Schema.decodeUnknownEffect(RuntimePackResolutionSchema)(
    candidate,
  ).pipe(
    Effect.mapError((cause) =>
      convergenceError(
        "internal",
        "Runtime-pack member failed strict validation.",
        cause,
      ),
    ),
  )
}

function ambientFailure(error: RuntimePackAmbientWitnessError) {
  const code: RuntimePackFailure["code"] =
    error.code === "revoked"
      ? "revoked"
      : error.code === "unsafe" || error.code === "changed"
        ? "corrupt"
        : error.code === "incompatible"
          ? "target_gap"
          : "unavailable"
  return failure({
    code,
    message: error.message,
    retryable: error.code !== "revoked",
  })
}

function managedFailure(error: Pick<RuntimePackError, "code" | "message">) {
  const code: RuntimePackFailure["code"] =
    error.code === "unsupported_recipe"
      ? "unavailable"
      : error.code === "offline"
        ? "offline"
        : error.code === "quarantined"
          ? "revoked"
          : error.code === "integrity_failed" ||
              error.code === "invalid_document"
            ? "corrupt"
            : error.code === "unsupported_target" ||
                error.code === "incompatible"
              ? "target_gap"
              : "unavailable"
  return failure({
    code,
    message: error.message,
    retryable:
      error.code !== "unsupported_recipe" &&
      !["revoked", "target_gap"].includes(code),
  })
}

function acquisitionFailure(value: RuntimePackAcquisitionFailure | null) {
  return value === null ||
    value.code === "storage_failed" ||
    value.code === "interrupted"
    ? failure({
        code: "unavailable",
        message: value?.message ?? "Managed acquisition stopped.",
        retryable: true,
      })
    : managedFailure({ code: value.code, message: value.message })
}

function stateForFailure(
  value: RuntimePackFailure,
): RuntimePackConvergenceState {
  switch (value.code) {
    case "offline":
      return "offline"
    case "manual_install_required":
      return "manual_install_required"
    case "revoked":
      return "revoked"
    case "corrupt":
      return "corrupt"
    case "target_gap":
      return "incompatible"
    default:
      return "unavailable"
  }
}

function neededProvisionIds(inventory: RuntimePackAdmittedInventory) {
  const byId = new Map<
    string,
    RuntimePackAdmittedInventory["provisions"][number]
  >(inventory.provisions.map((provision) => [provision.packId, provision]))
  const required = inventory.requirements.map(({ packId }) => packId)
  const needed = new Set<string>(required)
  const addDependencies = (packId: string) => {
    for (const dependency of byId.get(packId)?.dependencies ?? []) {
      if (needed.has(dependency.packId)) continue
      needed.add(dependency.packId)
      addDependencies(dependency.packId)
    }
  }
  for (const packId of required) addDependencies(packId)
  return { byId, needed }
}

function requiredEntrypoints(
  packId: string,
  inventory: RuntimePackAdmittedInventory,
  needed: ReadonlySet<string>,
) {
  return [
    ...new Set([
      ...inventory.requirements
        .filter((requirement) => requirement.packId === packId)
        .map(({ entrypoint }) => entrypoint),
      ...inventory.provisions
        .filter((provision) => needed.has(provision.packId))
        .flatMap((provision) =>
          provision.dependencies
            .filter((dependency) => dependency.packId === packId)
            .flatMap(({ requiredEntrypoints }) => requiredEntrypoints),
        ),
    ]),
  ].sort()
}

function acquisitionPermitted(
  policy: RuntimePackPolicy,
  trigger: RuntimePackConvergenceTrigger,
) {
  return (
    policy.acquisition === "startup" ||
    trigger === "bundle-lifecycle" ||
    trigger === "operation-admission" ||
    trigger === "repair" ||
    trigger === "reconcile"
  )
}

export function runtimePackConvergenceServiceLayer(options?: {
  readonly now?: () => Date
}) {
  return Layer.effect(
    RuntimePackConvergenceService,
    Effect.gen(function* () {
      const repository = yield* RuntimePackRepository
      const managedStore = yield* RuntimePackService
      const ambientWitnesses = yield* RuntimePackAmbientWitnessService
      const acquisitions = yield* RuntimePackAcquisitionService
      const semaphore = yield* Semaphore.make(1)
      const now = options?.now ?? (() => new Date())

      const storage = <A>(
        effect: Effect.Effect<A, RuntimePackRepositoryError>,
        message: string,
      ) =>
        effect.pipe(
          Effect.mapError((cause) =>
            convergenceError("storage_failed", message, cause),
          ),
        )

      const failOutcome = (input: {
        readonly request: RuntimePackConvergenceRequest
        readonly convergenceRevision: number
        readonly value: RuntimePackFailure
        readonly remediation: RuntimePackConvergenceOutcome["remediation"]
        readonly state?: RuntimePackConvergenceState
      }) => {
        const state = input.state ?? stateForFailure(input.value)
        const updatedAt = now().toISOString()
        return storage(
          repository.setConvergenceState({
            operationId: input.request.operationId,
            state,
            failureJson: canonicalJson({
              failure: input.value,
              remediation: input.remediation,
            }),
            updatedAt,
          }),
          "Runtime-pack convergence failure could not be persisted.",
        ).pipe(
          Effect.as({
            operationId: input.request.operationId,
            selectedComputerId: input.request.selectedComputerId,
            convergenceRevision: input.convergenceRevision,
            state,
            resolutionSet: null,
            failure: input.value,
            remediation: input.remediation,
          } satisfies RuntimePackConvergenceOutcome),
        )
      }

      const recordRealization = (
        request: RuntimePackConvergenceRequest,
        realization: RuntimePackManagedRealization,
      ) =>
        storage(
          repository.recordManagedRealization({
            selectedComputerId: request.selectedComputerId,
            packId: realization.packId,
            provisionFingerprint: realization.provisionFingerprint,
            targetKey: runtimePackTargetKey(realization.target),
            generationFingerprint: realization.generationFingerprint,
            treeFingerprint: realization.treeFingerprint,
            entrypointsFingerprint: realization.entrypointsFingerprint,
            release: realization.release,
            recordedAt: now().toISOString(),
          }),
          "Runtime-pack managed realization could not be recorded.",
        )

      const acquiringOutcome = (input: {
        readonly request: RuntimePackConvergenceRequest
        readonly convergenceRevision: number
        readonly packId: string
      }) => {
        const updatedAt = now().toISOString()
        return storage(
          repository.setConvergenceState({
            operationId: input.request.operationId,
            state: "acquiring",
            failureJson: null,
            updatedAt,
          }),
          "Runtime-pack acquisition state could not be persisted.",
        ).pipe(
          Effect.as({
            operationId: input.request.operationId,
            selectedComputerId: input.request.selectedComputerId,
            convergenceRevision: input.convergenceRevision,
            state: "acquiring",
            resolutionSet: null,
            failure: null,
            remediation: null,
          } satisfies RuntimePackConvergenceOutcome),
        )
      }

      const convergeUnlocked = (request: RuntimePackConvergenceRequest) =>
        Effect.gen(function* () {
          if (request.inventory.requirements.length === 0) {
            return yield* Effect.fail(
              convergenceError(
                "invalid_request",
                "Runtime-pack convergence request is empty or incoherent.",
              ),
            )
          }
          const startedAt = now().toISOString()
          const begin = yield* storage(
            repository.beginConvergence({
              operationId: request.operationId,
              selectedComputerId: request.selectedComputerId,
              idempotencyKey: request.idempotencyKey,
              scopeKind: request.scopeKind,
              scopeId: request.scopeId,
              compositionFingerprint: request.inventory.compositionFingerprint,
              productPolicyRevisionId: request.productPolicyRevisionId,
              hostPolicyRevisionId: request.hostPolicyRevisionId,
              targetKey: runtimePackTargetKey(request.target),
              createdAt: startedAt,
            }),
            "Runtime-pack convergence could not begin.",
          )
          const operation = yield* storage(
            repository.loadConvergence(request.operationId),
            "Runtime-pack convergence operation could not be loaded.",
          )
          if (
            begin === "replayed" &&
            operation.state === "available" &&
            operation.resolutionSetFingerprint
          ) {
            const resolutionSet = yield* storage(
              repository.loadResolutionSet(operation.resolutionSetFingerprint),
              "Committed runtime-pack resolution set could not be replayed.",
            )
            return {
              operationId: request.operationId,
              selectedComputerId: request.selectedComputerId,
              convergenceRevision: operation.convergenceRevision,
              state: "available",
              resolutionSet,
              failure: null,
              remediation: null,
            } satisfies RuntimePackConvergenceOutcome
          }
          if (
            begin === "replayed" &&
            operation.state !== "acquisition_required" &&
            operation.state !== "acquiring"
          ) {
            const replay = yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                state: RuntimePackConvergenceStateSchema,
                outcome: Schema.fromJsonString(
                  Schema.Struct({
                    failure: RuntimePackFailureSchema,
                    remediation: Schema.NullOr(
                      RuntimePackManualRemediationSchema,
                    ),
                  }),
                ),
              }),
              { onExcessProperty: "error" },
            )({ state: operation.state, outcome: operation.failureJson }).pipe(
              Effect.mapError((cause) =>
                convergenceError(
                  "storage_failed",
                  "Committed runtime-pack refusal could not be replayed.",
                  cause,
                ),
              ),
            )
            return {
              operationId: request.operationId,
              selectedComputerId: request.selectedComputerId,
              convergenceRevision: operation.convergenceRevision,
              state: replay.state,
              resolutionSet: null,
              ...replay.outcome,
            } satisfies RuntimePackConvergenceOutcome
          }

          const { byId, needed } = neededProvisionIds(request.inventory)
          const order = request.inventory.dependencyOrder.filter((packId) =>
            needed.has(packId),
          )
          const resolutions = new Map<string, RuntimePackResolution>()
          for (const packId of order) {
            const provision = byId.get(packId)
            if (!provision) {
              return yield* failOutcome({
                request,
                convergenceRevision: operation.convergenceRevision,
                value: failure({
                  code: "missing_dependency",
                  message: `Runtime-pack dependency ${packId} is missing.`,
                  retryable: false,
                }),
                remediation: null,
              })
            }
            const entrypoints = requiredEntrypoints(
              packId,
              request.inventory,
              needed,
            )
            const dependencyMembers = provision.dependencies.map((dependency) =>
              resolutions.get(dependency.packId),
            )
            if (dependencyMembers.some((member) => !member)) {
              return yield* failOutcome({
                request,
                convergenceRevision: operation.convergenceRevision,
                value: failure({
                  code: "missing_dependency",
                  message: `Runtime-pack ${packId} has an unresolved dependency.`,
                  retryable: false,
                }),
                remediation: null,
              })
            }
            const dependencyFingerprint = fingerprint(
              dependencyMembers.map((member) => ({
                packId: member!.packId,
                provisionFingerprint: member!.provisionFingerprint,
                privateRealizationRef: member!.privateRealizationRef,
                witnessFingerprint: member!.witnessFingerprint,
              })),
            )
            let resolved: RuntimePackResolution | null = null
            let lastFailure: RuntimePackFailure | null = null
            let lastFailureState: RuntimePackConvergenceState | undefined
            let witnessNotSaved = false
            const compatibleManagedTarget = provision.managedTargets.find(
              (candidate) =>
                candidate.target.platform === request.target.platform &&
                candidate.target.architecture === request.target.architecture &&
                candidate.target.compatibilityTier ===
                  request.target.compatibilityTier,
            )
            let acquiring = false
            for (const mode of request.policy.modeOrder) {
              if (mode === "ambient" && provision.ambientWitnesses.length > 0) {
                const ambient = yield* Effect.match(
                  ambientWitnesses.witness({
                    selectedComputerId: request.selectedComputerId,
                    provision,
                    allowedRoots: request.allowedAmbientRoots,
                  }),
                  {
                    onFailure: (error) => ({ error }) as const,
                    onSuccess: (value) => ({ value }) as const,
                  },
                )
                if ("value" in ambient) {
                  if (
                    entrypoints.some(
                      (entrypoint) =>
                        !ambient.value.entrypoints.includes(entrypoint),
                    )
                  ) {
                    lastFailure = failure({
                      code: "unavailable",
                      message: `Ambient witness for ${packId} lacks a required entrypoint.`,
                      retryable: true,
                    })
                  } else {
                    resolved = yield* decodeResolution({
                      packId: provision.packId,
                      version: provision.version,
                      provisionFingerprint: provision.provisionFingerprint,
                      mode: "ambient",
                      privateRealizationRef:
                        ambient.value.privateRealizationRef,
                      witnessFingerprint: ambient.value.witnessFingerprint,
                      dependencyFingerprint,
                      entrypoints,
                    })
                    break
                  }
                } else if (ambient.error.code === "storage_failed") {
                  witnessNotSaved = true
                  lastFailure = failure({
                    code: "unavailable",
                    message: `Outer found ${packId} on this computer but could not record its check of it: ${ambient.error.message}`,
                    retryable: true,
                  })
                  lastFailureState = undefined
                } else {
                  if (!lastFailure || ambient.error.code !== "missing") {
                    lastFailure = ambientFailure(ambient.error)
                    lastFailureState =
                      ambient.error.code === "unwitnessable"
                        ? "unwitnessable"
                        : undefined
                  }
                }
              }
              if (mode === "managed" && provision.managedTargets.length > 0) {
                lastFailureState = undefined
                const managedTarget = compatibleManagedTarget
                if (!managedTarget) {
                  lastFailure = failure({
                    code: "unavailable",
                    message: `Managed realization for ${packId} has no compatible target.`,
                    retryable: false,
                  })
                  continue
                }
                const installed = yield* Effect.match(
                  managedStore.inspectManaged({
                    provision,
                    target: request.target,
                  }),
                  {
                    onFailure: (error) => ({ error }) as const,
                    onSuccess: (value) => ({ value }) as const,
                  },
                )
                if ("value" in installed && installed.value) {
                  if (
                    entrypoints.some(
                      (entrypoint) =>
                        !installed.value!.entrypoints.some(
                          ({ name }) => name === entrypoint,
                        ),
                    )
                  ) {
                    lastFailure = failure({
                      code: "unavailable",
                      message: `Managed realization for ${packId} lacks a required entrypoint.`,
                      retryable: false,
                    })
                  } else {
                    yield* recordRealization(request, installed.value)
                    resolved = yield* decodeResolution({
                      packId: provision.packId,
                      version: provision.version,
                      provisionFingerprint: provision.provisionFingerprint,
                      mode: "managed",
                      privateRealizationRef:
                        installed.value.privateRealizationRef,
                      witnessFingerprint: installed.value.generationFingerprint,
                      dependencyFingerprint,
                      entrypoints,
                    })
                    break
                  }
                } else if ("error" in installed) {
                  lastFailure = managedFailure(installed.error)
                }
                const key = { packId: provision.packId, target: request.target }
                const bundled =
                  managedTarget.source.kind === "bundled-runtime-executable"
                const acquirable =
                  bundled ||
                  acquisitionPermitted(request.policy, request.trigger)
                const settlement =
                  acquirable && request.trigger !== "repair"
                    ? yield* runtimePackAcquisitionSettlement
                    : Option.none()
                const settled = Option.isSome(settlement)
                  ? settlement.value.settled(key)
                  : null
                if (settled?.state === "failed") {
                  lastFailure = acquisitionFailure(settled.failure)
                  continue
                }
                if (Option.isSome(settlement) && settled === null) {
                  const ticket = yield* acquisitions.acquire({
                    ...key,
                    selectedComputerId: request.selectedComputerId,
                    provision,
                    policy: request.policy,
                    trigger: "convergence",
                  })
                  yield* settlement.value.started({ ...key, ...ticket })
                  acquiring = true
                  break
                }
                if (yield* acquisitions.acquiring(key)) {
                  acquiring = true
                  break
                }
                if (acquirable) {
                  yield* storage(
                    repository.setConvergenceState({
                      operationId: request.operationId,
                      state: "acquiring",
                      updatedAt: now().toISOString(),
                    }),
                    "Runtime-pack acquisition state could not be persisted.",
                  )
                  const realized = yield* Effect.match(
                    request.trigger === "repair"
                      ? managedStore.repairManaged({
                          provision,
                          target: request.target,
                          policy: request.policy,
                        })
                      : managedStore.realizeManaged({
                          provision,
                          target: request.target,
                          policy: request.policy,
                        }),
                    {
                      onFailure: (error) => ({ error }) as const,
                      onSuccess: (value) => ({ value }) as const,
                    },
                  )
                  if ("value" in realized) {
                    yield* recordRealization(request, realized.value)
                    yield* collectSupersededRuntimePackGenerations({
                      store: managedStore,
                      repository,
                      selectedComputerId: request.selectedComputerId,
                      packId: realized.value.packId,
                      target: realized.value.target,
                    })
                    resolved = yield* decodeResolution({
                      packId: provision.packId,
                      version: provision.version,
                      provisionFingerprint: provision.provisionFingerprint,
                      mode: "managed",
                      privateRealizationRef:
                        realized.value.privateRealizationRef,
                      witnessFingerprint: realized.value.generationFingerprint,
                      dependencyFingerprint,
                      entrypoints,
                    })
                    break
                  }
                  lastFailure = managedFailure(realized.error)
                } else {
                  lastFailure = failure({
                    code: "unavailable",
                    message: `Managed acquisition of ${packId} is deferred until activation.`,
                    retryable: true,
                  })
                }
              }
            }
            if (!resolved && acquiring) {
              return yield* acquiringOutcome({
                request,
                convergenceRevision: operation.convergenceRevision,
                packId,
              })
            }
            if (!resolved) {
              let remediation: RuntimePackConvergenceOutcome["remediation"] =
                null
              if (
                provision.manualRemediation &&
                !witnessNotSaved &&
                (!compatibleManagedTarget ||
                  !request.policy.modeOrder.includes("managed"))
              ) {
                remediation = yield* Effect.suspend(() =>
                  sanitizeRuntimePackManualRemediation(
                    provision.manualRemediation!,
                  ),
                ).pipe(
                  Effect.mapError((cause) =>
                    convergenceError(
                      "invalid_request",
                      `Provision ${packId} has unsafe remediation.`,
                      cause,
                    ),
                  ),
                )
              }
              const value = remediation
                ? failure({
                    code: "manual_install_required",
                    message: lastFailure
                      ? `Runtime pack ${packId} requires manual installation: ${lastFailure.message}`
                      : `Runtime pack ${packId} requires manual installation.`,
                    responsibleParty: remediation.responsibleParty,
                    retryable: true,
                  })
                : (lastFailure ??
                  failure({
                    code: "unavailable",
                    message: `Runtime pack ${packId} is unavailable.`,
                    retryable: true,
                  }))
              return yield* failOutcome({
                request,
                convergenceRevision: operation.convergenceRevision,
                value,
                remediation,
                state: remediation ? undefined : lastFailureState,
              })
            }
            resolutions.set(packId, resolved)
          }
          const orderedResolutions = yield* Effect.forEach(order, (packId) => {
            const resolution = resolutions.get(packId)
            return resolution
              ? Effect.succeed(resolution)
              : Effect.fail(
                  convergenceError(
                    "internal",
                    "Runtime-pack convergence produced a partial resolution set.",
                  ),
                )
          })
          const resolutionSetFingerprint = runtimePackResolutionSetFingerprint({
            selectedComputerId: request.selectedComputerId,
            compositionFingerprint: request.inventory.compositionFingerprint,
            policyId: request.policy.policyId,
            policyRevision: request.policy.policyRevision,
            convergenceRevision: operation.convergenceRevision,
            resolutions: orderedResolutions,
          })
          const resolutionSet = yield* Schema.decodeUnknownEffect(
            RuntimePackResolutionSetSchema,
            { onExcessProperty: "error" },
          )({
            schemaVersion: RUNTIME_PACK_RESOLUTION_SET_SCHEMA_VERSION,
            selectedComputerId: request.selectedComputerId,
            compositionFingerprint: request.inventory.compositionFingerprint,
            policyId: request.policy.policyId,
            policyRevision: request.policy.policyRevision,
            convergenceRevision: operation.convergenceRevision,
            resolutions: orderedResolutions,
            resolutionSetFingerprint,
          }).pipe(
            Effect.mapError((cause) =>
              convergenceError(
                "internal",
                "Runtime-pack resolution set failed strict validation.",
                cause,
              ),
            ),
          )
          yield* storage(
            repository.commitResolutionSet({
              operationId: request.operationId,
              resolutionSetId: `resolution:${resolutionSetFingerprint}`,
              productPolicyRevisionId: request.productPolicyRevisionId,
              hostPolicyRevisionId: request.hostPolicyRevisionId,
              resolutionSet,
              createdAt: now().toISOString(),
            }),
            "Runtime-pack resolution set could not be committed.",
          )
          return {
            operationId: request.operationId,
            selectedComputerId: request.selectedComputerId,
            convergenceRevision: operation.convergenceRevision,
            state: "available",
            resolutionSet,
            failure: null,
            remediation: null,
          } satisfies RuntimePackConvergenceOutcome
        })

      return RuntimePackConvergenceService.of({
        converge: (request) =>
          Semaphore.withPermit(semaphore, convergeUnlocked(request)),
      })
    }),
  )
}
