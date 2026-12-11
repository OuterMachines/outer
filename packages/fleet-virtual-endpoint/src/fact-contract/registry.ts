import { Effect, Schema } from "effect"
import {
  type FactStorageClassStamp,
  FactContractError,
  FVE_FACT_FAMILY_REGISTRY_VERSION,
  type RegisteredFactFamily,
  type RegisteredFactFamilyRegistry,
  RegisteredFactFamilyRegistrySchema,
  type RegisteredFactKind,
} from "#fleet/fact-contract/schemas"

const computerLocalOperationalAuthority = {
  kind: "computer_local_operational_authority",
} as const

export const REGISTERED_FACT_FAMILIES = Object.freeze({
  schemaVersion: FVE_FACT_FAMILY_REGISTRY_VERSION,
  families: Object.freeze([
    {
      recordKind: "task_place",
      storageClass: computerLocalOperationalAuthority,
    },
  ]),
} as const satisfies RegisteredFactFamilyRegistry)

function storageClassesMatch(
  left: FactStorageClassStamp,
  right: FactStorageClassStamp,
): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === "signed_fact" && right.kind === "signed_fact") {
    return left.scope === right.scope
  }
  if (
    left.kind === "content_addressed_blob" &&
    right.kind === "content_addressed_blob"
  ) {
    return left.scope === right.scope
  }
  return true
}

function registryMatchesFrozenContract(
  registry: RegisteredFactFamilyRegistry,
): boolean {
  return (
    registry.families.length === REGISTERED_FACT_FAMILIES.families.length &&
    registry.families.every((family, index) => {
      const expected = REGISTERED_FACT_FAMILIES.families[index]
      return (
        expected !== undefined &&
        family.recordKind === expected.recordKind &&
        storageClassesMatch(family.storageClass, expected.storageClass)
      )
    })
  )
}

export const decodeRegisteredFactFamilyRegistry = (input: unknown) =>
  Schema.decodeUnknownEffect(RegisteredFactFamilyRegistrySchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.filterOrFail(
      registryMatchesFrozenContract,
      () =>
        new FactContractError({
          code: "invalid_fact_family_registry",
          message:
            "The registered fact-family registry does not match the frozen record-kind and storage-class roster.",
        }),
    ),
    Effect.mapError((cause) =>
      cause instanceof FactContractError
        ? cause
        : new FactContractError({
            code: "invalid_fact_family_registry",
            message: "The registered fact-family registry is invalid.",
            cause,
          }),
    ),
  )

export function registeredFactFamily(
  recordKind: string,
): Effect.Effect<RegisteredFactFamily, FactContractError> {
  const family = REGISTERED_FACT_FAMILIES.families.find(
    (candidate) => candidate.recordKind === recordKind,
  )
  return family === undefined
    ? Effect.fail(
        new FactContractError({
          code: "unregistered_fact_kind",
          message: `Fact kind "${recordKind}" is not registered.`,
          recordKind,
        }),
      )
    : Effect.succeed(family)
}

export function requireFactStorageClass(input: {
  readonly recordKind: RegisteredFactKind
  readonly storageClass: FactStorageClassStamp
}): Effect.Effect<RegisteredFactFamily, FactContractError> {
  return registeredFactFamily(input.recordKind).pipe(
    Effect.flatMap((family) =>
      storageClassesMatch(family.storageClass, input.storageClass)
        ? Effect.succeed(family)
        : Effect.fail(
            new FactContractError({
              code: "storage_class_mismatch",
              message: `Fact kind "${input.recordKind}" does not declare the requested storage class.`,
              recordKind: input.recordKind,
            }),
          ),
    ),
  )
}
