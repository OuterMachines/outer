import { Option, Predicate, Schema } from "effect"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  CONTRACT_EVERY_EVENT,
  CONTRACT_EVERY_ITEM,
  type ContractDirection,
  type ContractRule,
  ContractRuleError,
  contractPointer,
  contractPointersOverlap,
  contractSignedPointers,
} from "@outer/gate/contracts/contract-rule"
import { contractRuleRevision } from "@outer/gate/contracts/contract-revision"
import { CONTRACT_RULES } from "@outer/gate/contracts/contract-rules"
import {
  findGatewayApiOperationByRequest,
  gatewayApiComponentSchema,
  gatewayApiOperation,
  gatewayApiResponseBinding,
  gatewayApiStreamedEventSchema,
  isGatewayApiOperationId,
} from "@outer/gate/contracts/gateway-api-operations"
import { runtimeEventPayloadSchema } from "@outer/gate/contracts/runtime-event-payloads"
import {
  TreePatchSchema,
  applyTreePatch,
} from "@outer/gate/contracts/app-socket-rpc"
import {
  RuntimeRpcClientRequestSchema,
  RuntimeRpcClientResultSchemaByMethod,
  RuntimeRpcServerNotificationSchema,
} from "@outer/gate/contracts/runtime-rpc"

type JsonRecord = Readonly<Record<string, GatewayUnknownValue>>
type JsonContainer = JsonRecord | ReadonlyArray<GatewayUnknownValue>
type WritableContainer =
  | Array<GatewayUnknownValue>
  | Record<string, GatewayUnknownValue>
type Travel = "up" | "down"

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

const rulesByMessage = new Map<string, Array<ContractRule>>()
for (const rule of CONTRACT_RULES) {
  const rules = rulesByMessage.get(rule.message) ?? []
  rules.push(rule)
  rulesByMessage.set(rule.message, rules)
}

const chainsByRoute = new Map<string, ContractChain | null>()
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

function literalMap(map: Readonly<Record<string, string>>, travel: Travel) {
  const pairs = new Map(
    Object.entries(map).map(([older, newer]) =>
      travel === "up" ? [older, newer] : [newer, older],
    ),
  )
  return (value: GatewayUnknownValue): GatewayUnknownValue =>
    Predicate.isString(value) ? (pairs.get(value) ?? value) : value
}

function ruleEdit(rule: ContractRule, travel: Travel): Edit | null {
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
  travel: Travel,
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

function underParams(schema: Schema.Top) {
  return contractSignedPointers(schema)
    .filter(([first]) => first === "params")
    .map((tokens) => tokens.slice(1))
}

function httpMessageSchema(
  operationId: string,
  direction: ContractDirection,
): Schema.Top | undefined {
  if (!isGatewayApiOperationId(operationId)) return undefined
  const operation = gatewayApiOperation(operationId)
  if (direction === "request")
    return gatewayApiComponentSchema(operation.request)
  const binding = gatewayApiResponseBinding(operation)
  return (
    gatewayApiStreamedEventSchema(operation) ??
    (binding.kind === "none" || binding.kind === "unbound"
      ? undefined
      : binding.schema)
  )
}

function runtimeResultSchema(method: string): Schema.Top | undefined {
  return Object.entries(RuntimeRpcClientResultSchemaByMethod).find(
    ([name]) => name === method,
  )?.[1]
}

function messageSignedPointers(
  message: string,
  direction: ContractDirection,
): ReadonlyArray<ReadonlyArray<string>> {
  const separator = message.indexOf(":")
  const family = message.slice(0, separator)
  const name = message.slice(separator + 1)
  if (family === "http") {
    const schema = httpMessageSchema(name, direction)
    return schema === undefined ? [] : contractSignedPointers(schema)
  }
  if (family === "event") {
    const payload = runtimeEventPayloadSchema(name)
    return payload === undefined
      ? []
      : contractSignedPointers(payload).map((tokens) => [
          "properties",
          ...tokens,
        ])
  }
  if (family !== "runtime") return []
  if (direction === "request") return underParams(RuntimeRpcClientRequestSchema)
  const result = runtimeResultSchema(name)
  return [
    ...underParams(RuntimeRpcServerNotificationSchema),
    ...(result === undefined ? [] : contractSignedPointers(result)),
  ]
}

function assertUnsignedTargets(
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

function messageRules(message: string): ReadonlyArray<ContractRule> {
  const own = rulesByMessage.get(message) ?? []
  return message.startsWith(`${CONTRACT_EVERY_EVENT}:`)
    ? [...(rulesByMessage.get(CONTRACT_EVERY_EVENT) ?? []), ...own]
    : own
}

export function contractChain(input: {
  readonly message: string
  readonly direction: ContractDirection
  readonly from: number
  readonly to: number
}): ContractChain | null {
  if (input.from === input.to) return null
  const rules = messageRules(input.message).filter(
    (rule) => rule.direction === input.direction,
  )
  if (rules.length === 0) return null
  const route = `${input.message}\u0000${input.direction}\u0000${input.from}\u0000${input.to}`
  const cached = chainsByRoute.get(route)
  if (cached !== undefined) return cached
  assertUnsignedTargets(
    rules,
    messageSignedPointers(input.message, input.direction),
  )
  const travel: Travel = input.from < input.to ? "up" : "down"
  const revisions =
    travel === "up"
      ? Array.from(
          { length: input.to - input.from },
          (_, index) => input.from + 1 + index,
        )
      : Array.from(
          { length: input.from - input.to },
          (_, index) => input.from - index,
        )
  const chain = compiledChain(
    revisions.map((revision) =>
      rules.filter((rule) => contractRuleRevision(rule) === revision),
    ),
    travel,
  )
  chainsByRoute.set(route, chain)
  return chain
}

function compiledChain(
  revisions: ReadonlyArray<ReadonlyArray<ContractRule>>,
  travel: Travel,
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
  return compiledChain(versions, "up")
}

export function contractRevisionsChain(input: {
  readonly revisions: ReadonlyArray<ReadonlyArray<ContractRule>>
  readonly upward: boolean
  readonly signed: ReadonlyArray<ReadonlyArray<string>>
}): ContractChain | null {
  assertUnsignedTargets(input.revisions.flat(), input.signed)
  return compiledChain(input.revisions, input.upward ? "up" : "down")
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

export type ContractHttpRoute = {
  readonly message: string
  readonly responseAt: ReadonlyArray<string>
  readonly streamed: boolean
}

export function contractHttpRoute(input: {
  readonly method: string
  readonly pathname: string
}): ContractHttpRoute | null {
  const operation = findGatewayApiOperationByRequest(input)
  return operation === undefined
    ? null
    : {
        message: `http:${operation.operationId}`,
        responseAt:
          gatewayApiResponseBinding(operation).kind === "data" ? ["data"] : [],
        streamed: gatewayApiStreamedEventSchema(operation) !== undefined,
      }
}

const EVENT_STREAM_FRAME_END = /\r?\n\r?\n/u
const EVENT_STREAM_LINE_END = /\r?\n/u

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

export function isContractEventStream(contentType: string | null | undefined) {
  return contentType?.toLowerCase().includes("text/event-stream") === true
}

function translatedEventFrame(chain: ContractChain, frame: string): string {
  const lines = frame.split(EVENT_STREAM_LINE_END)
  const first = lines.findIndex((line) => line.startsWith("data:"))
  if (first === -1) return frame
  const decoded = decodeJsonText(
    lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).replace(/^ /u, ""))
      .join("\n"),
  )
  if (Option.isNone(decoded)) return frame
  const data = `data: ${JSON.stringify(translateContractValue(chain, decoded.value))}`
  return lines
    .flatMap((line, index) =>
      index === first ? [data] : line.startsWith("data:") ? [] : [line],
    )
    .join("\n")
}

export type ContractEventStreamTranslator = {
  readonly push: (text: string) => string
  readonly end: () => string
}

export function makeContractEventStreamTranslator(
  chain: ContractChain,
): ContractEventStreamTranslator {
  let pending = ""
  return {
    push(text) {
      const frames = `${pending}${text}`.split(EVENT_STREAM_FRAME_END)
      pending = frames.pop() ?? ""
      return frames
        .map((frame) => `${translatedEventFrame(chain, frame)}\n\n`)
        .join("")
    },
    end() {
      const rest = pending
      pending = ""
      return rest.length === 0 ? "" : translatedEventFrame(chain, rest)
    },
  }
}

type ContractSocket = "runtime" | "app"

export const APP_SOCKET_JSON_RPC_REVISION = 2
export const APP_SOCKET_FRAME_UNDECODABLE = "frame_undecodable"

export type ContractTranslatedFrame = { readonly frame: GatewayUnknownValue }

export type ContractResponseRoute = {
  readonly memo: string | null
  readonly translate: () => ContractTranslatedFrame | null
}

export type ContractSocketTranslator = {
  readonly request: (frame: GatewayUnknownValue) => GatewayUnknownValue
  readonly response: (
    frame: GatewayUnknownValue,
  ) => ContractResponseRoute | null
}

const MAX_CORRELATIONS = 4096
const JSON_RPC_SOCKET_ERROR = -32002

function field(value: GatewayUnknownValue, key: string): GatewayUnknownValue {
  return isContainer(value) && !isList(value) && Object.hasOwn(value, key)
    ? entry(value, key)
    : undefined
}

function text(value: GatewayUnknownValue): string | null {
  return Predicate.isString(value) && value.length > 0 ? value : null
}

function correlationKey(value: GatewayUnknownValue): string | null {
  return Predicate.isNumber(value) ? String(value) : text(value)
}

function record(value: GatewayUnknownValue): JsonRecord {
  return isContainer(value) && !isList(value) ? value : {}
}

function eventRoute(
  frame: GatewayUnknownValue,
  at: ReadonlyArray<string>,
): { readonly message: string; readonly eventId: string | null } | null {
  const event = at.reduce((value, token) => field(value, token), frame)
  const type = text(field(event, "type"))
  return type === null
    ? null
    : { message: `event:${type}`, eventId: text(field(event, "eventId")) }
}

type Correlation = {
  readonly method: string
  readonly legacyType: string | null
  readonly drop: boolean
}

const legacyMethods = new Map([
  ["task.subscribe", "task.follow"],
  ["task.unsubscribe", "task.unfollow"],
])

const legacyTypes = new Map(
  [...legacyMethods].map(([type, method]) => [method, type]),
)

function legacyResultOf(
  method: string,
  result: GatewayUnknownValue,
): GatewayUnknownValue {
  const fields = record(result)
  if (method === "task.follow")
    return { subscribed: true, rootId: fields["rootId"] ?? null }
  if (method === "task.unfollow")
    return { unsubscribed: true, rootId: fields["rootId"] ?? null }
  if (method === "channels.register")
    return {
      registration: {
        registered: fields["registered"] ?? true,
        channel: fields["channel"] ?? null,
      },
      eventTypes: fields["eventTypes"] ?? [],
    }
  return result
}

function rpcResultOf(
  method: string,
  data: GatewayUnknownValue,
): GatewayUnknownValue {
  const fields = record(data)
  if (method === "task.follow")
    return { followed: true, rootId: fields["rootId"] ?? null }
  if (method === "task.unfollow")
    return { unfollowed: true, rootId: fields["rootId"] ?? null }
  if (method === "channels.register")
    return {
      ...record(fields["registration"] ?? null),
      eventTypes: fields["eventTypes"] ?? [],
    }
  return data
}

function withoutType(frame: JsonRecord): JsonRecord {
  return Object.fromEntries(
    Object.entries(frame).filter(([name]) => name !== "type"),
  )
}

export function makeContractSocketTranslator(input: {
  readonly socket: ContractSocket
  readonly app: number
  readonly gateway: number
}): ContractSocketTranslator {
  const correlations = new Map<string, Correlation>()
  const pings: Array<GatewayUnknownValue> = []
  const trees = new Map<string, Schema.Json>()
  const legacyTreeSeqs = new Map<string, number>()
  let synthetic = 0
  const legacy =
    input.socket === "app" &&
    Math.min(input.app, input.gateway) < APP_SOCKET_JSON_RPC_REVISION
  const legacyGateway = legacy && input.gateway < input.app
  const rpcApp =
    legacy && !legacyGateway ? APP_SOCKET_JSON_RPC_REVISION : input.app
  const rpcGateway = legacyGateway
    ? APP_SOCKET_JSON_RPC_REVISION
    : input.gateway
  const route = `${input.socket}:${input.app}>${input.gateway}`
  const remember = (key: string | null, correlation: Correlation) => {
    if (key === null) return
    correlations.set(key, correlation)
    if (correlations.size > MAX_CORRELATIONS) {
      const oldest = correlations.keys().next()
      if (!oldest.done) correlations.delete(oldest.value)
    }
  }
  const recall = (key: string | null) => {
    if (key === null) return null
    const found = correlations.get(key) ?? null
    correlations.delete(key)
    return found
  }
  const translated = (
    message: string,
    direction: ContractDirection,
    from: number,
    to: number,
    value: GatewayUnknownValue,
    at: ReadonlyArray<string>,
  ) => {
    const chain = contractChain({ message, direction, from, to })
    return chain === null ? value : translateContractValue(chain, value, at)
  }
  const rpcRequestUp = (frame: GatewayUnknownValue) => {
    const method = text(field(frame, "method"))
    if (method === null) return frame
    return translated(
      `runtime:${method}`,
      "request",
      rpcApp,
      rpcGateway,
      frame,
      ["params"],
    )
  }
  const rpcResponseDown = (
    frame: GatewayUnknownValue,
    method: string | null,
  ) => {
    const name = text(field(frame, "method"))
    if (name === "runtime.event") {
      const event = eventRoute(frame, ["params", "event"])
      return event === null
        ? frame
        : translated(event.message, "response", rpcGateway, rpcApp, frame, [
            "params",
            "event",
          ])
    }
    if (name !== null)
      return translated(
        `runtime:${name}`,
        "response",
        rpcGateway,
        rpcApp,
        frame,
        ["params"],
      )
    return method === null || field(frame, "result") === undefined
      ? frame
      : translated(`runtime:${method}`, "response", rpcGateway, rpcApp, frame, [
          "result",
        ])
  }
  const legacyRequestUp = (
    frame: GatewayUnknownValue,
    from: number,
    to: number,
  ) => {
    const type = text(field(frame, "type"))
    return type === null
      ? frame
      : translated(`app:${type}`, "request", from, to, frame, ["payload"])
  }
  const legacyResponseRoute = (
    frame: GatewayUnknownValue,
    requestType: string | null,
    from: number,
    to: number,
  ) => {
    const name = text(field(frame, "type"))
    if (name === null) return frame
    if (name === "response")
      return requestType === null || field(frame, "ok") !== true
        ? frame
        : translated(`app:${requestType}`, "response", from, to, frame, [
            "data",
          ])
    if (name === "event" || name === "task.invocation.progress") {
      const event = eventRoute(frame, ["event"])
      return event === null
        ? frame
        : translated(event.message, "response", from, to, frame, ["event"])
    }
    return translated(`app:${name}`, "response", from, to, frame, [])
  }
  const legacyToRpcRequest = (frame: GatewayUnknownValue) => {
    const type = text(field(frame, "type"))
    if (type === null) return frame
    const given = correlationKey(field(frame, "requestId"))
    const id = given ?? `outer.legacy.${type}.${(synthetic += 1)}`
    const method = legacyMethods.get(type) ?? type
    remember(id, { method, legacyType: type, drop: given === null })
    const payload = field(frame, "payload")
    return {
      jsonrpc: "2.0",
      id,
      method,
      ...(payload === undefined ? {} : { params: payload }),
    }
  }
  const legacyTree = (params: JsonRecord) => {
    const rootId = text(params["rootId"] ?? null)
    if (rootId === null) return null
    const tree = params["tree"]
    const patch = params["patch"]
    const held =
      tree !== undefined
        ? Schema.decodeUnknownSync(Schema.Json)(tree)
        : patch !== undefined && trees.has(rootId)
          ? applyTreePatch(
              trees.get(rootId) ?? null,
              Schema.decodeUnknownSync(TreePatchSchema)(patch),
            )
          : undefined
    if (held === undefined) return null
    trees.set(rootId, held)
    return { type: "task.view", taskTree: held }
  }
  const rpcToLegacyResponse = (
    frame: GatewayUnknownValue,
    correlation: Correlation | null,
  ): JsonRecord | null => {
    const method = text(field(frame, "method"))
    if (method !== null) {
      const params = record(field(frame, "params") ?? null)
      if (method === "runtime.event")
        return { type: "event", event: params["event"] ?? null }
      if (method === "goaway")
        return { type: "goaway", reason: params["message"] ?? "goaway" }
      if (method === "task.view.change") return legacyTree(params)
      return { type: method, ...params }
    }
    const error = field(frame, "error")
    const errorData = record(field(error, "data") ?? null)
    const undecodable = errorData["code"] === APP_SOCKET_FRAME_UNDECODABLE
    if (correlation?.drop === true) {
      if (correlation.legacyType === "ping" && error === undefined)
        return { type: "pong" }
      if (!undecodable) return null
    }
    const requestId =
      correlation === null || correlation.drop
        ? {}
        : { requestId: correlationKey(field(frame, "id")) }
    if (error !== undefined)
      return {
        type: "response",
        ...requestId,
        ok: false,
        error: text(field(error, "message")) ?? "App socket request failed",
        ...(undecodable
          ? {
              code: APP_SOCKET_FRAME_UNDECODABLE,
              frame: errorData["frame"] ?? null,
            }
          : {}),
      }
    if (correlation === null) return null
    if (correlation.method === "task.unfollow") {
      const rootId = text(field(field(frame, "result"), "rootId"))
      if (rootId !== null) trees.delete(rootId)
    }
    return {
      type: "response",
      ...requestId,
      ok: true,
      data: legacyResultOf(correlation.method, field(frame, "result") ?? null),
    }
  }
  const rpcToLegacyRequest = (frame: GatewayUnknownValue) => {
    const method = text(field(frame, "method"))
    if (method === null) return frame
    const id = field(frame, "id")
    const params = field(frame, "params")
    if (method === "ping") {
      pings.push(id)
      return { type: "ping" }
    }
    remember(correlationKey(id), {
      method,
      legacyType: legacyTypes.get(method) ?? method,
      drop: method === "tool.result",
    })
    if (method === "tool.result")
      return { type: "tool.result", payload: params ?? {} }
    return {
      type: legacyTypes.get(method) ?? method,
      requestId: correlationKey(id),
      ...(params === undefined ? {} : { payload: params }),
    }
  }
  const legacyToRpcResponse = (
    frame: GatewayUnknownValue,
  ): JsonRecord | null => {
    const type = text(field(frame, "type"))
    if (type === null) return record(frame)
    const fields = record(frame)
    if (type === "response") {
      const id = correlationKey(field(frame, "requestId"))
      const correlation = recall(id)
      if (field(frame, "ok") === true)
        return correlation === null
          ? null
          : {
              jsonrpc: "2.0",
              id,
              result: rpcResultOf(correlation.method, fields["data"] ?? null),
            }
      const code = text(field(frame, "code"))
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSON_RPC_SOCKET_ERROR,
          message: text(field(frame, "error")) ?? "App socket request failed",
          ...(code === null
            ? {}
            : { data: { code, frame: fields["frame"] ?? null } }),
        },
      }
    }
    if (type === "pong") {
      const id = pings.shift()
      return id === undefined
        ? null
        : { jsonrpc: "2.0", id, result: { pong: true } }
    }
    if (type === "event")
      return {
        jsonrpc: "2.0",
        method: "runtime.event",
        params: { event: fields["event"] ?? null },
      }
    if (type === "goaway")
      return {
        jsonrpc: "2.0",
        method: "goaway",
        params: { code: "goaway", message: fields["reason"] ?? "goaway" },
      }
    if (type === "task.view") {
      const rootId = text(
        field(field(fields["taskTree"] ?? null, "root"), "rootId"),
      )
      if (rootId === null) return null
      const seq = (legacyTreeSeqs.get(rootId) ?? 0) + 1
      legacyTreeSeqs.set(rootId, seq)
      return {
        jsonrpc: "2.0",
        method: "task.view.change",
        params: { rootId, seq, tree: fields["taskTree"] ?? null },
      }
    }
    return { jsonrpc: "2.0", method: type, params: withoutType(fields) }
  }
  const memoOf = (frame: GatewayUnknownValue, at: ReadonlyArray<string>) => {
    const event = eventRoute(frame, at)
    return event?.eventId === null || event === null
      ? null
      : `${route}\u0000${event.eventId}`
  }
  return {
    request(frame) {
      if (!legacy) {
        const method = text(field(frame, "method"))
        if (method !== null)
          remember(correlationKey(field(frame, "id")), {
            method,
            legacyType: null,
            drop: false,
          })
        return rpcRequestUp(frame)
      }
      if (!legacyGateway) {
        const upgraded = legacyToRpcRequest(
          legacyRequestUp(frame, input.app, APP_SOCKET_JSON_RPC_REVISION),
        )
        return rpcRequestUp(upgraded)
      }
      const method = text(field(frame, "method"))
      const down = translated(
        `runtime:${method ?? ""}`,
        "request",
        input.app,
        APP_SOCKET_JSON_RPC_REVISION,
        frame,
        ["params"],
      )
      return legacyRequestUp(
        rpcToLegacyRequest(down),
        APP_SOCKET_JSON_RPC_REVISION,
        input.gateway,
      )
    },
    response(frame) {
      if (!legacy) {
        const name = text(field(frame, "method"))
        const memo =
          name === "runtime.event" ? memoOf(frame, ["params", "event"]) : null
        const correlation =
          name === null ? recall(correlationKey(field(frame, "id"))) : null
        return {
          memo,
          translate: () => ({
            frame: rpcResponseDown(frame, correlation?.method ?? null),
          }),
        }
      }
      if (!legacyGateway) {
        const name = text(field(frame, "method"))
        const correlation =
          name === null ? recall(correlationKey(field(frame, "id"))) : null
        const memo =
          name === "runtime.event" ? memoOf(frame, ["params", "event"]) : null
        return {
          memo,
          translate: () => {
            const legacyFrame = rpcToLegacyResponse(
              rpcResponseDown(frame, correlation?.method ?? null),
              correlation,
            )
            return legacyFrame === null
              ? null
              : {
                  frame: legacyResponseRoute(
                    legacyFrame,
                    correlation?.legacyType ?? null,
                    APP_SOCKET_JSON_RPC_REVISION,
                    input.app,
                  ),
                }
          },
        }
      }
      return {
        memo: null,
        translate: () => {
          const type = text(field(frame, "type"))
          const requestType =
            type === "response"
              ? (correlations.get(
                  correlationKey(field(frame, "requestId")) ?? "",
                )?.legacyType ?? null)
              : null
          const upgraded = legacyToRpcResponse(
            legacyResponseRoute(
              frame,
              requestType,
              input.gateway,
              APP_SOCKET_JSON_RPC_REVISION,
            ),
          )
          if (upgraded === null) return null
          const name = text(field(upgraded, "method"))
          if (name === "runtime.event") {
            const event = eventRoute(upgraded, ["params", "event"])
            return {
              frame:
                event === null
                  ? upgraded
                  : translated(
                      event.message,
                      "response",
                      APP_SOCKET_JSON_RPC_REVISION,
                      input.app,
                      upgraded,
                      ["params", "event"],
                    ),
            }
          }
          return {
            frame: translated(
              `runtime:${name ?? ""}`,
              "response",
              APP_SOCKET_JSON_RPC_REVISION,
              input.app,
              upgraded,
              ["params"],
            ),
          }
        },
      }
    },
  }
}
