import { Effect, Schema } from "effect"

export type FactPosition = {
  readonly stream: number
  readonly sequence: number
}

const CLOSURE_BITS = 5
const CLOSURE_WIDTH = 1 << CLOSURE_BITS
const CLOSURE_MASK = CLOSURE_WIDTH - 1

type ClosureNode =
  | {
      readonly kind: "leaf"
      readonly sequences: ReadonlyArray<number>
      readonly count: number
    }
  | {
      readonly kind: "branch"
      readonly children: ReadonlyArray<ClosureNode | undefined>
      readonly count: number
    }

const emptySequences: ReadonlyArray<number> = Array.from(
  { length: CLOSURE_WIDTH },
  () => 0,
)
const emptyChildren: ReadonlyArray<ClosureNode | undefined> = Array.from(
  { length: CLOSURE_WIDTH },
  () => undefined,
)

const slotOf = (stream: number, level: number) =>
  (stream >>> (CLOSURE_BITS * level)) & CLOSURE_MASK

const leafWith = (sequences: ReadonlyArray<number>): ClosureNode => ({
  kind: "leaf",
  sequences,
  count: sequences.reduce(
    (count, sequence) => (sequence > 0 ? count + 1 : count),
    0,
  ),
})

const branchWith = (
  children: ReadonlyArray<ClosureNode | undefined>,
): ClosureNode => ({
  kind: "branch",
  children,
  count: children.reduce((count, child) => count + (child?.count ?? 0), 0),
})

const nodeGet = (
  node: ClosureNode | undefined,
  level: number,
  stream: number,
): number => {
  let at = node
  for (let depth = level; at !== undefined; depth -= 1) {
    const slot = slotOf(stream, depth)
    if (at.kind === "leaf") return at.sequences[slot] ?? 0
    at = at.children[slot]
  }
  return 0
}

const nodeRaised = (
  node: ClosureNode | undefined,
  level: number,
  stream: number,
  sequence: number,
): ClosureNode => {
  const slot = slotOf(stream, level)
  if (level === 0) {
    const sequences = node?.kind === "leaf" ? node.sequences : emptySequences
    if ((sequences[slot] ?? 0) >= sequence && node !== undefined) return node
    const next = [...sequences]
    next[slot] = sequence
    return leafWith(next)
  }
  const children = node?.kind === "branch" ? node.children : emptyChildren
  const child = children[slot]
  const raised = nodeRaised(child, level - 1, stream, sequence)
  if (raised === child && node !== undefined) return node
  const next = [...children]
  next[slot] = raised
  return branchWith(next)
}

const nodeMerged = (
  left: ClosureNode | undefined,
  right: ClosureNode | undefined,
): ClosureNode | undefined => {
  if (left === right || right === undefined) return left
  if (left === undefined) return right
  if (left.kind === "leaf" && right.kind === "leaf") {
    let next: Array<number> | undefined
    for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1) {
      const raised = right.sequences[slot] ?? 0
      if (raised > (left.sequences[slot] ?? 0)) {
        next ??= [...left.sequences]
        next[slot] = raised
      }
    }
    return next === undefined ? left : leafWith(next)
  }
  if (left.kind === "branch" && right.kind === "branch") {
    let next: Array<ClosureNode | undefined> | undefined
    for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1) {
      const child = left.children[slot]
      const merged = nodeMerged(child, right.children[slot])
      if (merged !== child) {
        next ??= [...left.children]
        next[slot] = merged
      }
    }
    return next === undefined ? left : branchWith(next)
  }
  return left
}

const nodeAbove = (
  node: ClosureNode | undefined,
  base: ClosureNode | undefined,
  level: number,
  offset: number,
  above: Map<number, number>,
) => {
  if (node === undefined || node === base) return
  if (node.kind === "leaf") {
    const under = base?.kind === "leaf" ? base.sequences : emptySequences
    for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1) {
      const sequence = node.sequences[slot] ?? 0
      if (sequence > (under[slot] ?? 0)) above.set(offset + slot, sequence)
    }
    return
  }
  const under = base?.kind === "branch" ? base.children : emptyChildren
  const span = CLOSURE_WIDTH ** level
  for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1)
    nodeAbove(
      node.children[slot],
      under[slot],
      level - 1,
      offset + slot * span,
      above,
    )
}

function* nodeEntries(
  node: ClosureNode | undefined,
  level: number,
  offset: number,
): Generator<[number, number]> {
  if (node === undefined) return
  if (node.kind === "leaf") {
    for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1) {
      const sequence = node.sequences[slot] ?? 0
      if (sequence > 0) yield [offset + slot, sequence]
    }
    return
  }
  const span = CLOSURE_WIDTH ** level
  for (let slot = 0; slot < CLOSURE_WIDTH; slot += 1)
    yield* nodeEntries(node.children[slot], level - 1, offset + slot * span)
}

const lifted = (node: ClosureNode | undefined, from: number, to: number) => {
  let at = node
  for (let level = from; level < to; level += 1)
    at =
      at === undefined ? undefined : branchWith([at, ...emptyChildren.slice(1)])
  return at
}

export class ClosureVector implements ReadonlyMap<number, number> {
  readonly root: ClosureNode | undefined
  readonly level: number

  constructor(root: ClosureNode | undefined, level: number) {
    this.root = root
    this.level = level
  }

  get size() {
    return this.root?.count ?? 0
  }

  get(stream: number) {
    if (stream < 0 || stream >= CLOSURE_WIDTH ** (this.level + 1))
      return undefined
    const sequence = nodeGet(this.root, this.level, stream)
    return sequence > 0 ? sequence : undefined
  }

  has(stream: number) {
    return this.get(stream) !== undefined
  }

  forEach(
    each: (
      value: number,
      key: number,
      map: ReadonlyMap<number, number>,
    ) => void,
  ) {
    for (const [stream, sequence] of this.entries())
      each(sequence, stream, this)
  }

  entries(): MapIterator<[number, number]> {
    return nodeEntries(this.root, this.level, 0)
  }

  *keys(): MapIterator<number> {
    for (const [stream] of this.entries()) yield stream
  }

  *values(): MapIterator<number> {
    for (const [, sequence] of this.entries()) yield sequence
  }

  [Symbol.iterator]() {
    return this.entries()
  }

  raised(stream: number, sequence: number): ClosureVector {
    if (sequence < 1 || (this.get(stream) ?? 0) >= sequence) return this
    let level = this.level
    while (stream >= CLOSURE_WIDTH ** (level + 1)) level += 1
    const root = lifted(this.root, this.level, level)
    return new ClosureVector(nodeRaised(root, level, stream, sequence), level)
  }

  raisedBy(other: ClosureVector): ClosureVector {
    if (other.root === undefined || other.root === this.root) return this
    if (this.root === undefined) return other
    const level = Math.max(this.level, other.level)
    const root = lifted(this.root, this.level, level)
    const merged = nodeMerged(root, lifted(other.root, other.level, level))
    return merged === root && level === this.level
      ? this
      : new ClosureVector(merged, level)
  }

  above(base: ClosureVector): ReadonlyMap<number, number> {
    const level = Math.max(this.level, base.level)
    const above = new Map<number, number>()
    nodeAbove(
      lifted(this.root, this.level, level),
      lifted(base.root, base.level, level),
      level,
      0,
      above,
    )
    return above
  }
}

const emptyClosureVector = new ClosureVector(undefined, 0)

const closureVectorOf = (entries: Iterable<readonly [number, number]>) => {
  let nodes = new Map<number, ClosureNode>()
  const leaves = new Map<number, Array<number>>()
  let lastIndex = -1
  let lastSequences: Array<number> | undefined
  for (const [stream, sequence] of entries) {
    if (sequence < 1 || stream < 0) continue
    const index = stream >>> CLOSURE_BITS
    let sequences = index === lastIndex ? lastSequences : leaves.get(index)
    if (sequences === undefined) {
      sequences = Array.from<number>({ length: CLOSURE_WIDTH }).fill(0)
      leaves.set(index, sequences)
    }
    lastIndex = index
    lastSequences = sequences
    const slot = stream & CLOSURE_MASK
    if (sequence > (sequences[slot] ?? 0)) sequences[slot] = sequence
  }
  if (leaves.size === 0) return emptyClosureVector
  let highest = 0
  for (const [index, sequences] of leaves) {
    nodes.set(index, leafWith(sequences))
    if (index > highest) highest = index
  }
  let level = 0
  while (highest > 0) {
    const children = new Map<number, Array<ClosureNode | undefined>>()
    for (const [index, node] of nodes) {
      const parent = index >>> CLOSURE_BITS
      let slots = children.get(parent)
      if (slots === undefined) {
        slots = Array.from<ClosureNode | undefined>({ length: CLOSURE_WIDTH })
        children.set(parent, slots)
      }
      slots[index & CLOSURE_MASK] = node
    }
    nodes = new Map<number, ClosureNode>()
    for (const [index, slots] of children) nodes.set(index, branchWith(slots))
    highest >>>= CLOSURE_BITS
    level += 1
  }
  return new ClosureVector(nodes.get(0), level)
}

export const closureWeight = (vector: ClosureVector, owned: number) =>
  Math.min(vector.size, (owned + 1) * CLOSURE_WIDTH * (vector.level + 1))

export type FactClosure = {
  readonly at: FactPosition
  readonly height: number
  readonly depth: number
  readonly vector: ClosureVector
  readonly owned: number
  readonly lineage: ClosureLineage | null
}

type ClosureLineage = {
  readonly baseId: string
  readonly base: FactClosure
  readonly added: ReadonlyMap<number, number>
}

export type StoredFactClosure = {
  readonly at: FactPosition
  readonly height: number
  readonly depth: number
  readonly base: string | null
  readonly added: ReadonlyMap<number, number>
}

type AdmittedFactClosure = {
  readonly closure: FactClosure
  readonly stored: StoredFactClosure
}

const FACT_CLOSURE_DEPTH = 32
const FACT_CLOSURE_WHOLE_ENTRIES = 16

const StoredFactClosureSchema = Schema.Struct({
  at: Schema.Tuple([Schema.Int, Schema.Int]),
  height: Schema.Int,
  depth: Schema.Int,
  base: Schema.NullOr(Schema.String),
  added: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
})

const decodeStoredFactClosure = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StoredFactClosureSchema),
)

export const readStoredFactClosure = (stored: string) =>
  decodeStoredFactClosure(stored).pipe(
    Effect.map(
      (decoded): StoredFactClosure => ({
        at: { stream: decoded.at[0], sequence: decoded.at[1] },
        height: decoded.height,
        depth: decoded.depth,
        base: decoded.base,
        added: new Map(decoded.added),
      }),
    ),
  )

export const writeStoredFactClosure = (stored: StoredFactClosure) =>
  JSON.stringify({
    at: [stored.at.stream, stored.at.sequence],
    height: stored.height,
    depth: stored.depth,
    base: stored.base,
    added: [...stored.added].toSorted(([left], [right]) => left - right),
  })

export const closureHolds = (vector: ClosureVector, position: FactPosition) =>
  (vector.get(position.stream) ?? 0) >= position.sequence

export const closureSize = (vector: ClosureVector) => {
  let size = 0
  for (const sequence of vector.values()) size += sequence
  return size
}

export const mergeClosures = (
  vectors: Iterable<ClosureVector>,
  positions: Iterable<FactPosition> = [],
): ClosureVector => {
  const ordered = [...vectors].toSorted((left, right) => right.size - left.size)
  if (ordered.length === 0)
    return closureVectorOf(
      [...positions].map(({ stream, sequence }) => [stream, sequence] as const),
    )
  let merged = emptyClosureVector
  for (const vector of ordered) merged = merged.raisedBy(vector)
  for (const position of positions)
    merged = merged.raised(position.stream, position.sequence)
  return merged
}

const wholeFactClosure = (stored: StoredFactClosure): FactClosure => ({
  at: stored.at,
  height: stored.height,
  depth: stored.depth,
  vector: closureVectorOf(stored.added),
  owned: stored.added.size,
  lineage: null,
})

export const composedFactClosure = (
  chain: readonly [StoredFactClosure, ...Array<StoredFactClosure>],
  base: FactClosure | null,
): FactClosure => {
  const top = chain[0]
  const levels = base === null ? chain.slice(0, -1) : chain
  const lowest = chain[chain.length - 1] ?? top
  const start = base ?? wholeFactClosure(lowest)
  const baseId = levels.at(-1)?.base ?? null
  if (levels.length === 0 || baseId === null) return start
  const added = new Map<number, number>()
  for (let index = levels.length - 1; index >= 0; index -= 1)
    for (const [stream, sequence] of levels[index]?.added ?? [])
      if (sequence > (added.get(stream) ?? 0)) added.set(stream, sequence)
  return {
    at: top.at,
    height: top.height,
    depth: top.depth,
    vector: start.vector.raisedBy(closureVectorOf(added)),
    owned: top.added.size,
    lineage: { baseId, base: start, added },
  }
}

const deltaOver = (
  closure: ClosureVector,
  other: FactClosure,
): ReadonlyArray<readonly [number, number]> | null => {
  if (closureHolds(closure, other.at)) return []
  const delta: Array<readonly [number, number]> = []
  for (let at = other; ; ) {
    if (at.lineage === null) return null
    for (const entry of at.lineage.added) delta.push(entry)
    if (closureHolds(closure, at.lineage.base.at)) return delta
    at = at.lineage.base
  }
}

const shallowerAncestor = (
  closure: FactClosure,
): readonly [string, FactClosure] | undefined => {
  let found: readonly [string, FactClosure] | undefined
  for (
    let at = closure;
    at.lineage !== null && at.depth > FACT_CLOSURE_DEPTH / 2;
    at = at.lineage.base
  )
    found = [at.lineage.baseId, at.lineage.base]
  return found !== undefined && found[1].depth + 1 < FACT_CLOSURE_DEPTH
    ? found
    : undefined
}

export const admittedFactClosure = (
  at: FactPosition,
  parents: ReadonlyMap<string, FactClosure>,
): AdmittedFactClosure => {
  const ranked = [...parents].toSorted(
    ([leftId, left], [rightId, right]) =>
      right.vector.size - left.vector.size || (leftId < rightId ? -1 : 1),
  )
  const top = ranked[0]?.[1]
  let vector = top?.vector ?? emptyClosureVector
  for (const [, other] of ranked.slice(1)) {
    const delta = top === undefined ? null : deltaOver(top.vector, other)
    if (delta === null) vector = vector.raisedBy(other.vector)
    else
      for (const [stream, sequence] of delta)
        vector = vector.raised(stream, sequence)
  }
  vector = vector.raised(at.stream, at.sequence)
  const height =
    ranked.reduce(
      (highest, [, parent]) => Math.max(highest, parent.height),
      0,
    ) + 1
  const shallower = top === undefined ? undefined : shallowerAncestor(top)
  const base = [
    ...ranked.filter(([, parent]) => parent.depth + 1 < FACT_CLOSURE_DEPTH),
    ...(top !== undefined &&
    top.depth + 1 >= FACT_CLOSURE_DEPTH &&
    shallower !== undefined
      ? [shallower]
      : []),
  ].toSorted(
    ([leftId, left], [rightId, right]) =>
      right.vector.size - left.vector.size || (leftId < rightId ? -1 : 1),
  )[0]
  if (base === undefined || vector.size <= FACT_CLOSURE_WHOLE_ENTRIES) {
    const closure = {
      at,
      height,
      depth: 0,
      vector,
      owned: vector.size,
      lineage: null,
    }
    return {
      closure,
      stored: { at, height, depth: 0, base: null, added: vector },
    }
  }
  const [baseId, baseClosure] = base
  const depth = baseClosure.depth + 1
  const added = vector.above(baseClosure.vector)
  return {
    closure: {
      at,
      height,
      depth,
      vector,
      owned: added.size,
      lineage: { baseId, base: baseClosure, added },
    },
    stored: { at, height, depth, base: baseId, added },
  }
}
