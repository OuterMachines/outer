import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  canonicalJson as sharedCanonicalJson,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import {
  RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
  RuntimePackContractError,
  canonicalRuntimePackProvision,
  decodeAdmittedRuntimePackProvision,
  runtimePackProvisionFingerprint,
  runtimePackVersionSatisfies,
  validateRuntimePackProvision,
  validateRuntimePackProvisionSet,
  type AdmittedRuntimePackProvision,
  type RuntimePackPolicy,
  type RuntimePackProvision,
  type RuntimePackProvisionTarget,
  type RuntimePackRequirement,
} from "@outer/services/runtime-executable"
import { Data, Effect, Predicate, Schema } from "effect"

export type RuntimePackProvisionSource = {
  readonly sourceKind:
    | "prepared-bundle"
    | "product"
    | "machine-local"
    | "release-server"
  readonly sourceId: string
  readonly providerId: string
  readonly artifactFingerprint: `sha256:${string}`
  readonly provision: unknown
}

const RuntimePackProvisionSourceSchema = Schema.Struct({
  sourceKind: Schema.Literals([
    "prepared-bundle",
    "product",
    "machine-local",
    "release-server",
  ]),
  sourceId: Schema.Trim.check(Schema.isMinLength(1)),
  providerId: Schema.Trim.check(Schema.isMinLength(1)),
  artifactFingerprint: Schema.TemplateLiteral([
    "sha256:",
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  ]),
  provision: Schema.Unknown,
})

type RuntimePackAdmissionInput = {
  readonly compositionFingerprint: `sha256:${string}`
  readonly sources: ReadonlyArray<RuntimePackProvisionSource>
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly target: RuntimePackProvisionTarget
  readonly policy: RuntimePackPolicy
}

export type RuntimePackAdmittedInventory = {
  readonly compositionFingerprint: `sha256:${string}`
  readonly inventoryFingerprint: `sha256:${string}`
  readonly provisions: ReadonlyArray<AdmittedRuntimePackProvision>
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
  readonly dependencyOrder: ReadonlyArray<string>
}

export class RuntimePackAdmissionError extends Data.TaggedError(
  "RuntimePackAdmissionError",
)<{
  readonly code:
    | "invalid_provision"
    | "artifact_mismatch"
    | "collision"
    | "missing_dependency"
    | "dependency_cycle"
    | "target_gap"
    | "version_incoherent"
    | "entrypoint_missing"
    | "revoked"
  readonly message: string
  readonly missingPackId?: string
  readonly outOfRange?: RuntimePackOutOfRange
  readonly cause?: unknown
}> {}

export type RuntimePackOutOfRange = {
  readonly packId: string
  readonly versionRange: string
  readonly heldVersion: string
  readonly heldFrom: RuntimePackProvisionSource["sourceKind"]
  readonly heldSourceId: string
}

function failure(
  code: RuntimePackAdmissionError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackAdmissionError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function sha256(value: CanonicalJsonInput): `sha256:${string}` {
  return `sha256:${createHash("sha256")
    .update(sharedCanonicalJson(value))
    .digest("hex")}`
}

function targetKey(target: RuntimePackProvisionTarget) {
  return `${target.platform}/${target.architecture}/${target.compatibilityTier}`
}

function entrypointNames(provision: RuntimePackProvision) {
  return new Set<string>([
    ...provision.managedTargets.flatMap(({ entrypoints }) =>
      entrypoints.map(({ name }) => name),
    ),
    ...provision.ambientWitnesses.flatMap(
      ({ requiredEntrypoints }) => requiredEntrypoints,
    ),
  ])
}

function supportsTarget(
  provision: RuntimePackProvision,
  target: RuntimePackProvisionTarget,
) {
  return (
    provision.ambientWitnesses.length > 0 ||
    provision.managedTargets.some(
      (candidate) => targetKey(candidate.target) === targetKey(target),
    )
  )
}

const admitProvisionSource = (sourceValue: unknown) =>
  Schema.decodeUnknownEffect(RuntimePackProvisionSourceSchema, {
    onExcessProperty: "error",
  })(sourceValue).pipe(
    Effect.mapError((cause) =>
      failure(
        "artifact_mismatch",
        "Runtime-pack provision source identity is malformed.",
        cause,
      ),
    ),
    Effect.flatMap((source) =>
      validateRuntimePackProvision(source.provision).pipe(
        Effect.mapError((cause) =>
          failure(
            "invalid_provision",
            `Runtime-pack provision from ${source.sourceId} is malformed.`,
            cause,
          ),
        ),
        Effect.flatMap((provision) =>
          provision.provider.providerId === source.providerId
            ? Effect.succeed({ ...source, provision })
            : Effect.fail(
                failure(
                  "artifact_mismatch",
                  `Provision ${provision.packId} is not owned by source ${source.sourceId}.`,
                ),
              ),
        ),
      ),
    ),
  )

const admittedProvisionSources = new WeakMap<
  object,
  Effect.Success<ReturnType<typeof admitProvisionSource>>
>()

export function canonicalRuntimePackProvisionSources(
  sources: ReadonlyArray<unknown>,
) {
  return Effect.forEach(sources, (sourceValue) => {
    if (!Predicate.isObject(sourceValue))
      return admitProvisionSource(sourceValue)
    const known = admittedProvisionSources.get(sourceValue)
    return known === undefined
      ? admitProvisionSource(sourceValue).pipe(
          Effect.tap((admitted) =>
            Effect.sync(() =>
              admittedProvisionSources.set(sourceValue, admitted),
            ),
          ),
        )
      : Effect.succeed(known)
  }).pipe(
    Effect.map((validated) =>
      validated.toSorted((left, right) => {
        const sourceOrder =
          compareCanonicalText(left.sourceKind, right.sourceKind) ||
          compareCanonicalText(left.sourceId, right.sourceId) ||
          compareCanonicalText(left.providerId, right.providerId) ||
          compareCanonicalText(
            left.artifactFingerprint,
            right.artifactFingerprint,
          )
        return (
          sourceOrder ||
          compareCanonicalText(
            runtimePackProvisionFingerprint(left.provision),
            runtimePackProvisionFingerprint(right.provision),
          )
        )
      }),
    ),
  )
}

function topologicalOrder(provisions: ReadonlyArray<RuntimePackProvision>) {
  const byId = new Map<string, RuntimePackProvision>(
    provisions.map((provision) => [provision.packId, provision]),
  )
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const result: string[] = []
  const visit = (packId: string): boolean => {
    if (visiting.has(packId)) return false
    if (visited.has(packId)) return true
    visiting.add(packId)
    for (const dependency of byId.get(packId)?.dependencies ?? []) {
      if (!byId.has(dependency.packId) || !visit(dependency.packId))
        return false
    }
    visiting.delete(packId)
    visited.add(packId)
    result.push(packId)
    return true
  }
  return provisions.every(({ packId }) => visit(packId)) ? result : null
}

export function admitRuntimePackProvisions(input: RuntimePackAdmissionInput) {
  return Effect.gen(function* () {
    const decodedSources = (yield* canonicalRuntimePackProvisionSources(
      input.sources,
    )).map((source) => ({ provision: source.provision, source }))
    const decoded = decodedSources.map(({ provision }) => provision)
    const sourceByPackId = new Map(
      decodedSources.map(({ provision, source }) => [provision.packId, source]),
    )

    const distinct = yield* validateRuntimePackProvisionSet(decoded).pipe(
      Effect.mapError((cause) =>
        failure(
          cause instanceof RuntimePackContractError &&
            cause.code === "dependency_cycle"
            ? "dependency_cycle"
            : "collision",
          cause.message,
          cause,
        ),
      ),
    )
    const byId = new Map<string, RuntimePackProvision>(
      distinct.map((provision) => [provision.packId, provision]),
    )

    for (const provision of distinct) {
      if (provision.revoked) {
        return yield* Effect.fail(
          failure("revoked", `Provision ${provision.packId} is revoked.`),
        )
      }
      for (const dependency of provision.dependencies) {
        const target = byId.get(dependency.packId)
        if (!target) {
          return yield* Effect.fail(
            new RuntimePackAdmissionError({
              code: "missing_dependency",
              message: `Provision ${provision.packId} requires missing ${dependency.packId}.`,
              missingPackId: dependency.packId,
            }),
          )
        }
        if (
          !runtimePackVersionSatisfies(target.version, dependency.versionRange)
        ) {
          return yield* Effect.fail(
            failure(
              "version_incoherent",
              `Provision ${provision.packId} requires ${dependency.packId}@${dependency.versionRange}.`,
            ),
          )
        }
        const available = entrypointNames(target)
        const owned = entrypointNames(provision)
        if (
          dependency.requiredEntrypoints.some((entrypoint) =>
            owned.has(entrypoint),
          )
        ) {
          return yield* Effect.fail(
            failure(
              "collision",
              `Provision ${provision.packId} cannot privately embed entrypoints owned by dependency ${dependency.packId}.`,
            ),
          )
        }
        if (
          dependency.requiredEntrypoints.some(
            (entrypoint) => !available.has(entrypoint),
          )
        ) {
          return yield* Effect.fail(
            failure(
              "entrypoint_missing",
              `Provision ${dependency.packId} lacks a required dependency entrypoint.`,
            ),
          )
        }
      }
    }

    for (const requirement of input.requirements) {
      const provision = byId.get(requirement.packId)
      if (!provision) {
        return yield* Effect.fail(
          new RuntimePackAdmissionError({
            code: "missing_dependency",
            message: `Consumer requires missing provision ${requirement.packId}.`,
            missingPackId: requirement.packId,
          }),
        )
      }
      if (
        !runtimePackVersionSatisfies(
          provision.version,
          requirement.versionRange,
        )
      ) {
        const held = sourceByPackId.get(provision.packId)
        return yield* Effect.fail(
          new RuntimePackAdmissionError({
            code: "version_incoherent",
            message: `Consumer requirement ${requirement.packId}@${requirement.versionRange} is unsatisfied: this computer holds ${provision.version}.`,
            ...(held === undefined
              ? {}
              : {
                  outOfRange: {
                    packId: requirement.packId,
                    versionRange: requirement.versionRange,
                    heldVersion: provision.version,
                    heldFrom: held.sourceKind,
                    heldSourceId: held.sourceId,
                  },
                }),
          }),
        )
      }
      if (!entrypointNames(provision).has(requirement.entrypoint)) {
        return yield* Effect.fail(
          failure(
            "entrypoint_missing",
            `Consumer requirement ${requirement.packId}:${requirement.entrypoint} is unsatisfied.`,
          ),
        )
      }
    }

    const closure = new Set(input.requirements.map(({ packId }) => packId))
    const pending = [...closure]
    while (pending.length > 0) {
      const packId = pending.pop()!
      for (const dependency of byId.get(packId)?.dependencies ?? []) {
        if (closure.has(dependency.packId)) continue
        closure.add(dependency.packId)
        pending.push(dependency.packId)
      }
    }
    for (const provision of distinct) {
      if (
        closure.has(provision.packId) &&
        !supportsTarget(provision, input.target)
      ) {
        return yield* Effect.fail(
          failure(
            "target_gap",
            `Provision ${provision.packId} has no supply for ${targetKey(input.target)}.`,
          ),
        )
      }
    }

    const dependencyOrder = topologicalOrder(distinct)
    if (!dependencyOrder) {
      return yield* Effect.fail(
        failure("dependency_cycle", "Runtime-pack dependency graph is cyclic."),
      )
    }
    const admitted: ReadonlyArray<AdmittedRuntimePackProvision> =
      yield* Effect.forEach(distinct, (provision) =>
        decodeAdmittedRuntimePackProvision({
          ...canonicalRuntimePackProvision(provision),
          schemaVersion: RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
          providerArtifactFingerprint: sourceByPackId.get(provision.packId)
            ?.artifactFingerprint,
          provisionFingerprint: runtimePackProvisionFingerprint(provision),
          admittedCompositionFingerprint: input.compositionFingerprint,
        }).pipe(
          Effect.mapError((cause) =>
            failure(
              "invalid_provision",
              `Admitted provision ${provision.packId} is malformed.`,
              cause,
            ),
          ),
        ),
      )
    const requirements = [...input.requirements].sort(
      (left, right) =>
        compareCanonicalText(left.packId, right.packId) ||
        compareCanonicalText(left.entrypoint, right.entrypoint),
    )
    return {
      compositionFingerprint: input.compositionFingerprint,
      inventoryFingerprint: sha256({
        compositionFingerprint: input.compositionFingerprint,
        policy: input.policy,
        target: input.target,
        provisions: admitted.map(
          ({ packId, provisionFingerprint, provider, version }) => ({
            packId,
            provisionFingerprint,
            provider,
            version,
          }),
        ),
        requirements,
        dependencyOrder,
      }),
      provisions: admitted,
      requirements,
      dependencyOrder,
    } satisfies RuntimePackAdmittedInventory
  })
}
