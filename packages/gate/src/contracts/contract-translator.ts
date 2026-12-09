import { Predicate } from "effect"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  CONTRACT_EVERY_ITEM,
  type ContractRule,
  ContractRuleError,
  contractPointer,
  contractPointersOverlap,
} from "@outer/gate/contracts/contract-rule"

type JsonRecord = Readonly<Record<string, GatewayUnknownValue>>
type JsonContainer = JsonRecord | ReadonlyArray<GatewayUnknownValue>
type WritableContainer =
  | Array<GatewayUnknownValue>
  | Record<string, GatewayUnknownValue>
export type ContractTravel = "up" | "down"

type Edit =
  | { readonly kind: "move"; readonly from: string; readonly to: string }
  | { readonly kind: "drop"; readonly key: string }
  | {
      readonly kind: "fill"
      readonly key: string
      readonly value: GatewayUnknownValue
    }
  | {
      readonly kind: "map"
      readonly key: string
      readonly map: (value: GatewayUnknownValue) => GatewayUnknownValue
    }

type ContractTrie = {
  readonly edits: Array<Edit>
  readonly children: Map<string, ContractTrie>
}

export type ContractChain = {
  readonly id: string
  readonly steps: ReadonlyArray<ContractTrie>
}

const internedChains = new Map<string, ContractChain>()

function isContainer(value: GatewayUnknownValue): value is JsonContainer {
  return Predicate.isObjectOrArray(value)
}

function isList(
  value: JsonContainer,
): value is ReadonlyArray<GatewayUnknownValue> {
  return Array.isArray(value)
}

function isWritableList(
  value: WritableContainer,
): value is Array<GatewayUnknownValue> {
  return Array.isArray(value)
}

function hasEntry(container: JsonContainer, key: string): boolean {
  return isList(container)
    ? /^(?:0|[1-9][0-9]*)$/u.test(key) && Number(key) < container.length
    : Object.hasOwn(container, key)
}

function entryKeys(container: JsonContainer): ReadonlyArray<string> {
  return isList(container)
    ? container.map((_, index) => String(index))
    : Object.keys(container)
}

function entry(container: JsonContainer, key: string): GatewayUnknownValue {
  return isList(container)
    ? (container[Number(key)] ?? null)
    : (container[key] ?? null)
}

function writable(container: JsonContainer): WritableContainer {
  return isList(container)
    ? [...container]
    : Object.fromEntries(Object.entries(container))
}

function setEntry(
  target: WritableContainer,
  key: string,
  value: GatewayUnknownValue,
): void {
  if (isWritableList(target)) target[Number(key)] = value
  else target[key] = value
}

function without(
  record: JsonRecord,
  key: string,
): Record<string, GatewayUnknownValue> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key),
  )
}

function applyEdit(
  container: JsonContainer,
  edit: Edit,
): WritableContainer | null {
  if (edit.kind === "map") {
    const keys =
      edit.key === CONTRACT_EVERY_ITEM
        ? entryKeys(container)
        : hasEntry(container, edit.key)
          ? [edit.key]
          : []
    let next: WritableContainer | null = null
    for (const key of keys) {
      const before = entry(container, key)
      const after = edit.map(before)
      if (after === before) continue
      next ??= writable(container)
      setEntry(next, key, after)
    }
    return next
  }
  if (isList(container)) return null
  if (edit.kind === "move")
    return Object.hasOwn(container, edit.from)
      ? {
          ...without(container, edit.from),
          [edit.to]: entry(container, edit.from),
        }
      : null
  if (edit.kind === "drop")
    return Object.hasOwn(container, edit.key)
      ? without(container, edit.key)
      : null
  return Object.hasOwn(container, edit.key)
    ? null
    : Object.fromEntries([...Object.entries(container), [edit.key, edit.value]])
}

function applyTrie(
  trie: ContractTrie,
  value: GatewayUnknownValue,
): GatewayUnknownValue {
  if (!isContainer(value)) return value
  let next: WritableContainer | null = null
  const current = (): JsonContainer => next ?? value
  for (const [token, child] of trie.children) {
    const keys =
      token === CONTRACT_EVERY_ITEM
        ? entryKeys(current())
        : hasEntry(current(), token)
          ? [token]
          : []
    for (const key of keys) {
      const before = entry(current(), key)
      const after = applyTrie(child, before)
      if (after === before) continue
      next ??= writable(value)
      setEntry(next, key, after)
    }
  }
  for (const edit of trie.edits) {
    const edited = applyEdit(current(), edit)
    if (edited !== null) next = edited
  }
  return next ?? value
}

function literalMap(
  map: Readonly<Record<string, string>>,
  travel: ContractTravel,
) {
  const pairs = new Map(
    Object.entries(map).map(([older, newer]) =>
      travel === "up" ? [older, newer] : [newer, older],
    ),
  )
  return (value: GatewayUnknownValue): GatewayUnknownValue =>
    Predicate.isString(value) ? (pairs.get(value) ?? value) : value
}

function ruleEdit(rule: ContractRule, travel: ContractTravel): Edit | null {
  const key = rule.tokens.at(-1) ?? ""
  const change = rule.change
  if (change.kind === "rename")
    return travel === "up"
      ? { kind: "move", from: key, to: change.to }
      : { kind: "move", from: change.to, to: key }
  if (change.kind === "remove")
    return travel === "up"
      ? { kind: "drop", key }
      : change.restore === undefined
        ? null
        : { kind: "fill", key, value: change.restore }
  if (change.kind === "add")
    return travel === "up"
      ? { kind: "fill", key, value: change.value }
      : { kind: "drop", key }
  if (change.kind === "default")
    return (change.requiredBy === "newer") === (travel === "up")
      ? { kind: "fill", key, value: change.value }
      : null
  if (change.kind === "literals")
    return { kind: "map", key, map: literalMap(change.map, travel) }
  if (change.kind === "transform")
    return {
      kind: "map",
      key,
      map: travel === "up" ? change.upgrade : change.downgrade,
    }
  return null
}

function touchedPointers(
  rule: ContractRule,
): ReadonlyArray<ReadonlyArray<string>> {
  const change = rule.change
  return change.kind === "rename"
    ? [rule.tokens, [...rule.tokens.slice(0, -1), change.to]]
    : [rule.tokens]
}

function assertStepCommutes(rules: ReadonlyArray<ContractRule>): void {
  const touched = rules.flatMap((rule) =>
    touchedPointers(rule).map((tokens) => ({ rule, tokens })),
  )
  for (const [index, left] of touched.entries())
    for (const right of touched.slice(index + 1))
      if (
        left.rule !== right.rule &&
        contractPointersOverlap(left.tokens, right.tokens)
      )
        throw new ContractRuleError({
          rule: right.rule.id,
          message: `Rules ${left.rule.id} and ${right.rule.id} touch ${contractPointer(left.tokens)} and ${contractPointer(right.tokens)} in the same revision, so the order they apply in would change the result.`,
        })
}

function compileStep(
  rules: ReadonlyArray<ContractRule>,
  travel: ContractTravel,
): ContractTrie {
  assertStepCommutes(rules)
  const root: ContractTrie = { edits: [], children: new Map() }
  for (const rule of rules) {
    const edit = ruleEdit(rule, travel)
    if (edit === null) continue
    let node = root
    for (const token of rule.tokens.slice(0, -1)) {
      const child = node.children.get(token) ?? {
        edits: [],
        children: new Map(),
      }
      node.children.set(token, child)
      node = child
    }
    node.edits.push(edit)
  }
  return root
}

export function assertContractTargetsUnsigned(
  rules: ReadonlyArray<ContractRule>,
  signed: ReadonlyArray<ReadonlyArray<string>>,
): void {
  for (const rule of rules)
    if (rule.change.kind !== "retire")
      for (const tokens of touchedPointers(rule))
        for (const pointer of signed)
          if (contractPointersOverlap(tokens, pointer))
            throw new ContractRuleError({
              rule: rule.id,
              message: `Rule ${rule.id} touches ${contractPointer(tokens)} of ${rule.message}, inside the signed body at ${contractPointer(pointer)}, which nothing may rewrite.`,
            })
}

export function compiledContractChain(
  revisions: ReadonlyArray<ReadonlyArray<ContractRule>>,
  travel: ContractTravel,
): ContractChain | null {
  const steps = revisions
    .map((rules) => rules.filter((rule) => rule.change.kind !== "retire"))
    .filter((step) => step.length > 0)
  if (steps.length === 0) return null
  const id = `${travel}:${steps
    .map((step) => step.map((rule) => rule.id).join("+"))
    .join(">")}`
  const chain = internedChains.get(id) ?? {
    id,
    steps: steps.map((step) => compileStep(step, travel)),
  }
  internedChains.set(id, chain)
  return chain
}

export function contractUpgradeChain(
  versions: ReadonlyArray<ReadonlyArray<ContractRule>>,
): ContractChain | null {
  return compiledContractChain(versions, "up")
}

export function contractRevisionsChain(input: {
  readonly revisions: ReadonlyArray<ReadonlyArray<ContractRule>>
  readonly upward: boolean
  readonly signed: ReadonlyArray<ReadonlyArray<string>>
}): ContractChain | null {
  assertContractTargetsUnsigned(input.revisions.flat(), input.signed)
  return compiledContractChain(input.revisions, input.upward ? "up" : "down")
}

export function translateContractValue(
  chain: ContractChain,
  value: GatewayUnknownValue,
  at: ReadonlyArray<string> = [],
): GatewayUnknownValue {
  const [token, ...rest] = at
  if (token === undefined)
    return chain.steps.reduce(
      (current, step) => applyTrie(step, current),
      value,
    )
  if (!isContainer(value) || !hasEntry(value, token)) return value
  const before = entry(value, token)
  const after = translateContractValue(chain, before, rest)
  if (after === before) return value
  const next = writable(value)
  setEntry(next, token, after)
  return next
}
