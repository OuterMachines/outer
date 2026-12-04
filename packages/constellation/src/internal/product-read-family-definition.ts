import { Effect, Option, Predicate, Schema } from "effect"

import {
  type ProductReadFamilyCanonicalKeyCodec,
  type ProductReadFamilyCatalog,
  ProductReadFamilyCatalogTypeId,
  type ProductReadFamilyContextFreeCodec,
  type ProductReadFamilyDependency,
  type ProductReadFamilyDependencyConstructor,
  ProductReadFamilyDependencyIndexIdSchema,
  ProductReadFamilyDependencyTypeId,
  type ProductReadFamilyDefinition,
  type ProductReadFamilyDefinitionConstructor,
  ProductReadFamilyDefinitionIdSchema,
  ProductReadFamilyDefinitionTypeId,
  type ProductReadFamilyIndexedDependency,
  type ProductReadFamilyResourceDefinition,
  type ProductReadFamilySameKeyDependency,
} from "#contracts/product-read-family"
import { inspectResourceDefinition } from "#internal/resource-definition"

type ProductReadFamilyDecodedKey = ProductReadFamilyDefinition["key"]["Type"]
type ProductReadFamilyDecodedValue =
  ProductReadFamilyDefinition["value"]["Type"]

interface OpaqueSourcePublication {
  readonly definition: ProductReadFamilyResourceDefinition
  readonly canonicalKey: string
  readonly value: ProductReadFamilyDecodedValue
}

interface OpaqueContribution {
  readonly key: ProductReadFamilyDecodedKey
  readonly value: ProductReadFamilyDecodedValue
}

interface OpaqueDerivedInput {
  readonly key: ProductReadFamilyDecodedKey
  readonly dependencies: ReadonlyArray<ProductReadFamilyDecodedValue>
}

type OpaqueNormalize = (
  publication: OpaqueSourcePublication,
) => ReadonlyArray<OpaqueContribution>
type OpaqueDerive = (input: OpaqueDerivedInput) => ProductReadFamilyDecodedValue

interface InitialProductReadFamilyContribution {
  readonly family: ProductReadFamilyDefinition
  readonly encodedKey: string
  readonly value: ProductReadFamilyDecodedValue
}

interface ProductReadFamilyDefinitionInspection {
  readonly normalize: OpaqueNormalize | undefined
  readonly derive: OpaqueDerive | undefined
}

class ProductReadFamilyDefinitionImplementation {
  readonly [ProductReadFamilyDefinitionTypeId]: typeof ProductReadFamilyDefinitionTypeId =
    ProductReadFamilyDefinitionTypeId

  constructor(
    readonly id: ProductReadFamilyDefinition["id"],
    readonly key: ProductReadFamilyCanonicalKeyCodec,
    readonly value: ProductReadFamilyContextFreeCodec,
    readonly sources: ReadonlyArray<ProductReadFamilyResourceDefinition>,
    readonly dependencies: ReadonlyArray<ProductReadFamilyDependency>,
    readonly cardinalityLimit: number,
    readonly maximumOutputsPerPublication: number,
    readonly initial: ProductReadFamilyDefinition["initial"],
    readonly kind: "source" | "derived",
    readonly inspection: ProductReadFamilyDefinitionInspection,
  ) {}
}

class ProductReadFamilyCatalogImplementation implements ProductReadFamilyCatalog {
  readonly [ProductReadFamilyCatalogTypeId]: typeof ProductReadFamilyCatalogTypeId =
    ProductReadFamilyCatalogTypeId

  constructor(
    readonly definitions: ReadonlyArray<ProductReadFamilyDefinition>,
  ) {}
}

class SameKeyDependencyImplementation<
  Family extends ProductReadFamilyDefinition,
> implements ProductReadFamilySameKeyDependency<Family> {
  readonly [ProductReadFamilyDependencyTypeId]: typeof ProductReadFamilyDependencyTypeId =
    ProductReadFamilyDependencyTypeId
  readonly kind = "same-key"

  constructor(readonly family: Family) {}
}

class IndexedDependencyImplementation<
  Family extends ProductReadFamilyDefinition,
  TargetKey extends ProductReadFamilyCanonicalKeyCodec,
> implements ProductReadFamilyIndexedDependency<Family, TargetKey> {
  readonly [ProductReadFamilyDependencyTypeId]: typeof ProductReadFamilyDependencyTypeId =
    ProductReadFamilyDependencyTypeId
  readonly kind = "indexed"

  constructor(
    readonly id: ProductReadFamilyIndexedDependency["id"],
    readonly family: Family,
    readonly targetKey: TargetKey,
    readonly maximumTargetsPerSource: number,
    readonly maximumSourcesPerTarget: number,
    readonly targetKeys: ProductReadFamilyIndexedDependency<
      Family,
      TargetKey
    >["targetKeys"],
  ) {}
}

type RuntimeAuthorInput = {
  readonly id: unknown
  readonly key: ProductReadFamilyCanonicalKeyCodec
  readonly value: ProductReadFamilyContextFreeCodec
  readonly sources: ReadonlyArray<ProductReadFamilyResourceDefinition>
  readonly dependencies: ReadonlyArray<ProductReadFamilyDependency>
  readonly cardinalityLimit: number
  readonly maximumOutputsPerPublication: number
  readonly initial: ReadonlyArray<OpaqueContribution>
} & (
  | { readonly kind: "source"; readonly normalize: OpaqueNormalize }
  | { readonly kind: "derived"; readonly derive: OpaqueDerive }
)

interface ProductReadFamilyCatalogAuthorInput {
  readonly definitions: ReadonlyArray<ProductReadFamilyDefinition>
}

type ExactKeyOwner =
  | RuntimeAuthorInput
  | ProductReadFamilyCatalogAuthorInput
  | Parameters<ProductReadFamilyDependencyConstructor["sameKey"]>[0]
  | Parameters<ProductReadFamilyDependencyConstructor["indexed"]>[0]

const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const MaximumTargetsPerSourceSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(32),
)

const freezeValue = <Value>(value: Value): Value => {
  if (Predicate.isObject(value) && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeValue(child)
    Object.freeze(value)
  }
  return value
}

const isThenable = (value: unknown): boolean => {
  const owner =
    Predicate.isObject(value) || Predicate.isFunction(value) ? value : undefined
  return (
    owner !== undefined && "then" in owner && Predicate.isFunction(owner.then)
  )
}

const requirePlainSynchronous = <Value>(value: Value, owner: string): Value => {
  if (Effect.isEffect(value) || isThenable(value)) {
    throw new Error(`${owner} must return a plain synchronous value.`)
  }
  return value
}

const assertExactKeys = (
  input: ExactKeyOwner,
  allowed: ReadonlyArray<string>,
  owner: string,
): void => {
  const allowedKeys = new Set(allowed)
  if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
    throw new Error(`${owner} rejects excess fields.`)
  }
}

const decodePositiveSafeInteger = (value: unknown): number =>
  Schema.decodeUnknownSync(PositiveSafeIntegerSchema)(value, {
    onExcessProperty: "error",
  })

const canonicalEncodedKey = (
  codec: ProductReadFamilyCanonicalKeyCodec,
  key: ProductReadFamilyDecodedKey,
): string => {
  const decoded = Schema.decodeUnknownSync(codec)(key, {
    onExcessProperty: "error",
  })
  const encoded = Schema.encodeUnknownSync(codec)(decoded, {
    onExcessProperty: "error",
  })
  if (typeof encoded !== "string") {
    throw new Error("Product read-family keys must encode as strings.")
  }
  const roundTrip = Schema.encodeUnknownSync(codec)(
    Schema.decodeUnknownSync(codec)(encoded, { onExcessProperty: "error" }),
    { onExcessProperty: "error" },
  )
  if (roundTrip !== encoded) {
    throw new Error("Product read-family keys require canonical encoding.")
  }
  return encoded
}

const decodeContribution = (
  key: ProductReadFamilyCanonicalKeyCodec,
  value: ProductReadFamilyContextFreeCodec,
  contribution: OpaqueContribution,
): Readonly<{ key: unknown; value: unknown }> =>
  Object.freeze({
    key: freezeValue(
      Schema.decodeUnknownSync(key)(contribution.key, {
        onExcessProperty: "error",
      }),
    ),
    value: freezeValue(
      Schema.decodeUnknownSync(value)(contribution.value, {
        onExcessProperty: "error",
      }),
    ),
  })

export const makeProductReadFamilyDependency: ProductReadFamilyDependencyConstructor =
  Object.freeze({
    sameKey: <Family extends ProductReadFamilyDefinition>(input: {
      readonly family: Family
    }): ProductReadFamilySameKeyDependency<Family> => {
      assertExactKeys(input, ["family"], "Same-key dependencies")
      if (Option.isNone(inspectProductReadFamilyDefinition(input.family))) {
        throw new Error("Same-key dependencies require a genuine family.")
      }
      return Object.freeze(new SameKeyDependencyImplementation(input.family))
    },
    indexed: <
      Family extends ProductReadFamilyDefinition,
      TargetKey extends ProductReadFamilyCanonicalKeyCodec,
    >(input: {
      readonly id: unknown
      readonly family: Family
      readonly targetKey: TargetKey
      readonly maximumTargetsPerSource: number
      readonly maximumSourcesPerTarget: number
      readonly targetKeys: ProductReadFamilyIndexedDependency<
        Family,
        TargetKey
      >["targetKeys"]
    }): ProductReadFamilyIndexedDependency<Family, TargetKey> => {
      assertExactKeys(
        input,
        [
          "id",
          "family",
          "targetKey",
          "maximumTargetsPerSource",
          "maximumSourcesPerTarget",
          "targetKeys",
        ],
        "Indexed dependencies",
      )
      if (Option.isNone(inspectProductReadFamilyDefinition(input.family))) {
        throw new Error("Indexed dependencies require a genuine family.")
      }
      if (!Predicate.isFunction(input.targetKeys)) {
        throw new Error("Indexed dependencies require a target-key function.")
      }
      const id = Schema.decodeUnknownSync(
        ProductReadFamilyDependencyIndexIdSchema,
      )(input.id, { onExcessProperty: "error" })
      const maximumTargetsPerSource = Schema.decodeUnknownSync(
        MaximumTargetsPerSourceSchema,
      )(input.maximumTargetsPerSource, { onExcessProperty: "error" })
      const maximumSourcesPerTarget = decodePositiveSafeInteger(
        input.maximumSourcesPerTarget,
      )
      return Object.freeze(
        new IndexedDependencyImplementation(
          id,
          input.family,
          input.targetKey,
          maximumTargetsPerSource,
          maximumSourcesPerTarget,
          input.targetKeys,
        ),
      )
    },
  })

const inspectProductReadFamilyDependency = (
  candidate: ProductReadFamilyDependency,
): Option.Option<ProductReadFamilyDependency> =>
  (candidate instanceof SameKeyDependencyImplementation ||
    candidate instanceof IndexedDependencyImplementation) &&
  candidate[ProductReadFamilyDependencyTypeId] ===
    ProductReadFamilyDependencyTypeId
    ? Option.some(candidate)
    : Option.none()

const assertExactDeclaration = (input: RuntimeAuthorInput): void => {
  assertExactKeys(
    input,
    input.kind === "source"
      ? [
          "id",
          "key",
          "value",
          "sources",
          "dependencies",
          "cardinalityLimit",
          "maximumOutputsPerPublication",
          "initial",
          "kind",
          "normalize",
        ]
      : [
          "id",
          "key",
          "value",
          "sources",
          "dependencies",
          "cardinalityLimit",
          "maximumOutputsPerPublication",
          "initial",
          "kind",
          "derive",
        ],
    "Product read-family declarations",
  )
}

export const makeProductReadFamilyDefinition: ProductReadFamilyDefinitionConstructor =
  (input: RuntimeAuthorInput) => {
    assertExactDeclaration(input)
    const id = Schema.decodeUnknownSync(ProductReadFamilyDefinitionIdSchema)(
      input.id,
      { onExcessProperty: "error" },
    )
    const cardinalityLimit = decodePositiveSafeInteger(input.cardinalityLimit)
    const maximumOutputsPerPublication = decodePositiveSafeInteger(
      input.maximumOutputsPerPublication,
    )
    if (input.sources.length > 32 || input.dependencies.length > 32) {
      throw new Error(
        "Product read-family source and dependency bounds are 32.",
      )
    }
    if (
      (input.kind === "source" &&
        (input.sources.length === 0 || input.dependencies.length !== 0)) ||
      (input.kind === "derived" &&
        (input.sources.length !== 0 || input.dependencies.length === 0))
    ) {
      throw new Error("Product read-family kind and dependency shape disagree.")
    }
    const seenSources = new Set<string>()
    for (const source of input.sources) {
      if (Option.isNone(inspectResourceDefinition(source))) {
        throw new Error(
          "Product read families require genuine Resource sources.",
        )
      }
      if (seenSources.has(source.id)) {
        throw new Error("Product read-family source IDs must be unique.")
      }
      seenSources.add(source.id)
    }
    for (const dependency of input.dependencies) {
      if (Option.isNone(inspectProductReadFamilyDependency(dependency))) {
        throw new Error(
          "Product read-family dependencies require genuine descriptors.",
        )
      }
      if (
        dependency.kind === "same-key" &&
        dependency.family.key !== input.key
      ) {
        throw new Error("Same-key dependencies require the target key codec.")
      }
      if (dependency.kind === "indexed" && dependency.targetKey !== input.key) {
        throw new Error("Indexed dependencies require the target key codec.")
      }
    }
    const seenInitial = new Set<string>()
    const initial = input.initial.map((contribution) => {
      const decoded = decodeContribution(input.key, input.value, contribution)
      const encodedKey = canonicalEncodedKey(input.key, decoded.key)
      if (seenInitial.has(encodedKey)) {
        throw new Error("Product read-family initial keys must be unique.")
      }
      seenInitial.add(encodedKey)
      return Object.freeze({
        key: encodedKey,
        value: freezeValue(
          Schema.encodeUnknownSync(input.value)(decoded.value, {
            onExcessProperty: "error",
          }),
        ),
      })
    })
    if (initial.length > cardinalityLimit) {
      throw new Error(
        "Product read-family initial cardinality exceeds its bound.",
      )
    }
    return Object.freeze(
      new ProductReadFamilyDefinitionImplementation(
        id,
        input.key,
        input.value,
        Object.freeze([...input.sources]),
        Object.freeze([...input.dependencies]),
        cardinalityLimit,
        maximumOutputsPerPublication,
        Object.freeze(initial),
        input.kind,
        input.kind === "source"
          ? Object.freeze({ normalize: input.normalize, derive: undefined })
          : Object.freeze({ normalize: undefined, derive: input.derive }),
      ),
    )
  }

export const inspectProductReadFamilyDefinition = (
  candidate: ProductReadFamilyDefinition,
): Option.Option<ProductReadFamilyDefinitionInspection> =>
  candidate instanceof ProductReadFamilyDefinitionImplementation &&
  candidate[ProductReadFamilyDefinitionTypeId] ===
    ProductReadFamilyDefinitionTypeId
    ? Option.some(candidate.inspection)
    : Option.none()

export const inspectProductReadFamilyCatalog = (
  candidate: ProductReadFamilyCatalog,
): Option.Option<ReadonlyArray<ProductReadFamilyDefinition>> =>
  candidate instanceof ProductReadFamilyCatalogImplementation &&
  candidate[ProductReadFamilyCatalogTypeId] === ProductReadFamilyCatalogTypeId
    ? Option.some(candidate.definitions)
    : Option.none()

export const decodeProductReadFamilyContribution = (
  definition: ProductReadFamilyDefinition,
  contribution: OpaqueContribution,
): Readonly<{ encodedKey: string; value: ProductReadFamilyDecodedValue }> => {
  const decoded = decodeContribution(
    definition.key,
    definition.value,
    contribution,
  )
  return Object.freeze({
    encodedKey: canonicalEncodedKey(definition.key, decoded.key),
    value: freezeValue(decoded.value),
  })
}

export const decodeProductReadFamilyEncodedKey = (
  definition: ProductReadFamilyDefinition,
  encodedKey: string,
): string => canonicalEncodedKey(definition.key, encodedKey)

export const evaluateProductReadFamilyTargetKeys = (
  dependency: ProductReadFamilyDependency,
  sourceEncodedKey: string,
  sourceValue: ProductReadFamilyDecodedValue,
): ReadonlyArray<string> => {
  if (dependency.kind === "same-key") return Object.freeze([sourceEncodedKey])
  const sourceKey = Schema.decodeUnknownSync(dependency.family.key)(
    sourceEncodedKey,
    { onExcessProperty: "error" },
  )
  const output = requirePlainSynchronous(
    dependency.targetKeys(
      Object.freeze({
        key: freezeValue(sourceKey),
        value: freezeValue(sourceValue),
      }),
    ),
    "Product read-family index",
  )
  if (!Array.isArray(output)) {
    throw new Error("Product read-family indexes must return an array.")
  }
  if (output.length > dependency.maximumTargetsPerSource) {
    throw new Error("Product read-family index exceeded its target bound.")
  }
  const seen = new Set<string>()
  const canonical = output.map((target) => {
    const encoded = canonicalEncodedKey(dependency.targetKey, target)
    if (seen.has(encoded)) {
      throw new Error("Product read-family indexes reject duplicate targets.")
    }
    seen.add(encoded)
    return encoded
  })
  return Object.freeze(canonical)
}

type FamilyValues = Map<
  ProductReadFamilyDefinition,
  Map<string, ProductReadFamilyDecodedValue>
>

const dependencyInputsFor = (
  definition: ProductReadFamilyDefinition,
  targetEncodedKey: string,
  values: FamilyValues,
): ReadonlyArray<ProductReadFamilyDecodedValue> =>
  Object.freeze(
    definition.dependencies.map((dependency) => {
      const sources = values.get(dependency.family) ?? new Map()
      if (dependency.kind === "same-key") {
        return sources.get(targetEncodedKey)
      }
      const matching = [...sources.entries()]
        .filter(([sourceKey, value]) =>
          evaluateProductReadFamilyTargetKeys(
            dependency,
            sourceKey,
            value,
          ).includes(targetEncodedKey),
        )
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      if (matching.length > dependency.maximumSourcesPerTarget) {
        throw new Error("Product read-family index exceeded its source bound.")
      }
      return Object.freeze(
        matching.map(([canonicalSourceKey, value]) =>
          Object.freeze({ canonicalSourceKey, value: freezeValue(value) }),
        ),
      )
    }),
  )

const initialContributionMap = (
  definitions: ReadonlyArray<ProductReadFamilyDefinition>,
): FamilyValues => {
  const values: FamilyValues = new Map()
  const declaredInitial: FamilyValues = new Map()
  for (const definition of definitions) {
    const familyValues = new Map<string, ProductReadFamilyDecodedValue>()
    for (const contribution of definition.initial) {
      const decoded = decodeProductReadFamilyContribution(
        definition,
        contribution,
      )
      familyValues.set(decoded.encodedKey, decoded.value)
    }
    declaredInitial.set(definition, familyValues)
    values.set(
      definition,
      definition.kind === "source" ? new Map(familyValues) : new Map(),
    )
  }
  const pending = new Set(definitions)
  while (pending.size > 0) {
    let progressed = false
    for (const definition of pending) {
      if (
        definition.kind === "derived" &&
        definition.dependencies.some((dependency) =>
          pending.has(dependency.family),
        )
      ) {
        continue
      }
      pending.delete(definition)
      progressed = true
      if (definition.kind !== "derived") continue
      const derive = Option.getOrThrow(
        Option.fromNullishOr(
          Option.getOrThrow(inspectProductReadFamilyDefinition(definition))
            .derive,
        ),
      )
      const targetKeys = new Set(declaredInitial.get(definition)?.keys() ?? [])
      for (const dependency of definition.dependencies) {
        for (const [sourceKey, value] of values.get(dependency.family) ?? []) {
          for (const targetKey of evaluateProductReadFamilyTargetKeys(
            dependency,
            sourceKey,
            value,
          )) {
            targetKeys.add(targetKey)
          }
        }
      }
      const derivedValues = new Map<string, ProductReadFamilyDecodedValue>()
      for (const encodedKey of [...targetKeys].sort()) {
        const key = Schema.decodeUnknownSync(definition.key)(encodedKey, {
          onExcessProperty: "error",
        })
        const result = requirePlainSynchronous(
          derive(
            Object.freeze({
              key: freezeValue(key),
              dependencies: dependencyInputsFor(definition, encodedKey, values),
            }),
          ),
          "Product read-family derivation",
        )
        const declared = declaredInitial.get(definition)?.get(encodedKey)
        if (result === undefined) {
          if (declared !== undefined) {
            throw new Error(
              "Product read-family declared initial values must match derivation.",
            )
          }
          continue
        }
        const canonical = decodeProductReadFamilyContribution(definition, {
          key,
          value: result,
        }).value
        if (
          declared !== undefined &&
          !Schema.toEquivalence(definition.value)(declared, canonical)
        ) {
          throw new Error(
            "Product read-family declared initial values must match derivation.",
          )
        }
        derivedValues.set(encodedKey, canonical)
      }
      if (derivedValues.size > definition.cardinalityLimit) {
        throw new Error("Product read-family cardinality exceeded its bound.")
      }
      values.set(definition, derivedValues)
    }
    if (!progressed) {
      throw new Error("Product read-family initial derivation is cyclic.")
    }
  }
  return values
}

export const makeProductReadFamilyCatalog = (
  input: ProductReadFamilyCatalogAuthorInput,
): ProductReadFamilyCatalog => {
  assertExactKeys(input, ["definitions"], "Product read-family catalogs")
  if (input.definitions.length > 128) {
    throw new Error(
      "Product read-family catalogs contain at most 128 families.",
    )
  }
  const definitions = [...input.definitions]
  const identities = new Set<ProductReadFamilyDefinition>()
  const ids = new Set<string>()
  for (const definition of definitions) {
    if (Option.isNone(inspectProductReadFamilyDefinition(definition))) {
      throw new Error(
        "Product read-family catalogs require genuine definitions.",
      )
    }
    if (identities.has(definition) || ids.has(definition.id)) {
      throw new Error("Product read-family definitions and IDs must be unique.")
    }
    identities.add(definition)
    ids.add(definition.id)
  }
  const dependencies = new Set<ProductReadFamilyDependency>()
  const indexIds = new Set<string>()
  for (const definition of definitions) {
    const sameKeyFamilies = new Set<ProductReadFamilyDefinition>()
    for (const dependency of definition.dependencies) {
      if (!identities.has(dependency.family)) {
        throw new Error("Product read-family dependencies must be declared.")
      }
      if (dependencies.has(dependency)) {
        throw new Error(
          "Product read-family dependency objects must be unique.",
        )
      }
      dependencies.add(dependency)
      if (
        dependency.kind === "same-key" &&
        sameKeyFamilies.has(dependency.family)
      ) {
        throw new Error("Same-key dependency relations must be unique.")
      }
      if (dependency.kind === "same-key") sameKeyFamilies.add(dependency.family)
      if (dependency.kind === "indexed") {
        if (indexIds.has(dependency.id)) {
          throw new Error(
            "Product read-family dependency index IDs must be unique.",
          )
        }
        indexIds.add(dependency.id)
      }
    }
  }
  const visiting = new Set<ProductReadFamilyDefinition>()
  const visited = new Set<ProductReadFamilyDefinition>()
  const visit = (definition: ProductReadFamilyDefinition): void => {
    if (visiting.has(definition)) {
      throw new Error("Product read-family dependencies must be acyclic.")
    }
    if (visited.has(definition)) return
    visiting.add(definition)
    for (const dependency of definition.dependencies) visit(dependency.family)
    visiting.delete(definition)
    visited.add(definition)
  }
  for (const definition of definitions) visit(definition)
  initialContributionMap(definitions)
  return Object.freeze(
    new ProductReadFamilyCatalogImplementation(Object.freeze(definitions)),
  )
}

export const initialProductReadFamilyContributions = (
  catalog: ProductReadFamilyCatalog,
): ReadonlyArray<InitialProductReadFamilyContribution> => {
  const definitions = Option.getOrThrow(
    inspectProductReadFamilyCatalog(catalog),
  )
  const values = initialContributionMap(definitions)
  return Object.freeze(
    definitions.flatMap((family) =>
      [...(values.get(family) ?? new Map()).entries()].map(
        ([encodedKey, value]) => Object.freeze({ family, encodedKey, value }),
      ),
    ),
  )
}
