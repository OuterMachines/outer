import { Cause, Effect, Option, Schema, Scope, Semaphore } from "effect"
import * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"

import type { PartitionIdentity } from "#contracts/partition"
import type { Projection, ProjectionSnapshot } from "#contracts/projection"
import {
  type ProductReadFamilyCatalog,
  type ProductReadFamilyContextFreeCodec,
  type ProductReadFamilyDependency,
  type ProductReadFamilyDefinition,
  type ProductReadFamilyProjectionBinding,
  ProductReadFamilyReadStateSchema,
  type ProductReadFamilyResourceDefinition,
} from "#contracts/product-read-family"
import {
  decodeProductReadFamilyContribution,
  decodeProductReadFamilyEncodedKey,
  evaluateProductReadFamilyTargetKeys,
  initialProductReadFamilyContributions,
  inspectProductReadFamilyCatalog,
  inspectProductReadFamilyDefinition,
} from "#internal/product-read-family-definition"
import {
  prepareProjectionAtomBridge,
  type PreparedProjectionAtomValue,
  type ProjectionAtomBridge,
} from "#internal/projection-atom-bridge"

export type ProductReadGraphResourceOwner = object
type DecodedValue = ProductReadFamilyDefinition["value"]["Type"]
type ReadState = Schema.Schema.Type<
  ReturnType<
    typeof ProductReadFamilyReadStateSchema<ProductReadFamilyContextFreeCodec>
  >
>

export interface ProductReadGraphResourceOccurrence {
  readonly owner: ProductReadGraphResourceOwner
  readonly definition: ProductReadFamilyResourceDefinition
  readonly canonicalKey: string
  readonly generation: number
}

export interface ProductReadGraphResourcePublication {
  readonly occurrence: ProductReadGraphResourceOccurrence
  readonly revision: number
  readonly value: DecodedValue
}

export interface ProductReadGraphResourcePort {
  readonly publish: (
    publication: ProductReadGraphResourcePublication,
  ) => Effect.Effect<void>
  readonly withdraw: (
    occurrence: ProductReadGraphResourceOccurrence,
  ) => Effect.Effect<void>
}

export interface ProductReadFamilySelectionInterest extends ProductReadFamilyProjectionBinding<ProductReadFamilyContextFreeCodec> {
  readonly release: Effect.Effect<void>
}

export interface PartitionReadGraphCensus {
  readonly phase: "open" | "closed"
  readonly familyCount: number
  readonly contributionCount: number
  readonly sourceRevisionCount: number
  readonly nodeCount: number
  readonly edgeCount: number
  readonly subscriptionCount: number
  readonly queuedUpdateCount: number
  readonly evaluationCount: number
  readonly workerCount: number
  readonly bridgeCount: number
  readonly registryNodeCount: number
  readonly selectionRecordCount: number
  readonly selectionReferenceCount: number
  readonly selectionListenerCount: number
  readonly forwardIndexMembershipCount: number
  readonly reverseIndexMembershipCount: number
  readonly affectedClosureTaskCount: number
  readonly selectionRevisionLedgerCount: number
}

export interface PartitionReadGraph {
  readonly resourcePort: ProductReadGraphResourcePort
  readonly projectionFor: (
    definition: ProductReadFamilyDefinition,
    encodedKey: string,
  ) => Option.Option<Projection<ProductReadFamilyDefinition["value"]>>
  readonly acquireSelection: (
    definition: ProductReadFamilyDefinition,
    encodedKey: string,
  ) => Effect.Effect<ProductReadFamilySelectionInterest>
  readonly inspect: Effect.Effect<PartitionReadGraphCensus>
  readonly close: Effect.Effect<void>
}

interface ContributionNode {
  readonly family: ProductReadFamilyDefinition
  readonly encodedKey: string
  readonly value: DecodedValue
}

type ContributionNodes = Map<
  ProductReadFamilyDefinition,
  Map<string, ContributionNode>
>

interface SourceContribution {
  readonly occurrence: ProductReadGraphResourceOccurrence
  readonly revision: number
  readonly nodes: ContributionNodes
}

interface GraphNode extends ContributionNode {
  readonly bridge: ProjectionAtomBridge
}

type GraphNodes = Map<ProductReadFamilyDefinition, Map<string, GraphNode>>
type ChangedKeys = Map<ProductReadFamilyDefinition, Set<string>>
type ForwardIndexes = Map<
  ProductReadFamilyDefinition,
  Map<ProductReadFamilyDependency, Map<string, ReadonlyArray<string>>>
>
type ReverseIndexes = Map<
  ProductReadFamilyDefinition,
  Map<ProductReadFamilyDependency, Map<string, Map<string, DecodedValue>>>
>

interface SelectionRecord {
  readonly family: ProductReadFamilyDefinition
  readonly encodedKey: string
  readonly schema: ReturnType<
    typeof ProductReadFamilyReadStateSchema<ProductReadFamilyContextFreeCodec>
  >
  readonly projection: Projection<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<ProductReadFamilyContextFreeCodec>
    >
  >
  snapshot: ProjectionSnapshot<
    ReturnType<
      typeof ProductReadFamilyReadStateSchema<ProductReadFamilyContextFreeCodec>
    >
  >
  state: ReadState
  references: number
  listeners: number
  retired: boolean
  readonly registrations: Map<symbol, () => void>
}

interface MutableGraphState {
  phase: "open" | "closed"
  readonly contributions: Map<object, SourceContribution>
  readonly revisions: Map<
    object,
    {
      readonly occurrence: ProductReadGraphResourceOccurrence
      readonly revision: number
    }
  >
  readonly nodes: GraphNodes
  forwardIndexes: ForwardIndexes
  reverseIndexes: ReverseIndexes
  readonly selections: Map<
    ProductReadFamilyDefinition,
    Map<string, SelectionRecord>
  >
  affectedClosureTaskCount: number
}

const sameOccurrence = (
  left: ProductReadGraphResourceOccurrence,
  right: ProductReadGraphResourceOccurrence,
): boolean =>
  left.owner === right.owner &&
  left.definition === right.definition &&
  left.canonicalKey === right.canonicalKey &&
  left.generation === right.generation

const canonicalValue = (
  definition: ProductReadFamilyDefinition,
  value: DecodedValue,
): DecodedValue =>
  Schema.decodeUnknownSync(definition.value)(
    Schema.encodeUnknownSync(definition.value)(value, {
      onExcessProperty: "error",
    }),
    { onExcessProperty: "error" },
  )

const sameValue = (
  definition: ProductReadFamilyDefinition,
  left: DecodedValue,
  right: DecodedValue,
): boolean => Schema.toEquivalence(definition.value)(left, right)

const nodeAt = (
  nodes: ContributionNodes,
  family: ProductReadFamilyDefinition,
  encodedKey: string,
): ContributionNode | undefined => nodes.get(family)?.get(encodedKey)

const graphNodeAt = (
  nodes: GraphNodes,
  family: ProductReadFamilyDefinition,
  encodedKey: string,
): GraphNode | undefined => nodes.get(family)?.get(encodedKey)

const installNode = (
  nodes: ContributionNodes,
  node: ContributionNode,
): void => {
  const familyNodes = nodes.get(node.family) ?? new Map()
  familyNodes.set(node.encodedKey, node)
  nodes.set(node.family, familyNodes)
}

const cloneContributionNodes = (
  nodes: ContributionNodes,
): ContributionNodes => {
  const copy: ContributionNodes = new Map()
  for (const [family, familyNodes] of nodes)
    copy.set(family, new Map(familyNodes))
  return copy
}

const cloneForwardIndexes = (indexes: ForwardIndexes): ForwardIndexes => {
  const copy: ForwardIndexes = new Map()
  for (const [family, dependencies] of indexes) {
    const dependencyCopy = new Map<
      ProductReadFamilyDependency,
      Map<string, ReadonlyArray<string>>
    >()
    for (const [dependency, sources] of dependencies) {
      dependencyCopy.set(dependency, new Map(sources))
    }
    copy.set(family, dependencyCopy)
  }
  return copy
}

const cloneReverseIndexes = (indexes: ReverseIndexes): ReverseIndexes => {
  const copy: ReverseIndexes = new Map()
  for (const [family, dependencies] of indexes) {
    const dependencyCopy = new Map<
      ProductReadFamilyDependency,
      Map<string, Map<string, DecodedValue>>
    >()
    for (const [dependency, targets] of dependencies) {
      const targetCopy = new Map<string, Map<string, DecodedValue>>()
      for (const [target, sources] of targets) {
        targetCopy.set(target, new Map(sources))
      }
      dependencyCopy.set(dependency, targetCopy)
    }
    copy.set(family, dependencyCopy)
  }
  return copy
}

const markChanged = (
  changes: ChangedKeys,
  family: ProductReadFamilyDefinition,
  encodedKey: string,
): void => {
  const familyKeys = changes.get(family) ?? new Set()
  familyKeys.add(encodedKey)
  changes.set(family, familyKeys)
}

const combineCauses = (
  causes: ReadonlyArray<Cause.Cause<never> | undefined>,
): Cause.Cause<never> | undefined =>
  causes.reduce<Cause.Cause<never> | undefined>(
    (combined, cause) =>
      cause === undefined
        ? combined
        : combined === undefined
          ? cause
          : Cause.combine(combined, cause),
    undefined,
  )

const topologicalDerivedFamilies = (
  definitions: ReadonlyArray<ProductReadFamilyDefinition>,
): ReadonlyArray<ProductReadFamilyDefinition> => {
  const declared = new Set(definitions)
  const visited = new Set<ProductReadFamilyDefinition>()
  const ordered: Array<ProductReadFamilyDefinition> = []
  const visit = (definition: ProductReadFamilyDefinition): void => {
    if (visited.has(definition)) return
    visited.add(definition)
    for (const dependency of definition.dependencies) {
      if (declared.has(dependency.family)) visit(dependency.family)
    }
    if (definition.kind === "derived") ordered.push(definition)
  }
  for (const definition of definitions) visit(definition)
  return Object.freeze(ordered)
}

const readStateFor = (
  family: ProductReadFamilyDefinition,
  node: ContributionNode | undefined,
): ReadState =>
  Schema.decodeUnknownSync(ProductReadFamilyReadStateSchema(family.value))(
    node === undefined
      ? { status: "absent" }
      : {
          status: "ready",
          value: Schema.encodeUnknownSync(family.value)(node.value, {
            onExcessProperty: "error",
          }),
        },
    { onExcessProperty: "error" },
  )

const sameReadState = (
  family: ProductReadFamilyDefinition,
  left: ReadState,
  right: ReadState,
): boolean =>
  left.status === right.status &&
  (left.status !== "ready" ||
    right.status !== "ready" ||
    sameValue(family, left.value, right.value))

const makeSelectionRecord = (
  family: ProductReadFamilyDefinition,
  encodedKey: string,
  initial: ReadState,
): SelectionRecord => {
  const schema = ProductReadFamilyReadStateSchema(family.value)
  const registrations = new Map<symbol, () => void>()
  const record: SelectionRecord = {
    family,
    encodedKey,
    schema,
    projection: Object.freeze({
      id: `constellation.product-read.${family.id}`,
      schema,
      getSnapshot: () => record.snapshot,
      subscribe: (listener: () => void) => {
        if (record.retired) return () => {}
        const registration = Symbol("ProductReadFamilySelectionListener")
        registrations.set(registration, listener)
        record.listeners += 1
        return () => {
          if (registrations.delete(registration)) record.listeners -= 1
        }
      },
    }),
    snapshot: Object.freeze({ version: 0, value: initial }),
    state: initial,
    references: 1,
    listeners: 0,
    retired: false,
    registrations,
  }
  return record
}

class PartitionReadGraphImplementation implements PartitionReadGraph {
  readonly #identity: PartitionIdentity
  readonly #generation: object
  readonly #registry: AtomRegistry.AtomRegistry
  readonly #definitions: ReadonlyArray<ProductReadFamilyDefinition>
  readonly #derivedFamilies: ReadonlyArray<ProductReadFamilyDefinition>
  readonly #initialSourceNodes: ContributionNodes
  readonly #permit: Semaphore.Semaphore
  readonly #state: MutableGraphState

  constructor(options: {
    readonly identity: PartitionIdentity
    readonly generation: object
    readonly registry: AtomRegistry.AtomRegistry
    readonly definitions: ReadonlyArray<ProductReadFamilyDefinition>
    readonly initialSourceNodes: ContributionNodes
    readonly permit: Semaphore.Semaphore
  }) {
    this.#identity = options.identity
    this.#generation = options.generation
    this.#registry = options.registry
    this.#definitions = options.definitions
    this.#derivedFamilies = topologicalDerivedFamilies(options.definitions)
    this.#initialSourceNodes = options.initialSourceNodes
    this.#permit = options.permit
    this.#state = {
      phase: "open",
      contributions: new Map(),
      revisions: new Map(),
      nodes: new Map(),
      forwardIndexes: new Map(),
      reverseIndexes: new Map(),
      selections: new Map(),
      affectedClosureTaskCount: 0,
    }
  }

  get resourcePort(): ProductReadGraphResourcePort {
    return Object.freeze({
      publish: (publication: ProductReadGraphResourcePublication) =>
        this.#publish(publication),
      withdraw: (occurrence: ProductReadGraphResourceOccurrence) =>
        this.#withdraw(occurrence),
    })
  }

  projectionFor(
    definition: ProductReadFamilyDefinition,
    encodedKey: string,
  ): Option.Option<Projection<ProductReadFamilyDefinition["value"]>> {
    if (this.#state.phase !== "open") return Option.none()
    const node = graphNodeAt(this.#state.nodes, definition, encodedKey)
    return node === undefined
      ? Option.none()
      : Option.some(node.bridge.projection)
  }

  acquireSelection(
    definition: ProductReadFamilyDefinition,
    encodedKey: string,
  ): Effect.Effect<ProductReadFamilySelectionInterest> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.sync(() => {
          this.#assertOpen()
          if (!this.#definitions.includes(definition)) {
            throw new Error(
              "Product read-family selection requires a declared genuine family.",
            )
          }
          const canonicalKey = decodeProductReadFamilyEncodedKey(
            definition,
            encodedKey,
          )
          if (canonicalKey !== encodedKey) {
            throw new Error(
              "Product read-family selection requires a canonical key.",
            )
          }
          const familySelections =
            this.#state.selections.get(definition) ?? new Map()
          let selection = familySelections.get(canonicalKey)
          if (selection === undefined) {
            selection = makeSelectionRecord(
              definition,
              canonicalKey,
              readStateFor(
                definition,
                graphNodeAt(this.#state.nodes, definition, canonicalKey),
              ),
            )
            familySelections.set(canonicalKey, selection)
            this.#state.selections.set(definition, familySelections)
          } else {
            selection.references += 1
          }
          let released = false
          const current = selection
          return Object.freeze({
            projection: current.projection,
            release: Effect.uninterruptible(
              this.#permit.withPermit(
                Effect.sync(() => {
                  if (released) return
                  released = true
                  current.references -= 1
                  if (current.references > 0) return
                  current.retired = true
                  current.registrations.clear()
                  current.listeners = 0
                  familySelections.delete(canonicalKey)
                  if (familySelections.size === 0) {
                    this.#state.selections.delete(definition)
                  }
                }),
              ),
            ),
          })
        }),
      ),
    )
  }

  get inspect(): Effect.Effect<PartitionReadGraphCensus> {
    return this.#permit.withPermit(
      Effect.sync(() => {
        const nodeCount = [...this.#state.nodes.values()].reduce(
          (count, nodes) => count + nodes.size,
          0,
        )
        const selections = [...this.#state.selections.values()].flatMap(
          (family) => [...family.values()],
        )
        const forwardIndexMembershipCount = [
          ...this.#state.forwardIndexes.values(),
        ]
          .flatMap((dependencies) => [...dependencies.values()])
          .reduce(
            (count, sources) =>
              count +
              [...sources.values()].reduce(
                (sourceCount, targets) => sourceCount + targets.length,
                0,
              ),
            0,
          )
        const reverseIndexMembershipCount = [
          ...this.#state.reverseIndexes.values(),
        ]
          .flatMap((dependencies) => [...dependencies.values()])
          .flatMap((targets) => [...targets.values()])
          .reduce((count, sources) => count + sources.size, 0)
        return Object.freeze({
          phase: this.#state.phase,
          familyCount:
            this.#state.phase === "open" ? this.#definitions.length : 0,
          contributionCount: this.#state.contributions.size,
          sourceRevisionCount: this.#state.revisions.size,
          nodeCount,
          edgeCount:
            this.#state.phase === "open"
              ? this.#definitions.reduce(
                  (count, definition) => count + definition.dependencies.length,
                  0,
                )
              : 0,
          subscriptionCount: selections.reduce(
            (count, selection) => count + selection.listeners,
            0,
          ),
          queuedUpdateCount: 0,
          evaluationCount: 0,
          workerCount: 0,
          bridgeCount: nodeCount + selections.length,
          registryNodeCount: this.#registry.getNodes().size,
          selectionRecordCount: selections.length,
          selectionReferenceCount: selections.reduce(
            (count, selection) => count + selection.references,
            0,
          ),
          selectionListenerCount: selections.reduce(
            (count, selection) => count + selection.listeners,
            0,
          ),
          forwardIndexMembershipCount,
          reverseIndexMembershipCount,
          affectedClosureTaskCount: this.#state.affectedClosureTaskCount,
          selectionRevisionLedgerCount: selections.length,
        })
      }),
    )
  }

  get initialize(): Effect.Effect<void> {
    return this.#permit.withPermit(this.#stageAndApply(new Map(), undefined))
  }

  #publish(
    publication: ProductReadGraphResourcePublication,
  ): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          this.#assertOpen()
          if (
            !this.#definitions.some((definition) =>
              definition.sources.includes(publication.occurrence.definition),
            )
          ) {
            return
          }
          if (
            !Number.isSafeInteger(publication.occurrence.generation) ||
            publication.occurrence.generation < 1 ||
            !Number.isSafeInteger(publication.revision) ||
            publication.revision < 1
          ) {
            yield* Effect.die(
              new Error(
                "Product read graph requires positive source generations and revisions.",
              ),
            )
          }
          const existing = this.#state.revisions.get(
            publication.occurrence.owner,
          )
          if (
            existing !== undefined &&
            (!sameOccurrence(existing.occurrence, publication.occurrence) ||
              publication.revision <= existing.revision)
          ) {
            yield* Effect.die(
              new Error(
                "Product read graph refused a stale source publication.",
              ),
            )
          }
          const contribution = this.#normalize(publication)
          const contributions = new Map(this.#state.contributions)
          contributions.set(publication.occurrence.owner, contribution)
          yield* this.#stageAndApply(contributions, contribution)
        }),
      ),
    )
  }

  #withdraw(
    occurrence: ProductReadGraphResourceOccurrence,
  ): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.gen({ self: this }, function* () {
          this.#assertOpen()
          const existing = this.#state.contributions.get(occurrence.owner)
          if (existing === undefined) return
          if (!sameOccurrence(existing.occurrence, occurrence)) {
            yield* Effect.die(
              new Error(
                "Product read graph refused a foreign source withdrawal.",
              ),
            )
          }
          const contributions = new Map(this.#state.contributions)
          contributions.delete(occurrence.owner)
          this.#state.revisions.delete(occurrence.owner)
          yield* this.#stageAndApply(contributions, undefined)
        }),
      ),
    )
  }

  #normalize(
    publication: ProductReadGraphResourcePublication,
  ): SourceContribution {
    const nodes: ContributionNodes = new Map()
    for (const family of this.#definitions) {
      if (family.kind !== "source") continue
      if (!family.sources.includes(publication.occurrence.definition)) continue
      const normalize = Option.getOrThrow(
        Option.fromNullishOr(
          Option.getOrThrow(inspectProductReadFamilyDefinition(family))
            .normalize,
        ),
      )
      const output = normalize(
        Object.freeze({
          definition: publication.occurrence.definition,
          canonicalKey: publication.occurrence.canonicalKey,
          value: publication.value,
        }),
      )
      if (Effect.isEffect(output) || !Array.isArray(output)) {
        throw new Error(
          "Product read-family normalization must return an array.",
        )
      }
      if (output.length > family.maximumOutputsPerPublication) {
        throw new Error(
          "Product read-family normalization exceeded its output bound.",
        )
      }
      for (const contribution of output) {
        const decoded = decodeProductReadFamilyContribution(
          family,
          contribution,
        )
        if (nodeAt(nodes, family, decoded.encodedKey) !== undefined) {
          throw new Error(
            "Product read-family normalization returned duplicate keys.",
          )
        }
        installNode(
          nodes,
          Object.freeze({
            family,
            encodedKey: decoded.encodedKey,
            value: canonicalValue(family, decoded.value),
          }),
        )
      }
    }
    return Object.freeze({
      occurrence: publication.occurrence,
      revision: publication.revision,
      nodes,
    })
  }

  #stageAndApply(
    contributions: Map<object, SourceContribution>,
    accepted: SourceContribution | undefined,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const resolved = cloneContributionNodes(this.#initialSourceNodes)
      for (const contribution of contributions.values()) {
        for (const [family, familyNodes] of contribution.nodes) {
          for (const node of familyNodes.values()) {
            const prior = nodeAt(resolved, family, node.encodedKey)
            if (
              prior !== undefined &&
              !sameValue(family, prior.value, node.value)
            ) {
              yield* Effect.die(
                new Error(
                  "Divergent product read-family contributions conflict.",
                ),
              )
            }
            if (prior === undefined) installNode(resolved, node)
          }
        }
      }
      const candidate = new Map<
        ProductReadFamilyDefinition,
        Map<string, ContributionNode>
      >()
      for (const [family, familyNodes] of this.#state.nodes) {
        candidate.set(
          family,
          new Map(
            [...familyNodes].map(([key, node]) => [
              key,
              Object.freeze({ family, encodedKey: key, value: node.value }),
            ]),
          ),
        )
      }
      const changed: ChangedKeys = new Map()
      for (const family of this.#definitions.filter(
        (definition) => definition.kind === "source",
      )) {
        const previous = candidate.get(family) ?? new Map()
        const next = resolved.get(family) ?? new Map()
        for (const key of new Set([...previous.keys(), ...next.keys()])) {
          const left = previous.get(key)
          const right = next.get(key)
          if (
            left === undefined ||
            right === undefined ||
            !sameValue(family, left.value, right.value)
          ) {
            markChanged(changed, family, key)
          }
        }
        if (next.size === 0) candidate.delete(family)
        else candidate.set(family, new Map(next))
      }
      const forward = cloneForwardIndexes(this.#state.forwardIndexes)
      const reverse = cloneReverseIndexes(this.#state.reverseIndexes)
      for (const family of this.#derivedFamilies) {
        const targets = new Set<string>()
        const familyForward = forward.get(family) ?? new Map()
        const familyReverse = reverse.get(family) ?? new Map()
        for (const dependency of family.dependencies) {
          const changedSourceKeys = changed.get(dependency.family) ?? new Set()
          const dependencyForward = familyForward.get(dependency) ?? new Map()
          const dependencyReverse = familyReverse.get(dependency) ?? new Map()
          for (const sourceKey of changedSourceKeys) {
            for (const oldTarget of dependencyForward.get(sourceKey) ?? []) {
              targets.add(oldTarget)
              const oldSources = dependencyReverse.get(oldTarget)
              oldSources?.delete(sourceKey)
              if (oldSources?.size === 0) dependencyReverse.delete(oldTarget)
            }
            dependencyForward.delete(sourceKey)
            const source = nodeAt(candidate, dependency.family, sourceKey)
            if (source !== undefined) {
              const nextTargets = evaluateProductReadFamilyTargetKeys(
                dependency,
                sourceKey,
                source.value,
              )
              dependencyForward.set(sourceKey, nextTargets)
              for (const target of nextTargets) {
                targets.add(target)
                const sources = dependencyReverse.get(target) ?? new Map()
                if (sources.has(sourceKey)) {
                  yield* Effect.die(
                    new Error(
                      "Product read-family indexes reject duplicate sources.",
                    ),
                  )
                }
                sources.set(sourceKey, source.value)
                dependencyReverse.set(target, sources)
              }
            }
          }
          familyForward.set(dependency, dependencyForward)
          familyReverse.set(dependency, dependencyReverse)
        }
        forward.set(family, familyForward)
        reverse.set(family, familyReverse)
        const derive = Option.getOrThrow(
          Option.fromNullishOr(
            Option.getOrThrow(inspectProductReadFamilyDefinition(family))
              .derive,
          ),
        )
        for (const target of [...targets].sort()) {
          const dependencies = Object.freeze(
            family.dependencies.map((dependency) => {
              const sources =
                familyReverse.get(dependency)?.get(target) ?? new Map()
              if (dependency.kind === "same-key") return sources.get(target)
              if (sources.size > dependency.maximumSourcesPerTarget) {
                throw new Error(
                  "Product read-family index exceeded its source bound.",
                )
              }
              return Object.freeze(
                [...sources.entries()]
                  .sort(([left], [right]) =>
                    left < right ? -1 : left > right ? 1 : 0,
                  )
                  .map(([canonicalSourceKey, value]) =>
                    Object.freeze({ canonicalSourceKey, value }),
                  ),
              )
            }),
          )
          const key = Schema.decodeUnknownSync(family.key)(target, {
            onExcessProperty: "error",
          })
          const result = derive(Object.freeze({ key, dependencies }))
          if (Effect.isEffect(result)) {
            throw new Error(
              "Product read-family derivation must return synchronously.",
            )
          }
          const previous = nodeAt(candidate, family, target)
          const familyNodes = candidate.get(family) ?? new Map()
          if (result === undefined) {
            familyNodes.delete(target)
          } else {
            const decoded = Schema.decodeUnknownSync(family.value)(result, {
              onExcessProperty: "error",
            })
            familyNodes.set(
              target,
              Object.freeze({
                family,
                encodedKey: target,
                value: canonicalValue(family, decoded),
              }),
            )
          }
          if (familyNodes.size === 0) candidate.delete(family)
          else candidate.set(family, familyNodes)
          const next = familyNodes.get(target)
          if (
            previous === undefined ||
            next === undefined ||
            !sameValue(family, previous.value, next.value)
          ) {
            markChanged(changed, family, target)
          }
        }
      }
      for (const family of this.#definitions) {
        if ((candidate.get(family)?.size ?? 0) > family.cardinalityLimit) {
          yield* Effect.die(
            new Error("Product read-family cardinality exceeded its bound."),
          )
        }
      }
      const publicationCause = yield* this.#applyCandidate(
        candidate,
        contributions,
        accepted,
        forward,
        reverse,
      )
      if (publicationCause !== undefined)
        yield* Effect.failCause(publicationCause)
    })
  }

  #applyCandidate(
    candidate: ContributionNodes,
    contributions: Map<object, SourceContribution>,
    accepted: SourceContribution | undefined,
    forward: ForwardIndexes,
    reverse: ReverseIndexes,
  ): Effect.Effect<Cause.Cause<never> | undefined> {
    return Effect.gen({ self: this }, function* () {
      const nextNodes: GraphNodes = new Map()
      const additions: Array<GraphNode> = []
      const updates: Array<{
        readonly node: GraphNode
        readonly value: DecodedValue
        readonly prepared: PreparedProjectionAtomValue
      }> = []
      const removals: Array<GraphNode> = []
      for (const [family, familyNodes] of candidate) {
        const nextFamily = new Map<string, GraphNode>()
        for (const current of familyNodes.values()) {
          const existing = graphNodeAt(
            this.#state.nodes,
            family,
            current.encodedKey,
          )
          if (existing === undefined) {
            const bridge = yield* prepareProjectionAtomBridge({
              registry: this.#registry,
              id: `constellation.product-read.${family.id}`,
              schema: family.value,
              initial: current.value,
            })
            const node = Object.freeze({ ...current, bridge })
            additions.push(node)
            nextFamily.set(current.encodedKey, node)
          } else {
            if (!sameValue(family, existing.value, current.value)) {
              const updatedNode = Object.freeze({
                ...current,
                bridge: existing.bridge,
              })
              updates.push({
                node: updatedNode,
                value: current.value,
                prepared: yield* existing.bridge.prepare(current.value),
              })
              nextFamily.set(current.encodedKey, updatedNode)
            } else {
              nextFamily.set(current.encodedKey, existing)
            }
          }
        }
        nextNodes.set(family, nextFamily)
      }
      for (const [family, familyNodes] of this.#state.nodes) {
        for (const node of familyNodes.values()) {
          if (graphNodeAt(nextNodes, family, node.encodedKey) === undefined) {
            removals.push(node)
          }
        }
      }
      const selectionUpdates: Array<{
        readonly record: SelectionRecord
        readonly state: ReadState
      }> = []
      for (const [family, selections] of this.#state.selections) {
        for (const record of selections.values()) {
          const next = readStateFor(
            family,
            nodeAt(candidate, family, record.encodedKey),
          )
          if (!sameReadState(family, record.state, next)) {
            if (record.snapshot.version === Number.MAX_SAFE_INTEGER) {
              return yield* Effect.die(
                new Error("Product read-family selection revision exhausted."),
              )
            }
            selectionUpdates.push({ record, state: next })
          }
        }
      }
      Atom.batch(() => {
        for (const node of additions) node.bridge.activateUnsafe()
        for (const update of updates)
          update.node.bridge.commitUnsafe(update.prepared)
        for (const node of removals.toReversed()) node.bridge.retireUnsafe()
        this.#state.nodes.clear()
        for (const [family, familyNodes] of nextNodes) {
          this.#state.nodes.set(family, familyNodes)
        }
        this.#state.contributions.clear()
        for (const [owner, contribution] of contributions) {
          this.#state.contributions.set(owner, contribution)
        }
        if (accepted !== undefined) {
          this.#state.revisions.set(accepted.occurrence.owner, {
            occurrence: accepted.occurrence,
            revision: accepted.revision,
          })
        }
        this.#state.forwardIndexes = forward
        this.#state.reverseIndexes = reverse
        this.#state.affectedClosureTaskCount = 0
        for (const update of selectionUpdates) {
          update.record.state = update.state
          update.record.snapshot = Object.freeze({
            version: update.record.snapshot.version + 1,
            value: update.state,
          })
        }
      })
      const causes = yield* Effect.all([
        ...updates.map((update) => update.node.bridge.notify),
        ...selectionUpdates.map(({ record }) =>
          Effect.gen(function* () {
            let cause: Cause.Cause<never> | undefined
            for (const listener of record.registrations.values()) {
              const exit = yield* Effect.exit(Effect.sync(listener))
              if (exit._tag === "Failure") {
                cause =
                  cause === undefined
                    ? exit.cause
                    : Cause.combine(cause, exit.cause)
              }
            }
            return cause
          }),
        ),
      ])
      return combineCauses(causes)
    })
  }

  #assertOpen(): void {
    if (this.#state.phase !== "open") {
      throw new Error("Product read graph is closed.")
    }
    void this.#identity
    void this.#generation
  }

  get close(): Effect.Effect<void> {
    return Effect.uninterruptible(
      this.#permit.withPermit(
        Effect.sync(() => {
          if (this.#state.phase === "closed") return
          this.#state.phase = "closed"
          for (const selections of this.#state.selections.values()) {
            for (const selection of selections.values()) {
              selection.retired = true
              selection.registrations.clear()
              selection.references = 0
              selection.listeners = 0
            }
          }
          this.#state.selections.clear()
          this.#state.contributions.clear()
          this.#state.revisions.clear()
          this.#state.forwardIndexes.clear()
          this.#state.reverseIndexes.clear()
          this.#state.affectedClosureTaskCount = 0
          const nodes = [...this.#state.nodes.values()].flatMap((family) => [
            ...family.values(),
          ])
          Atom.batch(() => {
            for (const node of nodes.toReversed()) node.bridge.retireUnsafe()
            this.#state.nodes.clear()
          })
          this.#registry.dispose()
        }),
      ),
    )
  }
}

const initialSourceNodesFor = (
  catalog: ProductReadFamilyCatalog,
): ContributionNodes => {
  const nodes: ContributionNodes = new Map()
  for (const contribution of initialProductReadFamilyContributions(catalog)) {
    if (contribution.family.kind !== "source") continue
    installNode(
      nodes,
      Object.freeze({
        family: contribution.family,
        encodedKey: contribution.encodedKey,
        value: canonicalValue(contribution.family, contribution.value),
      }),
    )
  }
  return nodes
}

export const makePartitionReadGraph = (options: {
  readonly identity: PartitionIdentity
  readonly catalog: ProductReadFamilyCatalog
}): Effect.Effect<Option.Option<PartitionReadGraph>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const definitions = Option.getOrThrow(
      inspectProductReadFamilyCatalog(options.catalog),
    )
    if (definitions.length === 0) return Option.none()
    const graph = new PartitionReadGraphImplementation({
      identity: options.identity,
      generation: Object.freeze({}),
      registry: AtomRegistry.make({
        scheduleTask: (taskTree) => {
          taskTree()
          return () => {}
        },
      }),
      definitions,
      initialSourceNodes: initialSourceNodesFor(options.catalog),
      permit: yield* Semaphore.make(1),
    })
    const scope = yield* Scope.Scope
    yield* Scope.addFinalizer(scope, graph.close)
    yield* graph.initialize
    return Option.some(graph)
  })
