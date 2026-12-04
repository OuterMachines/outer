import { fleetFactFamilyContributions } from "#outer/runtime/service"
import { createHash } from "node:crypto"
import { journalRegistry } from "#outer/journal/roster"
import {
  CONTRACT_EVERY_ITEM,
  CONTRACT_KEPT_EXACT_ANNOTATION,
  CONTRACT_SIGNED_ANNOTATION,
  KEPT_EXACT_CONTRACT_BODY,
  type ContractDirection,
  type ContractRule,
  ContractRuleError,
  ContractRevisionSchema,
  contractPointer,
  contractPointerTokens,
  contractPointersOverlap,
  contractSignedPointers,
} from "@outer/gate/contracts/contract-rule"
import {
  CONTRACT_REVISION,
  PENDING_CONTRACT_RULES,
  contractRuleRevision,
} from "@outer/gate/contracts/contract-revision"
import { CONTRACT_REVISIONS } from "@outer/gate/contracts/contract-revisions"
import { CONTRACT_RULES } from "@outer/gate/contracts/contract-rules"
import {
  contractChain,
  contractUpgradeChain,
} from "@outer/gate/contracts/contract-translation"
import { RuntimeEventEnvelopeSchema } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_PAYLOAD_SCHEMAS } from "@outer/gate/contracts/runtime-event-payloads"
import {
  FLEET_FACT_ENVELOPE_SCHEMA_VERSION,
  FleetFactCompactEnvelopeCodec,
} from "@outer/gate/contracts/fleet-fact"
import { JournalEntryBodySchema } from "@outer/gate/contracts/journal"
import {
  PEER_PROTOCOL_OLDEST,
  PEER_PROTOCOL_VERSION,
} from "@outer/gate/contracts/computer-pairing"
import {
  PEER_CALL_KINDS,
  peerCallKindsOf,
  PEER_CONTRACT_RULES,
  PEER_MUST_UNDERSTAND,
  type PeerContractRule,
  peerRequestAsked,
  PEER_WIRE_SCHEMAS,
  type PeerWireMessage,
  peerWireExactBodies,
  peerWireKeptExact,
  peerWireRefusableBodies,
  peerMessageChainProblem,
  peerRuleChainProblem,
  PEER_SENT_UNTRANSLATED,
} from "@outer/gate/contracts/peer-wire"
import {
  GATEWAY_API_COMPONENT_SCHEMAS,
  GATEWAY_API_OPERATIONS,
  GATEWAY_API_STREAMED_EVENT_SCHEMAS,
  gatewayApiResponseBinding,
  isGatewayApiBoundComponentName,
} from "@outer/gate/contracts/gateway-api-operations"
import {
  RuntimeRpcClientRequestSchema,
  RuntimeRpcClientResultSchemaByMethod,
  RuntimeRpcServerNotificationSchema,
} from "@outer/gate/contracts/runtime-rpc"
import {
  appSocketClientMessageSchema,
  appSocketServerFrameSchema,
} from "@outer/sdk/gate/transport"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Schema,
} from "effect"
import type * as SchemaAST from "effect/SchemaAST"
import { openApiComponentSchemas } from "#outer/gateway/http/openapi-schema-components"
import { certifiedTrustRecordPayloads } from "#outer/fleet/fact-admission-registry"
import {
  journalRuleTarget,
  journalUpgradeRules,
  parseJournalRecordSchemaVersion,
} from "#outer/journal/entry"
import { JOURNAL_RULES } from "#outer/journal/journal-rules"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

type Json = Schema.Json
type JsonObject = Schema.JsonObject

const CONTRACT_BASELINE_PATH =
  "packages/gate/src/contracts/contract-baseline.json"
const CONTRACT_REVISIONS_PATH =
  "packages/gate/src/contracts/contract-revisions.ts"
const JOURNAL_CONTRACTS_PATH =
  "packages/gate/src/contracts/journal-contracts.json"
const PEER_BASELINE_PATH = "packages/gate/src/contracts/peer-baseline.json"
const IN_PLACE = "in place since a build recorded this version"

const RUNTIME_REQUESTS = "contract:runtime-requests"
const RUNTIME_NOTIFICATIONS = "contract:runtime-notifications"
const RUNTIME_RESULT = "contract:runtime-result:"
const EVENT_ENVELOPE = "contract:event-envelope"
const STREAMED_EVENT = "contract:streamed-event:"
const EVENT_PAYLOAD = "contract:event-payload:"
const EVENT_MESSAGE = "event:"
const APP_CLIENT_FRAMES = "contract:app-client-frames"
const APP_SERVER_FRAMES = "contract:app-server-frames"
const SKIPPED_APP_SERVER_FRAMES = new Set([
  "response",
  "event",
  "task.invocation.progress",
])
const NOTHING: Json = { not: {} }
const JOURNAL_MESSAGE = "journal:"
const FACT_MESSAGE = "fact:"
const STORED_COMPONENT = "contract:stored:"
const PEER_MESSAGE = "peer:"
const PEER_COMPONENT = "contract:peer:"
const ANNOTATIONS = new Set([
  "description",
  "title",
  "examples",
  CONTRACT_SIGNED_ANNOTATION,
  CONTRACT_KEPT_EXACT_ANNOTATION,
])
const PROJECTION_OPTIONS = {
  includeAnnotationKey: (key: string) =>
    key === CONTRACT_SIGNED_ANNOTATION ||
    key === CONTRACT_KEPT_EXACT_ANNOTATION,
}

function storedPayloads(): ReadonlyArray<{
  readonly message: string
  readonly schema: Schema.Top
}> {
  return [
    ...journalRegistry.kinds.map((kind) => ({
      message: `${JOURNAL_MESSAGE}${kind.recordSchemaVersion}`,
      schema: kind.valueSchema,
    })),
    {
      message: `${FACT_MESSAGE}${FLEET_FACT_ENVELOPE_SCHEMA_VERSION}`,
      schema: FleetFactCompactEnvelopeCodec,
    },
    { message: `${FACT_MESSAGE}journal-entry`, schema: JournalEntryBodySchema },
    ...[
      ...certifiedTrustRecordPayloads.map((record) => ({
        ...record,
        recordFamily: "fleet_trust",
      })),
      ...fleetFactFamilyContributions.filter(
        (contribution) =>
          journalRegistry.find(
            contribution.recordFamily,
            contribution.recordSchemaVersion,
          ) === undefined,
      ),
    ].map((fact) => ({
      message: `${FACT_MESSAGE}${fact.recordFamily}:${fact.recordSchemaVersion}`,
      schema: fact.payloadSchema,
    })),
  ]
}

export const ContractProjectionSchema = Schema.Struct({
  messages: Schema.Record(Schema.String, Schema.Json),
  definitions: Schema.Record(Schema.String, Schema.Json),
  typeMessages: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  typeDefinitions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Json),
  ),
})

const ContractBaselineSchema = Schema.Struct({
  revision: ContractRevisionSchema,
  peerProtocol: Schema.Int,
  ...ContractProjectionSchema.fields,
})

const PeerBaselineFormSchema = Schema.Struct({
  landing: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  wire: Schema.String,
  type: Schema.optionalKey(Schema.String),
})
type PeerBaselineForm = typeof PeerBaselineFormSchema.Type

const PeerBaselineFileSchema = Schema.Struct({
  peerProtocol: Schema.Int,
  spoken: Schema.optionalKey(
    Schema.Array(Schema.Int).check(Schema.isMinLength(1)),
  ),
  messages: Schema.Record(Schema.String, Schema.Array(PeerBaselineFormSchema)),
  definitions: Schema.Record(Schema.String, Schema.Json),
})

type PeerBaseline = Omit<typeof PeerBaselineFileSchema.Type, "spoken"> & {
  readonly spoken: ReadonlyArray<number>
}

function withSpoken(file: typeof PeerBaselineFileSchema.Type): PeerBaseline {
  const landings = Object.values(file.messages).flatMap((forms) =>
    forms.map((form) => form.landing),
  )
  return {
    ...file,
    spoken:
      file.spoken ??
      Array.from(
        { length: Math.max(0, ...landings) + 1 },
        () => file.peerProtocol,
      ),
  }
}

type PeerBaselineView = ContractProjection & {
  readonly peerProtocol: number
  readonly spoken: number
}

type AddressedProjection = {
  readonly messages: Readonly<Record<string, Omit<PeerBaselineForm, "landing">>>
  readonly definitions: Readonly<Record<string, Json>>
}

type ContractProjection = typeof ContractProjectionSchema.Type

export type ContractBreak = {
  readonly message: string
  readonly direction: ContractDirection
  readonly pointer: string
  readonly change: string
}

export class ContractRevisionCheckError extends Schema.TaggedError<ContractRevisionCheckError>()(
  "ContractRevisionCheckError",
  { message: Schema.String },
) {}

function messageKey(message: string, direction: ContractDirection) {
  return `${message} ${direction}`
}

type ContractMessageKey = {
  readonly message: string
  readonly direction: ContractDirection
}

function splitMessageKey(key: string): ContractMessageKey {
  const index = key.lastIndexOf(" ")
  return {
    message: key.slice(0, index),
    direction: key.slice(index + 1) === "request" ? "request" : "response",
  }
}

function isObject(value: Json | undefined): value is JsonObject {
  return Predicate.isObject(value) && !Array.isArray(value)
}

function member(value: Json | undefined, key: string): Json | undefined {
  return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined
}

function list(value: Json | undefined): ReadonlyArray<Json> {
  return Array.isArray(value) ? value : []
}

function strings(value: Json | undefined): ReadonlyArray<string> {
  return list(value).filter(Predicate.isString)
}

function reference(name: string): Json {
  return { $ref: `#/components/schemas/${name}` }
}

function referenced(value: Json | undefined): string | null {
  const ref = member(value, "$ref")
  return Predicate.isString(ref) && ref.startsWith("#/components/schemas/")
    ? ref.slice("#/components/schemas/".length)
    : null
}

function resolved(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): Json | undefined {
  let current = value
  for (let depth = 0; depth < 32; depth += 1) {
    const name = referenced(current)
    if (name === null) return current
    current = definitions[name]
  }
  return current
}

function variants(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): ReadonlyArray<JsonObject> {
  const schema = resolved(value, definitions)
  if (!isObject(schema)) return []
  const alternatives = [
    ...list(member(schema, "anyOf")),
    ...list(member(schema, "oneOf")),
  ]
  return alternatives.length === 0
    ? [schema]
    : alternatives.flatMap((alternative) => variants(alternative, definitions))
}

function onlyLiteral(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): Json | undefined {
  const schema = resolved(value, definitions)
  const values = [
    ...list(member(schema, "enum")),
    ...(member(schema, "const") === undefined ? [] : [member(schema, "const")]),
  ]
  const [only] = values
  return values.length === 1 ? only : undefined
}

function singleLiteral(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): string | null {
  const only = onlyLiteral(value, definitions)
  return Predicate.isString(only) ? only : null
}

function literalKeys(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): ReadonlyArray<string> {
  const schema = resolved(value, definitions)
  return [
    ...list(member(schema, "enum")),
    ...(member(schema, "const") === undefined ? [] : [member(schema, "const")]),
  ].flatMap((literal) =>
    literal === undefined || isObject(literal) || Array.isArray(literal)
      ? []
      : [JSON.stringify(literal)],
  )
}

function splitByDiscriminator(input: {
  readonly schema: Json | undefined
  readonly discriminator: string
  readonly definitions: Readonly<Record<string, Json>>
}): ReadonlyMap<string, ReadonlyArray<JsonObject>> {
  const named = new Map<string, Array<JsonObject>>()
  for (const variant of variants(input.schema, input.definitions)) {
    const name = singleLiteral(
      member(member(variant, "properties"), input.discriminator),
      input.definitions,
    )
    if (name === null) continue
    named.set(name, [...(named.get(name) ?? []), variant])
  }
  return named
}

function oneOrUnion(schemas: ReadonlyArray<Json>): Json {
  const [only] = schemas
  return schemas.length === 1 && only !== undefined ? only : { anyOf: schemas }
}

function requestComponents() {
  return {
    ...Object.fromEntries(
      GATEWAY_API_OPERATIONS.flatMap((operation) =>
        operation.request.kind === "component" &&
        isGatewayApiBoundComponentName(operation.request.component)
          ? [
              [
                operation.request.component,
                GATEWAY_API_COMPONENT_SCHEMAS[operation.request.component],
              ],
            ]
          : [],
      ),
    ),
    [RUNTIME_REQUESTS]: RuntimeRpcClientRequestSchema,
    [APP_CLIENT_FRAMES]: appSocketClientMessageSchema,
    ...Object.fromEntries(
      storedPayloads().map((stored) => [
        `${STORED_COMPONENT}${stored.message}`,
        stored.schema,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(PEER_WIRE_SCHEMAS).map(([name, schema]) => [
        `${PEER_COMPONENT}${name}`,
        isPeerWireMessage(name) && peerWireKeptExact(name)
          ? schema.annotate(KEPT_EXACT_CONTRACT_BODY)
          : schema,
      ]),
    ),
  }
}

function payloadsOf(schemas: ReadonlyArray<JsonObject>, field: string): Json {
  return oneOrUnion(
    schemas.map(
      (schema) => member(member(schema, "properties"), field) ?? NOTHING,
    ),
  )
}

function requestMessages(definitions: Readonly<Record<string, Json>>) {
  const messages: Record<string, Json> = {}
  for (const operation of GATEWAY_API_OPERATIONS)
    if (
      operation.request.kind === "component" &&
      isGatewayApiBoundComponentName(operation.request.component)
    )
      messages[messageKey(`http:${operation.operationId}`, "request")] =
        reference(operation.request.component)
  const split = (schema: string, discriminator: string) =>
    splitByDiscriminator({
      schema: reference(schema),
      discriminator,
      definitions,
    })
  for (const [method, schemas] of split(RUNTIME_REQUESTS, "method"))
    messages[messageKey(`runtime:${method}`, "request")] = payloadsOf(
      schemas,
      "params",
    )
  for (const [type, schemas] of split(APP_CLIENT_FRAMES, "type"))
    messages[messageKey(`app:${type}`, "request")] = payloadsOf(
      schemas,
      "payload",
    )
  for (const stored of storedPayloads())
    messages[messageKey(stored.message, "request")] = reference(
      `${STORED_COMPONENT}${stored.message}`,
    )
  for (const name of Object.keys(PEER_WIRE_SCHEMAS))
    messages[messageKey(`${PEER_MESSAGE}${name}`, "request")] = reference(
      `${PEER_COMPONENT}${name}`,
    )
  return messages
}

const decodeDefinitions = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Json),
)

function projectContractMessages(): Effect.Effect<
  ContractProjection,
  Schema.SchemaError
> {
  return Effect.gen(function* () {
    const definitions = yield* decodeDefinitions(
      openApiComponentSchemas(
        {
          ...GATEWAY_API_COMPONENT_SCHEMAS,
          ...requestComponents(),
          ...Object.fromEntries(
            Object.entries(RuntimeRpcClientResultSchemaByMethod).map(
              ([method, schema]) => [`${RUNTIME_RESULT}${method}`, schema],
            ),
          ),
          [RUNTIME_NOTIFICATIONS]: RuntimeRpcServerNotificationSchema,
          [EVENT_ENVELOPE]: RuntimeEventEnvelopeSchema,
          ...Object.fromEntries(
            Object.entries(RUNTIME_EVENT_PAYLOAD_SCHEMAS).map(
              ([type, schema]) => [
                `${EVENT_PAYLOAD}${type}`,
                Schema.Struct({ properties: schema }),
              ],
            ),
          ),
          ...Object.fromEntries(
            Object.entries(GATEWAY_API_STREAMED_EVENT_SCHEMAS).map(
              ([operationId, schema]) => [
                `${STREAMED_EVENT}${operationId}`,
                schema,
              ],
            ),
          ),
          [APP_SERVER_FRAMES]: appSocketServerFrameSchema,
        },
        PROJECTION_OPTIONS,
      ),
    )
    const typeDefinitions = yield* decodeDefinitions(
      openApiComponentSchemas(
        Object.fromEntries(
          Object.entries(requestComponents()).map(([name, schema]) => [
            name,
            Schema.toType(schema),
          ]),
        ),
        PROJECTION_OPTIONS,
      ),
    )
    const messages: Record<string, Json> = requestMessages(definitions)
    for (const operation of GATEWAY_API_OPERATIONS) {
      const binding = gatewayApiResponseBinding(operation)
      if (
        binding.kind === "body" ||
        binding.kind === "envelope" ||
        binding.kind === "data"
      )
        messages[messageKey(`http:${operation.operationId}`, "response")] =
          reference(binding.component)
    }
    for (const operationId of Object.keys(GATEWAY_API_STREAMED_EVENT_SCHEMAS))
      messages[messageKey(`http:${operationId}`, "response")] = reference(
        `${STREAMED_EVENT}${operationId}`,
      )
    for (const method of Object.keys(RuntimeRpcClientResultSchemaByMethod))
      messages[messageKey(`runtime:${method}`, "response")] = reference(
        `${RUNTIME_RESULT}${method}`,
      )
    for (const [method, schemas] of splitByDiscriminator({
      schema: reference(RUNTIME_NOTIFICATIONS),
      discriminator: "method",
      definitions,
    }))
      if (method !== "runtime.event")
        messages[messageKey(`runtime:${method}`, "response")] = payloadsOf(
          schemas,
          "params",
        )
    messages[messageKey("event", "response")] = reference(EVENT_ENVELOPE)
    for (const type of Object.keys(RUNTIME_EVENT_PAYLOAD_SCHEMAS))
      messages[messageKey(`${EVENT_MESSAGE}${type}`, "response")] = reference(
        `${EVENT_PAYLOAD}${type}`,
      )
    for (const [type, schemas] of splitByDiscriminator({
      schema: reference(APP_SERVER_FRAMES),
      discriminator: "type",
      definitions,
    }))
      if (!SKIPPED_APP_SERVER_FRAMES.has(type))
        messages[messageKey(`app:${type}`, "response")] = oneOrUnion(schemas)
    for (const kind of journalRegistry.kinds)
      for (const older of kind.recordSchemaVersions.slice(1))
        messages[messageKey(`${JOURNAL_MESSAGE}${older}`, "request")] = {
          readAs: `${JOURNAL_MESSAGE}${kind.recordSchemaVersion}`,
        }
    return {
      messages,
      definitions,
      typeMessages: requestMessages(typeDefinitions),
      typeDefinitions,
    }
  })
}

type Kinds = {
  readonly any: boolean
  readonly open: ReadonlySet<string>
  readonly literals: ReadonlyMap<string, string>
  readonly objects: ReadonlyArray<JsonObject>
  readonly arrays: ReadonlyArray<Json>
}

const JSON_TYPES = [
  "string",
  "number",
  "integer",
  "boolean",
  "null",
  "object",
  "array",
] as const

function jsonType(value: Json): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  if (Predicate.isNumber(value))
    return Number.isInteger(value) ? "integer" : "number"
  return typeof value
}

function kindsOf(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): Kinds {
  const open = new Set<string>()
  const literals = new Map<string, string>()
  let any = false
  const objects: Array<JsonObject> = []
  const arrays: Array<Json> = []
  for (const variant of variants(value, definitions)) {
    if (member(variant, "not") !== undefined) continue
    const declared = member(variant, "type")
    const variantTypes = Predicate.isString(declared)
      ? [declared]
      : strings(declared)
    const enumerated = [
      ...list(member(variant, "enum")),
      ...(member(variant, "const") === undefined
        ? []
        : [member(variant, "const")]),
    ]
    const looksObject =
      member(variant, "properties") !== undefined ||
      member(variant, "additionalProperties") !== undefined ||
      member(variant, "patternProperties") !== undefined
    if (variantTypes.length === 0 && enumerated.length === 0 && !looksObject) {
      any = true
      continue
    }
    if (enumerated.length > 0) {
      for (const literal of enumerated)
        if (literal !== undefined)
          literals.set(JSON.stringify(literal), jsonType(literal))
      continue
    }
    for (const type of variantTypes.length > 0 ? variantTypes : ["object"])
      open.add(type)
    if (variantTypes.includes("object") || looksObject) objects.push(variant)
    if (variantTypes.includes("array"))
      arrays.push(
        member(variant, "items") ??
          oneOrUnion(list(member(variant, "prefixItems"))),
      )
  }
  return { any, open, literals, objects, arrays }
}

function lostValues(
  accepting: Kinds,
  accepted: Kinds,
  literal: string,
): ReadonlyArray<string> {
  if (accepting.any) return []
  if (accepted.any) return ["type change: accepts fewer values"]
  const takes = (type: string) =>
    accepting.open.has(type) ||
    (type === "integer" && accepting.open.has("number"))
  return [
    ...JSON_TYPES.filter((type) => accepted.open.has(type) && !takes(type)).map(
      (type) => `type change: no longer takes ${type}`,
    ),
    ...[...accepted.literals]
      .filter(([text, type]) => !accepting.literals.has(text) && !takes(type))
      .map(([text]) => `${literal} ${text}`),
  ]
}

type Comparison = {
  readonly message: string
  readonly direction: ContractDirection
  readonly old: Readonly<Record<string, Json>>
  readonly current: Readonly<Record<string, Json>>
  readonly breaks: Array<ContractBreak>
  readonly seen: Set<string>
  readonly constraintsOnly?: boolean
  readonly ignoresUnknown?: boolean
}

const TIGHTENED = "tightened request constraint"
const WIDENED_LITERAL = "widened literal"
const WIDENED_RESPONSE_LITERAL = "widened response literal"

function report(
  comparison: Comparison,
  tokens: ReadonlyArray<string>,
  change: string,
) {
  if (comparison.constraintsOnly === true && !change.startsWith(TIGHTENED))
    return
  comparison.breaks.push({
    message: comparison.message,
    direction: comparison.direction,
    pointer: contractPointer(tokens),
    change,
  })
}

type ObjectFields = {
  readonly properties: Readonly<Record<string, Json>>
  readonly required: ReadonlySet<string>
  readonly rest: Json | undefined
}

function objectFields(
  object: JsonObject,
  definitions: Readonly<Record<string, Json>>,
): ObjectFields {
  const parts = [
    object,
    ...list(member(object, "allOf"))
      .map((part) => resolved(part, definitions))
      .filter(isObject),
  ]
  const properties: Record<string, Json> = {}
  const required = new Set<string>()
  let rest: Json | undefined
  for (const part of parts) {
    const own = member(part, "properties")
    if (isObject(own)) Object.assign(properties, own)
    for (const name of strings(member(part, "required"))) required.add(name)
    const additional = member(part, "additionalProperties")
    if (additional !== undefined && additional !== false) rest = additional
    const patterns = member(part, "patternProperties")
    if (isObject(patterns))
      rest = oneOrUnion(Object.values(patterns).filter(isObject))
  }
  return { properties, required, rest }
}

function compareObjects(
  comparison: Comparison,
  tokens: ReadonlyArray<string>,
  old: JsonObject,
  current: JsonObject,
) {
  const before = objectFields(old, comparison.old)
  const after = objectFields(current, comparison.current)
  const request = comparison.direction === "request"
  for (const [name, schema] of Object.entries(before.properties)) {
    const field = [...tokens, name]
    const kept = after.properties[name]
    if (kept === undefined) {
      if (after.rest !== undefined)
        compare(comparison, field, schema, after.rest)
      else if (comparison.ignoresUnknown !== true || before.required.has(name))
        report(comparison, field, "removed field")
      continue
    }
    if (request && after.required.has(name) && !before.required.has(name))
      report(comparison, field, "optional made required")
    if (!request && before.required.has(name) && !after.required.has(name))
      report(comparison, field, "required made optional")
    compare(comparison, field, schema, kept)
  }
  if (request)
    for (const name of after.required)
      if (before.properties[name] === undefined)
        report(comparison, [...tokens, name], "new required request field")
  if (before.rest !== undefined && after.rest !== undefined)
    compare(comparison, [...tokens, "*"], before.rest, after.rest)
}

function discriminatorsOf(
  objects: ReadonlyArray<JsonObject>,
  definitions: Readonly<Record<string, Json>>,
): ReadonlySet<string> {
  const [first] = objects
  if (first === undefined) return new Set()
  return new Set(
    Object.keys(objectFields(first, definitions).properties).filter((name) => {
      const each = objects.map((object) =>
        literalKeys(
          objectFields(object, definitions).properties[name],
          definitions,
        ),
      )
      const all = each.flat()
      return (
        each.every((keys) => keys.length > 0) &&
        new Set(all).size === all.length
      )
    }),
  )
}

function declaredPaths(
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  prefix: ReadonlyArray<string> = [],
  found: Map<string, ReadonlyArray<string>> = new Map(),
): ReadonlyMap<string, ReadonlyArray<string>> {
  if (prefix.length > 12) return found
  for (const variant of variants(schema, definitions)) {
    for (const [name, field] of Object.entries(
      objectFields(variant, definitions).properties,
    )) {
      const path = [...prefix, name]
      const key = JSON.stringify(path)
      if (found.has(key)) continue
      found.set(key, path)
      declaredPaths(field, definitions, path, found)
    }
    const rest = objectFields(variant, definitions).rest
    for (const inner of [member(variant, "items"), rest])
      if (isObject(inner))
        declaredPaths(
          inner,
          definitions,
          [...prefix, CONTRACT_EVERY_ITEM],
          found,
        )
  }
  return found
}

function compareObjectVariants(
  comparison: Comparison,
  tokens: ReadonlyArray<string>,
  old: ReadonlyArray<JsonObject>,
  current: ReadonlyArray<JsonObject>,
) {
  const [onlyOld] = old
  const [onlyCurrent] = current
  if (old.length === 1 && current.length === 1 && onlyOld && onlyCurrent) {
    compareObjects(comparison, tokens, onlyOld, onlyCurrent)
    return
  }
  const shared = discriminatorsOf(current, comparison.current)
  const discriminator =
    [...discriminatorsOf(old, comparison.old)].find((name) =>
      shared.has(name),
    ) ?? null
  if (discriminator === null) {
    if (comparison.ignoresUnknown === true && old.length === current.length) {
      const partners = pairedMembers(
        old,
        comparison.old,
        current,
        comparison.current,
      )
      old.forEach((object, index) => {
        const kept = partners[index]
        if (kept === undefined) return
        compareObjects(comparison, tokens, object, kept)
        const had = declaredPaths(object, comparison.old)
        const others = old
          .filter((_, other) => other !== index)
          .map((other) => declaredPaths(other, comparison.old))
        for (const [key, path] of declaredPaths(kept, comparison.current))
          if (!had.has(key) && others.some((paths) => paths.has(key)))
            report(
              comparison,
              [...tokens, ...path],
              "field another member of the union declares",
            )
      })
    } else if (
      comparison.message.startsWith(PEER_MESSAGE)
        ? !sameMembers(
            old,
            comparison.old,
            current,
            comparison.current,
            new Set(),
          )
        : JSON.stringify(old) !== JSON.stringify(current)
    )
      report(comparison, tokens, "type change")
    return
  }
  const named = (
    objects: ReadonlyArray<JsonObject>,
    definitions: Readonly<Record<string, Json>>,
  ) =>
    new Map(
      objects.flatMap((object) =>
        literalKeys(
          objectFields(object, definitions).properties[discriminator],
          definitions,
        ).map((name) => [name, object] as const),
      ),
    )
  const before = named(old, comparison.old)
  const after = named(current, comparison.current)
  for (const [name, object] of before) {
    const kept = after.get(name)
    if (kept !== undefined) compareObjects(comparison, tokens, object, kept)
    else if (comparison.direction === "request")
      report(comparison, [...tokens, discriminator], `narrowed literal ${name}`)
  }
  if (comparison.direction === "response")
    for (const name of after.keys())
      if (!before.has(name))
        report(
          comparison,
          [...tokens, discriminator],
          `${WIDENED_LITERAL} ${name}`,
        )
}

type Bound = {
  readonly keyword: string
  readonly value: number
  readonly exclusive: boolean
}

type Constraints = {
  readonly lower: ReadonlyMap<string, Bound>
  readonly upper: ReadonlyMap<string, Bound>
  readonly patterns: ReadonlySet<string>
  readonly multipleOf: number | undefined
}

const BOUNDS = [
  { keyword: "minLength", measure: "length", side: "lower" },
  { keyword: "minItems", measure: "items", side: "lower" },
  { keyword: "minProperties", measure: "properties", side: "lower" },
  { keyword: "minimum", measure: "value", side: "lower" },
  { keyword: "exclusiveMinimum", measure: "value", side: "lower" },
  { keyword: "maxLength", measure: "length", side: "upper" },
  { keyword: "maxItems", measure: "items", side: "upper" },
  { keyword: "maxProperties", measure: "properties", side: "upper" },
  { keyword: "maximum", measure: "value", side: "upper" },
  { keyword: "exclusiveMaximum", measure: "value", side: "upper" },
] as const

const UNCONSTRAINED: Constraints = {
  lower: new Map(),
  upper: new Map(),
  patterns: new Set(),
  multipleOf: undefined,
}

function boundIsTighter(
  candidate: Bound,
  than: Bound | undefined,
  side: "lower" | "upper",
): boolean {
  if (than === undefined) return true
  if (candidate.value !== than.value)
    return side === "lower"
      ? candidate.value > than.value
      : candidate.value < than.value
  return candidate.exclusive && !than.exclusive
}

function ownConstraints(
  schema: JsonObject,
  inherited: Constraints,
): Constraints {
  const sides = { lower: inherited.lower, upper: inherited.upper }
  for (const { keyword, measure, side } of BOUNDS) {
    const value = member(schema, keyword)
    if (!Predicate.isNumber(value)) continue
    const bound = { keyword, value, exclusive: keyword.startsWith("exclusive") }
    if (boundIsTighter(bound, sides[side].get(measure), side))
      sides[side] = new Map([...sides[side], [measure, bound]])
  }
  const pattern = member(schema, "pattern")
  const multiple = member(schema, "multipleOf")
  return {
    ...sides,
    patterns: Predicate.isString(pattern)
      ? new Set([...inherited.patterns, pattern])
      : inherited.patterns,
    multipleOf: Predicate.isNumber(multiple) ? multiple : inherited.multipleOf,
  }
}

function constraintGroup(type: string): string {
  return type === "integer" ? "number" : type
}

function constraintsByType(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  inherited: Constraints = UNCONSTRAINED,
  depth = 0,
): ReadonlyMap<string, ReadonlyArray<Constraints>> {
  const found = new Map<string, Array<Constraints>>()
  const schema = resolved(value, definitions)
  if (!isObject(schema) || depth > 16) return found
  const own = [
    schema,
    ...list(member(schema, "allOf"))
      .map((part) => resolved(part, definitions))
      .filter(isObject),
  ].reduce((constraints, part) => ownConstraints(part, constraints), inherited)
  const alternatives = [
    ...list(member(schema, "anyOf")),
    ...list(member(schema, "oneOf")),
  ]
  if (alternatives.length > 0) {
    for (const alternative of alternatives)
      for (const [type, constraints] of constraintsByType(
        alternative,
        definitions,
        own,
        depth + 1,
      ))
        found.set(type, [...(found.get(type) ?? []), ...constraints])
    return found
  }
  if (
    member(schema, "enum") !== undefined ||
    member(schema, "const") !== undefined
  )
    return found
  const declared = member(schema, "type")
  for (const type of Predicate.isString(declared)
    ? [declared]
    : strings(declared))
    found.set(constraintGroup(type), [
      ...(found.get(constraintGroup(type)) ?? []),
      own,
    ])
  return found
}

function isMultipleOf(value: number, divisor: number): boolean {
  const quotient = value / divisor
  return Math.abs(quotient - Math.round(quotient)) < 1e-9
}

function described(bound: Bound | undefined): string {
  return bound === undefined ? "none" : `${bound.keyword} ${bound.value}`
}

function tightenings(current: Constraints, old: Constraints) {
  const changes: Array<string> = []
  for (const side of ["lower", "upper"] as const)
    for (const [measure, bound] of current[side])
      if (boundIsTighter(bound, old[side].get(measure), side))
        changes.push(
          `${TIGHTENED}: ${described(old[side].get(measure))} to ${described(bound)}`,
        )
  for (const pattern of current.patterns)
    if (!old.patterns.has(pattern))
      changes.push(`${TIGHTENED}: new pattern ${pattern}`)
  if (
    current.multipleOf !== undefined &&
    (old.multipleOf === undefined ||
      !isMultipleOf(old.multipleOf, current.multipleOf))
  )
    changes.push(
      `${TIGHTENED}: multipleOf ${old.multipleOf ?? "none"} to multipleOf ${current.multipleOf}`,
    )
  return changes
}

function tightenedConstraints(
  comparison: Comparison,
  old: Json | undefined,
  current: Json | undefined,
): ReadonlyArray<string> {
  return tightenedBetween(
    constraintsByType(old, comparison.old),
    constraintsByType(current, comparison.current),
  )
}

const LOOSENED = "loosened constraint an older computer refuses"

function loosenedWording(tightened: string): string {
  const change = tightened.startsWith(`${TIGHTENED}: `)
    ? tightened.slice(TIGHTENED.length + 2)
    : tightened
  if (change.startsWith("new pattern "))
    return `${LOOSENED}: pattern ${change.slice("new pattern ".length)} dropped`
  const at = change.lastIndexOf(" to ")
  if (at < 0) return `${LOOSENED}: ${change}`
  const [narrower, wider] = [change.slice(0, at), change.slice(at + 4)]
  return `${LOOSENED}: ${wider} to ${narrower}`
}

function loosenedConstraints(
  comparison: Comparison,
  old: Json | undefined,
  current: Json | undefined,
): ReadonlyArray<string> {
  return tightenedBetween(
    constraintsByType(current, comparison.current),
    constraintsByType(old, comparison.old),
  ).map(loosenedWording)
}

function tightenedBetween(
  before: ReturnType<typeof constraintsByType>,
  after: ReturnType<typeof constraintsByType>,
): ReadonlyArray<string> {
  const changes = new Set<string>()
  for (const [type, olders] of before) {
    const newers = after.get(type)
    if (newers === undefined) continue
    for (const older of olders) {
      const options = newers.map((newer) => tightenings(newer, older))
      if (options.every((option) => option.length > 0))
        for (const change of options.reduce((fewest, option) =>
          option.length < fewest.length ? option : fewest,
        ))
          changes.add(change)
    }
  }
  return [...changes]
}

function compare(
  comparison: Comparison,
  tokens: ReadonlyArray<string>,
  old: Json | undefined,
  current: Json | undefined,
) {
  const visit = `${contractPointer(tokens)}\u0000${referenced(old) ?? ""}\u0000${referenced(current) ?? ""}`
  if (referenced(old) !== null && referenced(current) !== null) {
    if (comparison.seen.has(visit)) return
    comparison.seen.add(visit)
  }
  if (tokens.length > 64) return
  const before = kindsOf(old, comparison.old)
  const after = kindsOf(current, comparison.current)
  const lost =
    comparison.direction === "request"
      ? [
          ...lostValues(after, before, "narrowed request literal"),
          ...tightenedConstraints(comparison, old, current),
        ]
      : [
          ...lostValues(before, after, WIDENED_RESPONSE_LITERAL),
          ...(comparison.ignoresUnknown === true
            ? loosenedConstraints(comparison, old, current)
            : []),
        ]
  for (const change of lost) report(comparison, tokens, change)
  if (before.objects.length > 0 && after.objects.length > 0)
    compareObjectVariants(comparison, tokens, before.objects, after.objects)
  const [oldItems] = before.arrays
  const [currentItems] = after.arrays
  if (oldItems !== undefined && currentItems !== undefined)
    compare(comparison, [...tokens, "*"], oldItems, currentItems)
}

function typeConstraintBreaks(
  message: string,
  baseline: ContractProjection,
  current: ContractProjection,
  oldKey: string,
  keptKey: string,
): ReadonlyArray<ContractBreak> {
  const old = baseline.typeMessages?.[oldKey]
  const kept = current.typeMessages?.[keptKey]
  if (old === undefined || kept === undefined) return []
  const breaks: Array<ContractBreak> = []
  compare(
    {
      message,
      direction: "request",
      old: baseline.typeDefinitions ?? {},
      current: current.typeDefinitions ?? {},
      breaks,
      seen: new Set(),
      constraintsOnly: true,
    },
    [],
    old,
    kept,
  )
  return breaks
}

function distinctBreaks(
  breaks: ReadonlyArray<ContractBreak>,
): Array<ContractBreak> {
  return [
    ...new Map(
      breaks.map((broken) => [
        `${broken.message}\u0000${broken.direction}\u0000${broken.pointer}\u0000${broken.change}`,
        broken,
      ]),
    ).values(),
  ]
}

function breakingContractChanges(
  baseline: ContractProjection,
  current: ContractProjection,
): ReadonlyArray<ContractBreak> {
  const breaks: Array<ContractBreak> = []
  for (const [key, schema] of Object.entries(baseline.messages)) {
    const { message, direction } = splitMessageKey(key)
    if (isStoredMessage(message) || message.startsWith(PEER_MESSAGE)) continue
    const kept = current.messages[key]
    if (kept === undefined) {
      breaks.push({ message, direction, pointer: "", change: "removed" })
      continue
    }
    compare(
      {
        message,
        direction,
        old: baseline.definitions,
        current: current.definitions,
        breaks,
        seen: new Set(),
      },
      [],
      schema,
      kept,
    )
    if (direction === "request")
      breaks.push(...typeConstraintBreaks(message, baseline, current, key, key))
  }
  return distinctBreaks(breaks)
}

const COLUMN_MESSAGE = "column:"
const COLUMN_COMPONENT = "contract:column:"

export function projectStoredColumns(
  columns: Readonly<Record<string, Schema.Top>>,
) {
  return Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Json))(
    openApiComponentSchemas(
      Object.fromEntries(
        Object.entries(columns).map(([column, schema]) => [
          `${COLUMN_COMPONENT}${column}`,
          schema,
        ]),
      ),
    ),
  ).pipe(
    Effect.map(
      (definitions): ContractProjection => ({
        messages: Object.fromEntries(
          Object.keys(columns).map((column) => [
            messageKey(`${COLUMN_MESSAGE}${column}`, "request"),
            reference(`${COLUMN_COMPONENT}${column}`),
          ]),
        ),
        definitions,
      }),
    ),
  )
}

export function breakingStoredColumnChanges(
  baseline: ContractProjection,
  current: ContractProjection,
) {
  return breakingContractChanges(baseline, current).map((broken) => ({
    column: broken.message.slice(COLUMN_MESSAGE.length),
    pointer: broken.pointer,
    change: broken.change,
  }))
}

function isStoredMessage(message: string) {
  return message.startsWith(JOURNAL_MESSAGE) || message.startsWith(FACT_MESSAGE)
}

const NAMED_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
])
const UNORDERED_WORDS = new Set(["required", "enum"])
const UNORDERED_SCHEMAS = new Set(["anyOf", "oneOf"])

function sameWords(old: Json | undefined, current: Json | undefined): boolean {
  if (!Array.isArray(old) || !Array.isArray(current))
    return canonicalJson(old ?? null) === canonicalJson(current ?? null)
  const sorted = (words: ReadonlyArray<Json>) =>
    words.map((word) => canonicalJson(word)).sort()
  return JSON.stringify(sorted(old)) === JSON.stringify(sorted(current))
}

function pairedMembers<A extends Json>(
  old: ReadonlyArray<A>,
  oldDefinitions: Readonly<Record<string, Json>>,
  current: ReadonlyArray<A>,
  currentDefinitions: Readonly<Record<string, Json>>,
): ReadonlyArray<A | undefined> {
  const taken = new Set<number>()
  const partners = old.map((member) => {
    const match = current.findIndex(
      (candidate, at) =>
        !taken.has(at) &&
        sameSchema(member, oldDefinitions, candidate, currentDefinitions),
    )
    if (match < 0) return undefined
    taken.add(match)
    return current[match]
  })
  const rest = current.filter((_, at) => !taken.has(at))
  return partners.map((partner) => partner ?? rest.shift())
}

function sameMembers(
  old: ReadonlyArray<Json>,
  oldDefinitions: Readonly<Record<string, Json>>,
  current: ReadonlyArray<Json>,
  currentDefinitions: Readonly<Record<string, Json>>,
  seen: Set<string>,
): boolean {
  if (old.length !== current.length) return false
  const taken = new Set<number>()
  return old.every((member) => {
    const match = current.findIndex(
      (candidate, at) =>
        !taken.has(at) &&
        sameSchema(
          member,
          oldDefinitions,
          candidate,
          currentDefinitions,
          new Set(seen),
        ),
    )
    if (match < 0) return false
    taken.add(match)
    return true
  })
}

function sameSchema(
  old: Json | undefined,
  oldDefinitions: Readonly<Record<string, Json>>,
  current: Json | undefined,
  currentDefinitions: Readonly<Record<string, Json>>,
  seen: Set<string> = new Set(),
  named = false,
): boolean {
  const oldName = referenced(old)
  const currentName = referenced(current)
  if (oldName !== null || currentName !== null) {
    const pair = `${oldName ?? ""}\u0000${currentName ?? ""}`
    if (seen.has(pair)) return true
    seen.add(pair)
    return sameSchema(
      oldName === null ? old : oldDefinitions[oldName],
      oldDefinitions,
      currentName === null ? current : currentDefinitions[currentName],
      currentDefinitions,
      seen,
    )
  }
  if (Array.isArray(old) || Array.isArray(current))
    return (
      Array.isArray(old) &&
      Array.isArray(current) &&
      old.length === current.length &&
      old.every((item, index) =>
        sameSchema(
          item,
          oldDefinitions,
          current[index],
          currentDefinitions,
          seen,
        ),
      )
    )
  if (isObject(old) && isObject(current)) {
    const keys = (value: JsonObject) =>
      Object.keys(value)
        .filter((key) => named || !ANNOTATIONS.has(key))
        .sort()
    const oldKeys = keys(old)
    return (
      JSON.stringify(oldKeys) === JSON.stringify(keys(current)) &&
      oldKeys.every((key) =>
        !named && UNORDERED_WORDS.has(key)
          ? sameWords(old[key], current[key])
          : !named && UNORDERED_SCHEMAS.has(key)
            ? sameMembers(
                list(old[key]),
                oldDefinitions,
                list(current[key]),
                currentDefinitions,
                seen,
              )
            : sameSchema(
                old[key],
                oldDefinitions,
                current[key],
                currentDefinitions,
                seen,
                !named && NAMED_MAPS.has(key),
              ),
      )
    )
  }
  return old === current
}

function storedComparison(
  message: string,
  baseline: ContractProjection,
  current: ContractProjection,
  direction: ContractDirection,
  breaks: Array<ContractBreak>,
): Comparison {
  return {
    message,
    direction,
    old: baseline.definitions,
    current: current.definitions,
    breaks,
    seen: new Set(),
  }
}

type SameVersionChanges = {
  readonly breaks: ReadonlyArray<ContractBreak>
  readonly unreadable: ReadonlySet<ContractBreak>
}

function sameVersionBreaks(
  message: string,
  baseline: ContractProjection,
  current: ContractProjection,
  old: Json,
  kept: Json,
  at: string,
): SameVersionChanges {
  const found = {
    request: new Array<ContractBreak>(),
    response: new Array<ContractBreak>(),
  }
  for (const direction of ["request", "response"] as const)
    compare(
      storedComparison(message, baseline, current, direction, found[direction]),
      [],
      old,
      kept,
    )
  const key = messageKey(message, "request")
  found.request.push(
    ...typeConstraintBreaks(message, baseline, current, key, key),
    ...typeConstraintBreaks(message, current, baseline, key, key).map(
      (broken) => ({ ...broken, change: loosenedWording(broken.change) }),
    ),
  )
  const keyOf = (broken: ContractBreak) =>
    `${broken.pointer}\u0000${broken.change}`
  const changed = new Map(
    [...found.request, ...found.response].map((broken) => [
      keyOf(broken),
      {
        ...broken,
        direction: "request" as const,
        change: `${broken.change}, ${at}`,
      },
    ]),
  )
  if (
    changed.size === 0 &&
    !(
      sameSchema(old, baseline.definitions, kept, current.definitions) &&
      sameTypeSide(baseline, current, key)
    )
  )
    return {
      breaks: [
        {
          message,
          direction: "request",
          pointer: "",
          change: `contract changed ${at}`,
        },
      ],
      unreadable: new Set(),
    }
  const unreadable = new Set(found.request.map(keyOf))
  return {
    breaks: [...changed.values()],
    unreadable: new Set(
      [...changed].flatMap(([key, broken]) =>
        unreadable.has(key) ? [broken] : [],
      ),
    ),
  }
}

function sameTypeSide(
  baseline: ContractProjection,
  current: ContractProjection,
  key: string,
): boolean {
  const old = baseline.typeMessages?.[key]
  const kept = current.typeMessages?.[key]
  return (
    old === undefined ||
    kept === undefined ||
    sameSchema(
      old,
      baseline.typeDefinitions ?? {},
      kept,
      current.typeDefinitions ?? {},
    )
  )
}

const AT_SAME_VERSION = "at the same version"

function insideSigned(
  pointer: string,
  signed: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  const tokens = contractPointerTokens(pointer)
  return signed.some(
    (body) =>
      body.length <= tokens.length &&
      contractPointersOverlap(body, tokens.slice(0, body.length)),
  )
}

function readAsOf(schema: Json | undefined): string | null {
  const readAs = member(schema, "readAs")
  return Predicate.isString(readAs) ? readAs : null
}

type StoredDataChanges = {
  readonly breaks: ReadonlyArray<ContractBreak>
  readonly uncovered: ReadonlyArray<ContractBreak>
  readonly covered: ReadonlyArray<ContractBreak>
}

type SignedChangedSinceRecord = (
  message: string,
  kept: Json,
  signed: ReadonlyArray<ReadonlyArray<string>>,
) => boolean

function journalBreaks(
  message: string,
  schema: Json,
  baseline: ContractProjection,
  current: ContractProjection,
  peerProtocolMoved: boolean,
  signedChangedSinceRecord: SignedChangedSinceRecord,
): StoredDataChanges {
  const sealed = parseJournalRecordSchemaVersion(
    message.slice(JOURNAL_MESSAGE.length),
  )
  const kind = journalRegistry.kinds.find(
    (candidate) => candidate.kind === sealed?.kind,
  )
  const broken = (change: string, pointer = ""): ContractBreak => ({
    message,
    direction: "request",
    pointer,
    change,
  })
  if (sealed === null || kind === undefined) {
    const removed = broken("removed")
    return { breaks: [removed], uncovered: [removed], covered: [] }
  }
  if (readAsOf(schema) !== null) {
    if (
      kind.recordSchemaVersions.includes(message.slice(JOURNAL_MESSAGE.length))
    )
      return { breaks: [], uncovered: [], covered: [] }
    const unread = broken(
      `entries of this version are no longer read at ${kind.recordSchemaVersion}`,
    )
    return { breaks: [unread], uncovered: [unread], covered: [] }
  }
  const currentMessage = `${JOURNAL_MESSAGE}${kind.recordSchemaVersion}`
  const kept = current.messages[messageKey(currentMessage, "request")]
  if (kept === undefined || kind.version < sealed.version) {
    const removed = broken("removed")
    return { breaks: [removed], uncovered: [removed], covered: [] }
  }
  if (kind.version === sealed.version) {
    const changed = sameVersionBreaks(
      message,
      baseline,
      current,
      schema,
      kept,
      AT_SAME_VERSION,
    )
    if (!peerProtocolMoved)
      return { breaks: changed.breaks, uncovered: changed.breaks, covered: [] }
    const signed = signedPointersIn(kept, current.definitions)
    const recordedSince = signedChangedSinceRecord(message, kept, signed)
    if (changed.breaks.length === 0 && !recordedSince)
      return { breaks: [], uncovered: [], covered: [] }
    const bumped = (broken: ContractBreak) =>
      !recordedSince &&
      !changed.unreadable.has(broken) &&
      insideSigned(broken.pointer, signed)
    const since = recordedSince
      ? [
          broken(
            `a signed body changed since the peer wire baseline recorded it, ${AT_SAME_PEER_PROTOCOL}`,
          ),
        ]
      : []
    return {
      breaks: [...changed.breaks, ...since],
      uncovered: [
        ...changed.breaks.filter((broken) => !bumped(broken)),
        ...since,
      ],
      covered: changed.breaks.filter(bumped),
    }
  }
  const steps = Array.from(
    { length: kind.version - sealed.version },
    (_, index) => sealed.version + 1 + index,
  )
  const ruleless = steps
    .filter((version) => journalUpgradeRules(kind.kind, version).length === 0)
    .map((version) =>
      broken(`version ${version} has no rule from version ${version - 1}`),
    )
  const found: Array<ContractBreak> = []
  compare(
    storedComparison(message, baseline, current, "request", found),
    [],
    schema,
    kept,
  )
  const changes = distinctBreaks([
    ...found,
    ...typeConstraintBreaks(
      message,
      baseline,
      current,
      messageKey(message, "request"),
      messageKey(currentMessage, "request"),
    ),
  ])
  const rules = steps.flatMap((version) =>
    journalUpgradeRules(kind.kind, version),
  )
  return {
    breaks: [...ruleless, ...changes],
    uncovered: [
      ...ruleless,
      ...changes.filter(
        (change) =>
          !rules.some((rule) => rulePointerCovers(rule, change.pointer)),
      ),
    ],
    covered: [],
  }
}

function storedDataChanges(
  baseline: ContractProjection,
  current: ContractProjection,
  peerProtocolMoved: boolean,
  family: typeof JOURNAL_MESSAGE | typeof FACT_MESSAGE,
  signedChangedSinceRecord: SignedChangedSinceRecord = () => false,
): StoredDataChanges {
  const breaks: Array<ContractBreak> = []
  const uncovered: Array<ContractBreak> = []
  const covered: Array<ContractBreak> = []
  for (const [key, schema] of Object.entries(baseline.messages)) {
    const { message } = splitMessageKey(key)
    if (!message.startsWith(family)) continue
    if (message.startsWith(JOURNAL_MESSAGE)) {
      const found = journalBreaks(
        message,
        schema,
        baseline,
        current,
        peerProtocolMoved,
        signedChangedSinceRecord,
      )
      breaks.push(...found.breaks)
      uncovered.push(...found.uncovered)
      covered.push(...found.covered)
      continue
    }
    if (!message.startsWith(FACT_MESSAGE)) continue
    const kept = current.messages[key]
    if (kept === undefined) {
      const removed: ContractBreak = {
        message,
        direction: "request",
        pointer: "",
        change: "removed",
      }
      breaks.push(removed)
      uncovered.push(removed)
      continue
    }
    const found = sameVersionBreaks(
      message,
      baseline,
      current,
      schema,
      kept,
      AT_SAME_VERSION,
    )
    const bumped = (broken: ContractBreak) =>
      peerProtocolMoved && !found.unreadable.has(broken)
    breaks.push(...found.breaks)
    uncovered.push(...found.breaks.filter((broken) => !bumped(broken)))
    covered.push(...found.breaks.filter(bumped))
  }
  return { breaks, uncovered, covered }
}

const AT_SAME_PEER_PROTOCOL = "at the same peer protocol"

function sameAtPointer(
  old: Json | undefined,
  oldDefinitions: Readonly<Record<string, Json>>,
  kept: Json | undefined,
  keptDefinitions: Readonly<Record<string, Json>>,
  tokens: ReadonlyArray<string>,
): boolean {
  if (old === undefined || kept === undefined) return old === kept
  const before = schemasAt(old, tokens, oldDefinitions)
  const after = schemasAt(kept, tokens, keptDefinitions)
  return (
    before.length === after.length &&
    before.every((schema, index) =>
      sameSchema(schema, oldDefinitions, after[index], keptDefinitions),
    )
  )
}

function signedChangedSince(
  recorded: ContractProjection,
  current: ContractProjection,
  message: string,
  kept: Json,
  signed: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  const key = messageKey(message, "request")
  const old = recorded.messages[key]
  if (old === undefined) return true
  const typeOld = recorded.typeMessages?.[key]
  const typeKept = current.typeMessages?.[key]
  return signed.some(
    (tokens) =>
      !sameAtPointer(
        old,
        recorded.definitions,
        kept,
        current.definitions,
        tokens,
      ) ||
      (typeOld !== undefined &&
        typeKept !== undefined &&
        !sameAtPointer(
          typeOld,
          recorded.typeDefinitions ?? {},
          typeKept,
          current.typeDefinitions ?? {},
          tokens,
        )),
  )
}

function isPeerWireMessage(name: string): name is PeerWireMessage {
  return Object.hasOwn(PEER_WIRE_SCHEMAS, name)
}

function schemasAt(
  value: Json | undefined,
  tokens: ReadonlyArray<string>,
  definitions: Readonly<Record<string, Json>>,
  depth = 0,
): ReadonlyArray<Json> {
  const schema = resolved(value, definitions)
  if (schema === undefined || depth > 64) return []
  const alternatives = [
    ...list(member(schema, "anyOf")),
    ...list(member(schema, "oneOf")),
    ...list(member(schema, "allOf")),
  ]
  if (alternatives.length > 0)
    return alternatives.flatMap((alternative) =>
      schemasAt(alternative, tokens, definitions, depth + 1),
    )
  const [token, ...rest] = tokens
  if (token === undefined) return [schema]
  const patterns = member(schema, "patternProperties")
  const next =
    token === CONTRACT_EVERY_ITEM
      ? [
          member(schema, "items"),
          member(schema, "additionalProperties"),
          ...(isObject(patterns) ? Object.values(patterns) : []),
        ]
      : [member(member(schema, "properties"), token)]
  return next
    .filter((found) => isObject(found))
    .flatMap((found) => schemasAt(found, rest, definitions, depth + 1))
}

function underPointer(
  pointers: ReadonlyArray<ReadonlyArray<string>>,
  tokens: ReadonlyArray<string>,
): boolean {
  return pointers.some(
    (pointer) =>
      pointer.length <= tokens.length &&
      pointer.every(
        (token, at) =>
          token === tokens[at] ||
          token === CONTRACT_EVERY_ITEM ||
          tokens[at] === CONTRACT_EVERY_ITEM,
      ),
  )
}

function signedPointersOf(
  message: string,
): ReadonlyArray<ReadonlyArray<string>> {
  const name = message.slice(PEER_MESSAGE.length)
  return message.startsWith(PEER_MESSAGE) && isPeerWireMessage(name)
    ? contractSignedPointers(PEER_WIRE_SCHEMAS[name])
    : []
}

function refusesByName(
  message: string,
  tokens: ReadonlyArray<string>,
): boolean {
  const name = message.slice(PEER_MESSAGE.length)
  return (
    message.startsWith(PEER_MESSAGE) &&
    isPeerWireMessage(name) &&
    underPointer(peerWireRefusableBodies(name), tokens) &&
    !underPointer(signedPointersOf(message), tokens)
  )
}

type NewKinds = {
  readonly variant: (tokens: ReadonlyArray<string>, variant: Json) => boolean
  readonly literal: (tokens: ReadonlyArray<string>, literal: Json) => boolean
  readonly strict: (tokens: ReadonlyArray<string>) => boolean
  readonly field: (tokens: ReadonlyArray<string>) => boolean
}

const NO_NEW_KINDS: NewKinds = {
  variant: () => false,
  literal: () => false,
  strict: () => false,
  field: () => true,
}

const NOTHING_UNDERSTOOD: ReadonlySet<string> = new Set()

function understoodBelow(
  understood: ReadonlySet<string>,
  tokens: ReadonlyArray<string>,
): boolean {
  const pointer = contractPointer(tokens)
  return [...understood].some(
    (field) => field === pointer || field.startsWith(`${pointer}/`),
  )
}

function understoodOnly(understood: ReadonlySet<string>): NewKinds {
  return {
    ...NO_NEW_KINDS,
    field: (tokens) => understood.has(contractPointer(tokens)),
  }
}

function strictUnder(signed: ReadonlyArray<ReadonlyArray<string>>): NewKinds {
  return {
    ...NO_NEW_KINDS,
    strict: (tokens) => underPointer(signed, tokens),
  }
}

function newKindsIn(walk: ExchangedWalk): NewKinds {
  const understood = walk.understood ?? NOTHING_UNDERSTOOD
  return {
    variant: (tokens, variant) => addedCallVariant(walk, tokens, variant),
    literal: (tokens, literal) =>
      addedKindsAt(walk, tokens).has(JSON.stringify(literal)),
    strict: (tokens) =>
      underPointer(walk.signed, tokens) && !understoodBelow(understood, tokens),
    field: (tokens) =>
      !underPointer(walk.signed, tokens) ||
      understood.has(contractPointer(tokens)),
  }
}

function sameButOptionalAdded(
  old: Json | undefined,
  oldDefinitions: Readonly<Record<string, Json>>,
  current: Json | undefined,
  currentDefinitions: Readonly<Record<string, Json>>,
  seen: Set<string> = new Set(),
  tokens: ReadonlyArray<string> = [],
  added: NewKinds = NO_NEW_KINDS,
): boolean {
  if (added.strict(tokens))
    return sameSchema(old, oldDefinitions, current, currentDefinitions, seen)
  const again = (
    before: Json | undefined,
    after: Json | undefined,
    at: ReadonlyArray<string>,
    visited: Set<string> = seen,
  ) =>
    sameButOptionalAdded(
      before,
      oldDefinitions,
      after,
      currentDefinitions,
      visited,
      at,
      added,
    )
  const oldName = referenced(old)
  const currentName = referenced(current)
  if (oldName !== null || currentName !== null) {
    const pair = `${oldName ?? ""}\u0000${currentName ?? ""}`
    if (seen.has(pair) || tokens.length > 64) return true
    seen.add(pair)
    return again(
      oldName === null ? old : oldDefinitions[oldName],
      currentName === null ? current : currentDefinitions[currentName],
      tokens,
    )
  }
  if (Array.isArray(old) || Array.isArray(current))
    return (
      Array.isArray(old) &&
      Array.isArray(current) &&
      old.length === current.length &&
      old.every((item, at) => again(item, current[at], tokens))
    )
  if (!isObject(old) || !isObject(current))
    return sameSchema(old, oldDefinitions, current, currentDefinitions, seen)
  const keys = (value: JsonObject) =>
    Object.keys(value)
      .filter((key) => !ANNOTATIONS.has(key))
      .sort()
  const oldKeys = keys(old)
  const currentKeys = keys(current)
  const gainedProperties =
    !oldKeys.includes("properties") &&
    currentKeys.includes("properties") &&
    isObject(current["properties"]) &&
    Object.keys(current["properties"]).length > 0
  if (
    JSON.stringify(oldKeys.filter((key) => key !== "properties")) !==
      JSON.stringify(currentKeys.filter((key) => key !== "properties")) ||
    (oldKeys.includes("properties") && !currentKeys.includes("properties")) ||
    gainedProperties
  )
    return false
  const required = new Set(strings(member(current, "required")))
  return oldKeys.every((key) => {
    if (key === "enum") {
      const had = new Set(
        list(old[key]).map((literal) => canonicalJson(literal)),
      )
      const now = list(current[key])
      return (
        [...had].every((literal) =>
          now.some((kept) => canonicalJson(kept) === literal),
        ) &&
        now.every(
          (literal) =>
            had.has(canonicalJson(literal)) || added.literal(tokens, literal),
        )
      )
    }
    if (UNORDERED_WORDS.has(key)) return sameWords(old[key], current[key])
    if (UNORDERED_SCHEMAS.has(key)) {
      const before = list(old[key])
      const after = list(current[key])
      const taken = new Set<number>()
      const partners = new Map<number, number>()
      const matched = before.every((variant, index) => {
        const match = after.findIndex(
          (candidate, at) =>
            !taken.has(at) && again(variant, candidate, tokens, new Set(seen)),
        )
        if (match < 0) return false
        taken.add(match)
        partners.set(index, match)
        return true
      })
      const memberObjects = before
        .map((variant) => resolved(variant, oldDefinitions))
        .filter(isObject)
      const splitByLiteral =
        memberObjects.length === before.length &&
        discriminatorsOf(memberObjects, oldDefinitions).size > 0
      const declaredBySibling =
        !splitByLiteral &&
        [...partners].some(([index, at]) => {
          const had = declaredPaths(before[index], oldDefinitions)
          const gained = [
            ...declaredPaths(after[at], currentDefinitions).keys(),
          ].filter((path) => !had.has(path))
          return before.some(
            (sibling, other) =>
              other !== index &&
              gained.some((path) =>
                declaredPaths(sibling, oldDefinitions).has(path),
              ),
          )
        })
      return (
        matched &&
        !declaredBySibling &&
        after.every(
          (variant, at) => taken.has(at) || added.variant(tokens, variant),
        )
      )
    }
    if (key === "items" || key === "additionalProperties")
      return again(old[key], current[key], [...tokens, CONTRACT_EVERY_ITEM])
    if (key !== "properties") return again(old[key], current[key], tokens)
    const before = member(old, "properties")
    const after = member(current, "properties")
    if (!isObject(before) || !isObject(after)) return false
    return (
      Object.keys(before).every(
        (name) =>
          Object.hasOwn(after, name) &&
          again(before[name], after[name], [...tokens, name]),
      ) &&
      Object.keys(after).every(
        (name) =>
          Object.hasOwn(before, name) ||
          (!required.has(name) && added.field([...tokens, name])),
      )
    )
  })
}

function signedBodyChanges(
  message: string,
  exact: ReadonlyArray<ReadonlyArray<string>>,
  baseline: ContractProjection,
  current: ContractProjection,
  old: Json,
  kept: Json,
  calls: ReadonlyArray<AddedCallKinds> = [],
  understood: ReadonlySet<string> = NOTHING_UNDERSTOOD,
): ReadonlyArray<ContractBreak> {
  const walk: ExchangedWalk = {
    oldDefinitions: baseline.definitions,
    currentDefinitions: current.definitions,
    exact,
    refusable: [],
    signed: signedPointersOf(message),
    calls,
    seen: new Set(),
    understood,
  }
  return exact.flatMap((tokens) => {
    const before = schemasAt(old, tokens, baseline.definitions)
    const after = schemasAt(kept, tokens, current.definitions)
    const refusable = refusesByName(message, tokens)
    const taken = new Set<number>()
    const same = refusable
      ? before.every((schema) => {
          const match = after.findIndex(
            (candidate, at) =>
              !taken.has(at) &&
              sameButOptionalAdded(
                schema,
                baseline.definitions,
                candidate,
                current.definitions,
                new Set(),
                tokens,
                newKindsIn(walk),
              ),
          )
          if (match < 0) return false
          taken.add(match)
          return true
        }) &&
        after.every(
          (variant, at) =>
            taken.has(at) || newKindsIn(walk).variant(tokens, variant),
        )
      : before.length === after.length &&
        before.every(
          (schema, index) =>
            sameSchema(
              schema,
              baseline.definitions,
              after[index],
              current.definitions,
            ) ||
            (understoodBelow(understood, tokens) &&
              sameButOptionalAdded(
                schema,
                baseline.definitions,
                after[index],
                current.definitions,
                new Set(),
                tokens,
                understoodOnly(understood),
              )),
        )
    return same
      ? []
      : [
          {
            message,
            direction: "request" as const,
            pointer: contractPointer(tokens),
            change: `signed or kept-exact body changed, ${AT_SAME_PEER_PROTOCOL}`,
          },
        ]
  })
}

function callKindsIn(
  projection: ContractProjection,
  name: PeerWireMessage,
  tokens: ReadonlyArray<string>,
): ReadonlySet<string> {
  return new Set(
    schemasAt(
      projection.messages[messageKey(`${PEER_MESSAGE}${name}`, "request")],
      tokens,
      projection.definitions,
    ).flatMap((found) => literalKeys(found, projection.definitions)),
  )
}

type AddedCallKinds = {
  readonly pointer: string
  readonly added: ReadonlySet<string>
}

function addedCallKinds(
  name: PeerWireMessage,
  baseline: ContractProjection,
  current: ContractProjection,
): ReadonlyArray<AddedCallKinds> {
  return Object.keys(PEER_CALL_KINDS).flatMap((request) => {
    if (!isPeerWireMessage(request)) return []
    const calls = peerCallKindsOf(request)
    if (calls === undefined || (request !== name && calls.answeredBy !== name))
      return []
    return calls.kinds.flatMap((call) => {
      const at = request === name ? call.at : call.answerAt
      if (at === undefined) return []
      const before = callKindsIn(baseline, request, call.at)
      return {
        pointer: contractPointer(at),
        added: new Set(
          [...callKindsIn(current, request, call.at)].filter(
            (kind) => !before.has(kind),
          ),
        ),
      }
    })
  })
}

const WIDENED_LITERALS = [`${WIDENED_LITERAL} `, `${WIDENED_RESPONSE_LITERAL} `]

function answeredByOlderComputer(
  broken: ContractBreak,
  calls: ReadonlyArray<AddedCallKinds>,
): boolean {
  const widened = WIDENED_LITERALS.find((prefix) =>
    broken.change.startsWith(prefix),
  )
  if (widened === undefined) return false
  const kind = broken.change.slice(widened.length)
  return calls.some(
    (call) => broken.pointer === call.pointer && call.added.has(kind),
  )
}

function exactPointersOf(
  baseline: ContractProjection,
  current: ContractProjection,
  old: Json,
  kept: Json,
): ReadonlyArray<ReadonlyArray<string>> {
  return [
    ...new Map(
      [
        ...exactPointersIn(old, baseline.definitions),
        ...exactPointersIn(kept, current.definitions),
      ].map((tokens) => [JSON.stringify(tokens), tokens] as const),
    ).values(),
  ]
}

function exactNoLonger(
  message: string,
  baseline: ContractProjection,
  current: ContractProjection,
  old: Json,
  kept: Json,
): ReadonlyArray<ContractBreak> {
  const now = exactPointersIn(kept, current.definitions)
  return exactPointersIn(old, baseline.definitions)
    .filter(
      (tokens) =>
        !now.some(
          (exact) =>
            exact.length <= tokens.length &&
            exact.every(
              (token, at) =>
                token === tokens[at] || token === CONTRACT_EVERY_ITEM,
            ),
        ),
    )
    .map((tokens) => ({
      message,
      direction: "request" as const,
      pointer: contractPointer(tokens),
      change: `signed or kept-exact body no longer exact, ${AT_SAME_PEER_PROTOCOL}`,
    }))
}

type ExchangedWalk = {
  readonly oldDefinitions: Readonly<Record<string, Json>>
  readonly currentDefinitions: Readonly<Record<string, Json>>
  readonly exact: ReadonlyArray<ReadonlyArray<string>>
  readonly refusable: ReadonlyArray<ReadonlyArray<string>>
  readonly signed: ReadonlyArray<ReadonlyArray<string>>
  readonly calls: ReadonlyArray<AddedCallKinds>
  readonly seen: Set<string>
  readonly understood?: ReadonlySet<string>
}

function underExact(walk: ExchangedWalk, tokens: ReadonlyArray<string>) {
  return walk.exact.some(
    (exact) =>
      exact.length <= tokens.length &&
      exact.every((token, index) => tokens[index] === token),
  )
}

function addedKindsAt(walk: ExchangedWalk, tokens: ReadonlyArray<string>) {
  const pointer = contractPointer(tokens)
  return new Set(
    walk.calls.flatMap((call) =>
      call.pointer === pointer ? [...call.added] : [],
    ),
  )
}

function addedCallVariant(
  walk: ExchangedWalk,
  tokens: ReadonlyArray<string>,
  variant: Json,
) {
  const properties = member(
    resolved(variant, walk.currentDefinitions),
    "properties",
  )
  if (!isObject(properties)) return false
  return Object.entries(properties).some(([name, schema]) => {
    const added = addedKindsAt(walk, [...tokens, name])
    const keys = literalKeys(schema, walk.currentDefinitions)
    return keys.length > 0 && keys.every((key) => added.has(key))
  })
}

function sameIgnoringTolerated(
  walk: ExchangedWalk,
  tokens: ReadonlyArray<string>,
  old: Json | undefined,
  current: Json | undefined,
): boolean {
  if (underExact(walk, tokens))
    return walk.refusable.some(
      (body) =>
        body.length <= tokens.length &&
        body.every(
          (token, at) => token === tokens[at] || token === CONTRACT_EVERY_ITEM,
        ),
    )
      ? sameButOptionalAdded(
          old,
          walk.oldDefinitions,
          current,
          walk.currentDefinitions,
          new Set(),
          tokens,
          newKindsIn(walk),
        )
      : sameSchema(
          old,
          walk.oldDefinitions,
          current,
          walk.currentDefinitions,
        ) ||
          (understoodBelow(walk.understood ?? NOTHING_UNDERSTOOD, tokens) &&
            sameButOptionalAdded(
              old,
              walk.oldDefinitions,
              current,
              walk.currentDefinitions,
              new Set(),
              tokens,
              understoodOnly(walk.understood ?? NOTHING_UNDERSTOOD),
            ))
  const oldName = referenced(old)
  const currentName = referenced(current)
  if (oldName !== null || currentName !== null) {
    const visit = `${contractPointer(tokens)}\u0000${oldName ?? ""}\u0000${currentName ?? ""}`
    if (walk.seen.has(visit) || tokens.length > 64) return true
    walk.seen.add(visit)
    return sameIgnoringTolerated(
      walk,
      tokens,
      resolved(old, walk.oldDefinitions),
      resolved(current, walk.currentDefinitions),
    )
  }
  if (!isObject(old) || !isObject(current))
    return sameSchema(
      old,
      walk.oldDefinitions,
      current,
      walk.currentDefinitions,
    )
  const keys = (value: JsonObject) =>
    new Set(Object.keys(value).filter((key) => !ANNOTATIONS.has(key)))
  const oldKeys = keys(old)
  const currentKeys = keys(current)
  if (
    oldKeys.size !== currentKeys.size ||
    [...oldKeys].some((key) => !currentKeys.has(key))
  )
    return false
  const required = (value: JsonObject) =>
    new Set(strings(member(value, "required")))
  return [...oldKeys].every((key) => {
    const before = old[key]
    const after = current[key]
    if (key === "properties" && isObject(before) && isObject(after)) {
      const oldRequired = required(old)
      const currentRequired = required(current)
      return [
        ...new Set([...Object.keys(before), ...Object.keys(after)]),
      ].every((name) =>
        before[name] === undefined
          ? !currentRequired.has(name) && !underExact(walk, [...tokens, name])
          : after[name] === undefined
            ? !oldRequired.has(name) && !underExact(walk, [...tokens, name])
            : sameIgnoringTolerated(
                walk,
                [...tokens, name],
                before[name],
                after[name],
              ),
      )
    }
    if (key === "required")
      return sameSchema(
        [...required(old)].sort(),
        walk.oldDefinitions,
        [...required(current)].sort(),
        walk.currentDefinitions,
      )
    if (
      (key === "anyOf" || key === "oneOf") &&
      Array.isArray(before) &&
      Array.isArray(after)
    ) {
      const kept = after.filter(
        (variant) => !addedCallVariant(walk, tokens, variant),
      )
      if (kept.length !== before.length) return false
      const taken = new Set<number>()
      return before.every((variant) => {
        const match = kept.findIndex(
          (candidate, at) =>
            !taken.has(at) &&
            sameIgnoringTolerated(
              { ...walk, seen: new Set(walk.seen) },
              tokens,
              variant,
              candidate,
            ),
        )
        if (match < 0) return false
        taken.add(match)
        return true
      })
    }
    if (key === "enum" && Array.isArray(before) && Array.isArray(after)) {
      const added = addedKindsAt(walk, tokens)
      const had = new Set(before.map((literal) => JSON.stringify(literal)))
      const kept = after.filter(
        (literal) =>
          had.has(JSON.stringify(literal)) ||
          !added.has(JSON.stringify(literal)),
      )
      return sameWords(before, kept)
    }
    if (key === "allOf" && Array.isArray(before) && Array.isArray(after))
      return (
        before.length === after.length &&
        before.every((part, index) =>
          sameIgnoringTolerated(walk, tokens, part, after[index]),
        )
      )
    if (key === "prefixItems" && Array.isArray(before) && Array.isArray(after))
      return (
        before.length === after.length &&
        before.every((item, index) =>
          sameIgnoringTolerated(
            walk,
            [...tokens, CONTRACT_EVERY_ITEM],
            item,
            after[index],
          ),
        )
      )
    if (
      (key === "items" || key === "additionalProperties") &&
      isObject(before) &&
      isObject(after)
    )
      return sameIgnoringTolerated(
        walk,
        [...tokens, CONTRACT_EVERY_ITEM],
        before,
        after,
      )
    return sameSchema(
      before,
      walk.oldDefinitions,
      after,
      walk.currentDefinitions,
    )
  })
}

function exchangedOnlyBreaks(
  message: string,
  name: PeerWireMessage,
  exact: ReadonlyArray<ReadonlyArray<string>>,
  baseline: ContractProjection,
  current: ContractProjection,
  old: Json,
  kept: Json,
  understood: ReadonlySet<string>,
): ReadonlyArray<ContractBreak> {
  const found: Array<ContractBreak> = []
  for (const direction of ["request", "response"] as const)
    compare(
      {
        ...storedComparison(message, baseline, current, direction, found),
        ignoresUnknown: true,
      },
      [],
      old,
      kept,
    )
  const key = messageKey(message, "request")
  found.push(
    ...typeConstraintBreaks(message, baseline, current, key, key),
    ...typeConstraintBreaks(message, current, baseline, key, key).map(
      (broken) => ({ ...broken, change: loosenedWording(broken.change) }),
    ),
  )
  const calls = addedCallKinds(name, baseline, current)
  const breaks = distinctBreaks([
    ...found
      .filter((broken) => !answeredByOlderComputer(broken, calls))
      .map((broken) => ({
        ...broken,
        direction: "request" as const,
        change: `${broken.change}, ${AT_SAME_PEER_PROTOCOL}`,
      })),
    ...signedBodyChanges(
      message,
      exact,
      baseline,
      current,
      old,
      kept,
      calls,
      understood,
    ),
    ...exactNoLonger(message, baseline, current, old, kept),
  ])
  return breaks.length > 0 ||
    sameIgnoringTolerated(
      {
        oldDefinitions: baseline.definitions,
        currentDefinitions: current.definitions,
        exact,
        refusable: peerWireRefusableBodies(name),
        signed: signedPointersOf(message),
        calls,
        seen: new Set(),
        understood,
      },
      [],
      old,
      kept,
    )
    ? breaks
    : [
        {
          message,
          direction: "request" as const,
          pointer: "",
          change: `contract changed an older computer may not read, ${AT_SAME_PEER_PROTOCOL}`,
        },
      ]
}

function mustUnderstandFields(
  message: string,
  spoken: number,
): ReadonlySet<string> {
  return new Set(
    PEER_MUST_UNDERSTAND.filter(
      (entry) =>
        `${PEER_MESSAGE}${entry.message}` === message &&
        entry.peerProtocol > spoken &&
        entry.peerProtocol <= PEER_PROTOCOL_VERSION,
    ).map((entry) => contractPointer(entry.at)),
  )
}

function peerWireChanges(
  baseline: PeerBaselineView,
  current: ContractProjection,
): ReadonlyArray<ContractBreak> {
  const breaks: Array<ContractBreak> = []
  for (const [key, schema] of Object.entries(baseline.messages)) {
    const { message } = splitMessageKey(key)
    if (!message.startsWith(PEER_MESSAGE)) continue
    const kept = current.messages[key]
    const name = message.slice(PEER_MESSAGE.length)
    breaks.push(
      ...(kept === undefined
        ? [
            {
              message,
              direction: "request" as const,
              pointer: "",
              change: "removed",
            },
          ]
        : isPeerWireMessage(name) &&
            !exactPointersOf(baseline, current, schema, kept).some(
              (tokens) => tokens.length === 0,
            )
          ? exchangedOnlyBreaks(
              message,
              name,
              exactPointersOf(baseline, current, schema, kept),
              baseline,
              current,
              schema,
              kept,
              mustUnderstandFields(message, baseline.spoken),
            )
          : refusesByName(message, []) &&
              sameButOptionalAdded(
                schema,
                baseline.definitions,
                kept,
                current.definitions,
                new Set(),
                [],
                strictUnder(signedPointersOf(message)),
              ) &&
              sameButOptionalAdded(
                baseline.typeMessages?.[key],
                baseline.typeDefinitions ?? {},
                current.typeMessages?.[key],
                current.typeDefinitions ?? {},
                new Set(),
                [],
                strictUnder(signedPointersOf(message)),
              )
            ? exactNoLonger(message, baseline, current, schema, kept)
            : [
                ...sameVersionBreaks(
                  message,
                  baseline,
                  current,
                  schema,
                  kept,
                  AT_SAME_PEER_PROTOCOL,
                ).breaks,
                ...exactNoLonger(message, baseline, current, schema, kept),
              ]),
    )
  }
  return [...breaks, ...marksTheProjectionLoses(current)]
}

function marksTheProjectionLoses(
  current: ContractProjection,
): ReadonlyArray<ContractBreak> {
  return Object.keys(PEER_WIRE_SCHEMAS).flatMap((name) => {
    if (!isPeerWireMessage(name)) return []
    const message = `${PEER_MESSAGE}${name}`
    const projected = new Set(
      exactPointersIn(
        current.messages[messageKey(message, "request")],
        current.definitions,
      ).map(contractPointer),
    )
    return (peerWireKeptExact(name) ? [[]] : peerWireExactBodies(name))
      .map(contractPointer)
      .filter((pointer) => !projected.has(pointer))
      .map((pointer) => ({
        message,
        direction: "request" as const,
        pointer,
        change:
          "kept exact or signed in code but not in the contract, as a mark after a check is; put the mark before the checks",
      }))
  })
}

function rulePointerCovers(rule: ContractRule, pointer: string): boolean {
  if (rule.change.kind === "retire") return true
  if (pointer === "") return false
  const pointers =
    rule.change.kind === "rename"
      ? [
          rule.pointer,
          contractPointer([...rule.tokens.slice(0, -1), rule.change.to]),
        ]
      : [rule.pointer]
  return pointers.some(
    (covering) => pointer === covering || pointer.startsWith(`${covering}/`),
  )
}

function ruleCovers(rule: ContractRule, broken: ContractBreak): boolean {
  return (
    rule.direction === broken.direction &&
    rule.message === broken.message &&
    rulePointerCovers(rule, broken.pointer)
  )
}

function uncoveredContractChanges(
  breaks: ReadonlyArray<ContractBreak>,
  rules: ReadonlyArray<ContractRule>,
): ReadonlyArray<ContractBreak> {
  return breaks.filter(
    (broken) => !rules.some((rule) => ruleCovers(rule, broken)),
  )
}

const SIGNED_MARKS: ReadonlyArray<string> = [CONTRACT_SIGNED_ANNOTATION]
const EXACT_MARKS: ReadonlyArray<string> = [
  CONTRACT_SIGNED_ANNOTATION,
  CONTRACT_KEPT_EXACT_ANNOTATION,
]

function signedPointersIn(
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): ReadonlyArray<ReadonlyArray<string>> {
  return markedPointersIn(schema, definitions, SIGNED_MARKS)
}

function exactPointersIn(
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): ReadonlyArray<ReadonlyArray<string>> {
  return markedPointersIn(schema, definitions, EXACT_MARKS)
}

function markedPointersIn(
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  marks: ReadonlyArray<string>,
  tokens: ReadonlyArray<string> = [],
  visiting: ReadonlySet<string> = new Set(),
): ReadonlyArray<ReadonlyArray<string>> {
  const name = referenced(schema)
  if (name !== null)
    return visiting.has(name) || tokens.length > 64
      ? []
      : markedPointersIn(
          definitions[name],
          definitions,
          marks,
          tokens,
          new Set([...visiting, name]),
        )
  if (!isObject(schema)) return []
  if (marks.some((mark) => member(schema, mark) === true)) return [tokens]
  const within = (part: Json | undefined, token: string | null) =>
    markedPointersIn(
      part,
      definitions,
      marks,
      token === null ? tokens : [...tokens, token],
      visiting,
    )
  const properties = member(schema, "properties")
  const patterns = member(schema, "patternProperties")
  return [
    ...(isObject(properties)
      ? Object.entries(properties).flatMap(([field, part]) =>
          within(part, field),
        )
      : []),
    ...[
      member(schema, "items"),
      member(schema, "additionalProperties"),
      ...list(member(schema, "prefixItems")),
      ...(isObject(patterns) ? Object.values(patterns) : []),
    ].flatMap((part) => within(part, CONTRACT_EVERY_ITEM)),
    ...["anyOf", "oneOf", "allOf"].flatMap((key) =>
      list(member(schema, key)).flatMap((part) => within(part, null)),
    ),
  ]
}

function signedTarget(
  rule: ContractRule,
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
): string | null {
  if (rule.change.kind === "retire") return null
  const touched =
    rule.change.kind === "rename"
      ? [rule.tokens, [...rule.tokens.slice(0, -1), rule.change.to]]
      : [rule.tokens]
  const signed = signedPointersIn(schema, definitions).find((pointer) =>
    touched.some((tokens) => contractPointersOverlap(tokens, pointer)),
  )
  return signed === undefined ? null : contractPointer(signed)
}

function unboundRequestProblems(): ReadonlyArray<string> {
  return GATEWAY_API_OPERATIONS.flatMap((operation) =>
    operation.request.kind === "component" &&
    !isGatewayApiBoundComponentName(operation.request.component)
      ? [
          `http:${operation.operationId} sends ${operation.request.component}, which GATEWAY_API_COMPONENT_SCHEMAS does not bind, so the check cannot see its request.`,
        ]
      : [],
  )
}

function contractRuleProblems(
  projection: ContractProjection,
  baseline: typeof ContractBaselineSchema.Type | null,
): ReadonlyArray<string> {
  const known = new Set(
    [
      ...Object.keys(projection.messages),
      ...Object.keys(baseline?.messages ?? {}),
    ].map((key) => splitMessageKey(key).message),
  )
  const ruleIds = new Set<string>()
  const problems: Array<string> = []
  for (const rule of CONTRACT_RULES) {
    if (ruleIds.has(rule.id)) problems.push(`Rule ${rule.id} is defined twice.`)
    ruleIds.add(rule.id)
    if (
      rule.message !== "event" &&
      !known.has(rule.message) &&
      (baseline === null || contractRuleRevision(rule) > baseline.revision)
    )
      problems.push(`Rule ${rule.id} names no message: ${rule.message}.`)
    if (contractPointerTokens(rule.pointer).length !== rule.tokens.length)
      problems.push(`Rule ${rule.id} has an unreadable pointer.`)
    const signed = signedTarget(
      rule,
      projection.messages[messageKey(rule.message, rule.direction)],
      projection.definitions,
    )
    if (signed !== null)
      problems.push(
        `Rule ${rule.id} would rewrite ${rule.message} inside its signed body at ${signed || "(whole message)"}, which nothing may rewrite.`,
      )
  }
  for (const entry of CONTRACT_REVISIONS)
    for (const id of entry.rules)
      if (!ruleIds.has(id))
        problems.push(
          `Revision ${entry.revision} seals rule ${id}, which no longer exists.`,
        )
  for (const rule of CONTRACT_RULES) {
    const revision = contractRuleRevision(rule)
    const compiled = Effect.runSync(
      Effect.try({
        try: () =>
          contractChain({
            message: rule.message,
            direction: rule.direction,
            from: revision - 1,
            to: revision,
          }),
        catch: (cause) =>
          new ContractRevisionCheckError({
            message: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(Effect.result),
    )
    if (compiled._tag === "Failure")
      problems.push(
        `Rule ${rule.id} does not compile with its revision: ${compiled.failure.message}`,
      )
  }
  return problems
}

function journalRuleProblems(
  projection: ContractProjection,
): ReadonlyArray<string> {
  const problems: Array<string> = []
  const ruleIds = new Set(CONTRACT_RULES.map((rule) => rule.id))
  const steps = new Map<string, Array<ContractRule>>()
  for (const rule of CONTRACT_RULES)
    if (rule.message.startsWith(JOURNAL_MESSAGE))
      problems.push(
        `Rule ${rule.id} names a Journal kind, so it belongs in JOURNAL_RULES.`,
      )
  for (const rule of JOURNAL_RULES) {
    if (ruleIds.has(rule.id)) problems.push(`Rule ${rule.id} is defined twice.`)
    ruleIds.add(rule.id)
    const target = journalRuleTarget(rule)
    const kind = journalRegistry.kinds.find(
      (candidate) => candidate.kind === target?.kind,
    )
    if (
      target === null ||
      kind === undefined ||
      target.version < 2 ||
      target.version > kind.version
    ) {
      problems.push(
        `Rule ${rule.id} upgrades to ${rule.message}, which is not a version from 2 up to a Journal kind's own.`,
      )
      continue
    }
    if (rule.direction !== "request")
      problems.push(
        `Rule ${rule.id} upgrades a stored Journal entry, so its direction is request.`,
      )
    if (rule.change.kind === "retire")
      problems.push(
        `Rule ${rule.id} retires ${rule.message}, but a Journal kind's version is upgraded, never retired.`,
      )
    const signed = signedTarget(
      rule,
      projection.messages[
        messageKey(`${JOURNAL_MESSAGE}${kind.recordSchemaVersion}`, "request")
      ],
      projection.definitions,
    )
    if (signed !== null)
      problems.push(
        `Rule ${rule.id} would rewrite ${kind.recordSchemaVersion} inside its signed body at ${signed || "(whole value)"}, which nothing may rewrite.`,
      )
    steps.set(rule.message, [...(steps.get(rule.message) ?? []), rule])
  }
  for (const [message, rules] of steps) {
    const compiled = Effect.runSync(
      Effect.try({
        try: () => contractUpgradeChain([rules]),
        catch: (cause) =>
          cause instanceof ContractRuleError
            ? cause
            : new ContractRuleError({ rule: message, message: String(cause) }),
      }).pipe(Effect.result),
    )
    if (compiled._tag === "Failure")
      problems.push(
        `The rules to ${message} do not compile together: ${compiled.failure.message}`,
      )
  }
  return problems
}

type ContractRevisionReport = {
  readonly baseline: number | null
  readonly revision: number
  readonly peerProtocol: {
    readonly sealed: number | null
    readonly recorded: number | null
    readonly current: number
  }
  readonly breaks: ReadonlyArray<ContractBreak>
  readonly uncovered: ReadonlyArray<ContractBreak>
  readonly coveredByPeerProtocol: ReadonlyArray<ContractBreak>
  readonly problems: ReadonlyArray<string>
  readonly projection: ContractProjection
  readonly journalContracts: Readonly<Record<string, RecordedJournalContract>>
  readonly journalContractsRecorded: ReadonlyMap<
    string,
    RecordedJournalContract
  >
  readonly journalContractsUnrecorded: ReadonlyArray<string>
  readonly contract: {
    readonly recorded: string | null
    readonly current: string
  }
}

const decodeBaseline = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ContractBaselineSchema),
)

function readContractBaseline(repositoryRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const location = path.join(repositoryRoot, CONTRACT_BASELINE_PATH)
    if (!(yield* fileSystem.exists(location))) return null
    return yield* decodeBaseline(yield* fileSystem.readFileString(location))
  })
}

const decodePeerBaselineFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PeerBaselineFileSchema),
)

const decodePeerBaseline = (text: string) =>
  decodePeerBaselineFile(text).pipe(Effect.map(withSpoken))

function readPeerBaseline(repositoryRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const location = path.join(repositoryRoot, PEER_BASELINE_PATH)
    if (!(yield* fileSystem.exists(location))) return null
    return yield* decodePeerBaseline(yield* fileSystem.readFileString(location))
  })
}

function isPeerBaselineMessage(message: string) {
  return (
    message.startsWith(PEER_MESSAGE) ||
    message.startsWith(FACT_MESSAGE) ||
    message.startsWith(JOURNAL_MESSAGE)
  )
}

const UNADDRESSED = new Set(["description", "title", "examples"])

function sortedWords(key: string, part: Json): Json {
  return (key === "required" || key === "enum") &&
    Array.isArray(part) &&
    part.every(Predicate.isString)
    ? [...part].sort()
    : part
}

function addressedBody(
  value: Json,
  name: (target: string) => string,
  named = false,
): Json {
  if (Array.isArray(value))
    return value.map((item) => addressedBody(item, name))
  if (!isObject(value)) return value
  const target = named ? null : referenced(value)
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => named || !UNADDRESSED.has(key))
      .sort()
      .map((key) =>
        key === "$ref" && target !== null
          ? [key, member(reference(name(target)), "$ref") ?? null]
          : [
              key,
              named
                ? addressedBody(value[key] ?? null, name)
                : sortedWords(
                    key,
                    addressedBody(
                      value[key] ?? null,
                      name,
                      NAMED_MAPS.has(key),
                    ),
                  ),
            ],
      ),
  )
}

function closureDigests(definitions: Readonly<Record<string, Json>>) {
  const templates = new Map<
    string,
    { readonly text: string; readonly refs: ReadonlyArray<string> }
  >()
  const templateOf = (value: Json) => {
    const refs: Array<string> = []
    const text = canonicalJson(
      addressedBody(value, (target) => {
        refs.push(target)
        return "-"
      }),
    )
    return { text, refs }
  }
  const named = (target: string) => {
    const known = templates.get(target)
    if (known !== undefined) return known
    const made = templateOf(definitions[target] ?? null)
    templates.set(target, made)
    return made
  }
  const hashOf = (text: string) =>
    createHash("sha256").update(text).digest("hex")
  const names = Object.keys(definitions)
  const missing = hashOf(templateOf(null).text)
  let classes = new Map(names.map((name) => [name, hashOf(named(name).text)]))
  let count = new Set(classes.values()).size
  for (;;) {
    const before = classes
    const next = new Map(
      names.map((name) => [
        name,
        hashOf(
          `${before.get(name) ?? missing}|${named(name)
            .refs.map((target) => before.get(target) ?? missing)
            .join(",")}`,
        ),
      ]),
    )
    const nextCount = new Set(next.values()).size
    classes = next
    if (nextCount === count) break
    count = nextCount
  }
  const classOf = (target: string) => classes.get(target) ?? missing
  const digestFrom = (
    first: { readonly text: string; readonly refs: ReadonlyArray<string> },
    firstClass: string | null,
  ) => {
    const labels = new Map<string, number>()
    const order: Array<{
      readonly text: string
      readonly refs: ReadonlyArray<string>
    }> = [first]
    if (firstClass !== null) labels.set(firstClass, 0)
    for (let at = 0; at < order.length; at += 1)
      for (const target of order[at]?.refs ?? []) {
        const group = classOf(target)
        if (!labels.has(group)) {
          labels.set(group, order.length)
          order.push(named(target))
        }
      }
    const hash = createHash("sha256")
    for (const body of order)
      hash.update(
        `${body.text}\n${body.refs.map((target) => labels.get(classOf(target))).join(",")}\n`,
      )
    return hash.digest("hex")
  }
  const digests = new Map<string, string>()
  return {
    ofName: (target: string) => {
      const group = classOf(target)
      const known = digests.get(group)
      if (known !== undefined) return known
      const made = digestFrom(named(target), group)
      digests.set(group, made)
      return made
    },
    ofRoot: (root: Json) => digestFrom(templateOf(root), null),
  }
}

function addressedSide(
  roots: Readonly<Record<string, Json>>,
  definitions: Readonly<Record<string, Json>>,
  into: Record<string, Json>,
): Readonly<Record<string, string>> {
  const digests = closureDigests(definitions)
  const stored = (target: string): string => {
    const digest = digests.ofName(target)
    if (into[digest] === undefined) {
      into[digest] = null
      into[digest] = addressedBody(definitions[target] ?? null, stored)
    }
    return digest
  }
  return Object.fromEntries(
    Object.entries(roots).map(([key, root]) => {
      const digest = digests.ofRoot(root)
      if (into[digest] === undefined) {
        into[digest] = null
        into[digest] = addressedBody(root, stored)
      }
      return [key, digest]
    }),
  )
}

function addressedProjection(
  projection: ContractProjection,
): AddressedProjection {
  const definitions: Record<string, Json> = {}
  const wire = addressedSide(
    projection.messages,
    projection.definitions,
    definitions,
  )
  const type = addressedSide(
    projection.typeMessages ?? {},
    projection.typeDefinitions ?? {},
    definitions,
  )
  return {
    messages: Object.fromEntries(
      Object.entries(wire).map(([key, digest]) => [
        key,
        type[key] === undefined
          ? { wire: digest }
          : { wire: digest, type: type[key] },
      ]),
    ),
    definitions,
  }
}

function sameForm(
  left: Omit<PeerBaselineForm, "landing">,
  right: Omit<PeerBaselineForm, "landing">,
) {
  return left.wire === right.wire && left.type === right.type
}

function latestForm(
  forms: ReadonlyArray<PeerBaselineForm>,
  landing: number,
): PeerBaselineForm | undefined {
  let found: PeerBaselineForm | undefined
  for (const form of forms) if (form.landing <= landing) found = form
  return found
}

function peerBaselineViews(
  recorded: PeerBaseline,
): ReadonlyArray<PeerBaselineView> {
  return recorded.spoken.map((spoken, landing) => {
    const forms = Object.entries(recorded.messages).flatMap(([key, kept]) => {
      const form = latestForm(kept, landing)
      return form === undefined ? [] : [[key, form] as const]
    })
    return {
      peerProtocol: recorded.peerProtocol,
      spoken,
      messages: Object.fromEntries(
        forms.map(([key, form]) => [key, reference(form.wire)]),
      ),
      definitions: recorded.definitions,
      typeMessages: Object.fromEntries(
        forms.flatMap(([key, form]) =>
          form.type === undefined ? [] : [[key, reference(form.type)]],
        ),
      ),
      typeDefinitions: recorded.definitions,
    }
  })
}

function lastForm(forms: ReadonlyArray<PeerBaselineForm>) {
  return forms.at(-1)
}

function peerBaselineUnion(
  recorded: PeerBaseline,
  current: AddressedProjection,
): PeerBaseline {
  const keys = new Set([
    ...Object.keys(recorded.messages),
    ...Object.keys(current.messages),
  ])
  const landing = recorded.spoken.length
  const changed = [...keys].filter((key) => {
    const landed = current.messages[key]
    const last = lastForm(recorded.messages[key] ?? [])
    return (
      landed !== undefined && (last === undefined || !sameForm(last, landed))
    )
  })
  if (changed.length === 0 && recorded.spoken.at(-1) === PEER_PROTOCOL_VERSION)
    return recorded
  const moved = new Set(changed)
  return {
    peerProtocol: recorded.peerProtocol,
    spoken: [...recorded.spoken, PEER_PROTOCOL_VERSION],
    messages: Object.fromEntries(
      [...keys].map((key) => {
        const kept = recorded.messages[key] ?? []
        const landed = current.messages[key]
        return [
          key,
          landed === undefined || !moved.has(key)
            ? kept
            : [...kept, { ...landed, landing }],
        ]
      }),
    ),
    definitions: { ...recorded.definitions, ...current.definitions },
  }
}

function peerBaselineText(baseline: PeerBaseline): string {
  const lines = (entries: ReadonlyArray<readonly [string, Json]>) =>
    [...entries]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(
        ([key, value], at, all) =>
          `    ${canonicalJson(key)}: ${canonicalJson(value)}${at === all.length - 1 ? "" : ","}`,
      )
  return [
    "{",
    `  "peerProtocol": ${baseline.peerProtocol},`,
    `  "spoken": ${canonicalJson([...baseline.spoken])},`,
    `  "messages": {`,
    ...lines(
      Object.entries(baseline.messages).map(([key, forms]) => [
        key,
        forms.map(
          (form): Json =>
            form.type === undefined
              ? { landing: form.landing, wire: form.wire }
              : { landing: form.landing, wire: form.wire, type: form.type },
        ),
      ]),
    ),
    "  },",
    `  "definitions": {`,
    ...lines(Object.entries(baseline.definitions)),
    "  }",
    "}",
    "",
  ].join("\n")
}

type MainPeerBaseline =
  | {
      readonly kind: "read"
      readonly commit: string
      readonly baseline: PeerBaseline
    }
  | { readonly kind: "none"; readonly commit: string }
  | { readonly kind: "unread"; readonly reason: string }

export type MainPeerBaselineText =
  | { readonly kind: "read"; readonly commit: string; readonly text: string }
  | { readonly kind: "none"; readonly commit: string }
  | { readonly kind: "unread"; readonly reason: string }

export const MainPeerBaselineText = Context.Reference<MainPeerBaselineText>(
  "@outer/distro/MainPeerBaselineText",
  {
    defaultValue: () => ({
      kind: "unread",
      reason: "the check was not given the parent commit's peer wire baseline",
    }),
  },
)

export const MAIN_PEER_BASELINE_PATH = PEER_BASELINE_PATH

function readMainPeerBaseline() {
  return Effect.gen(function* () {
    const given = yield* MainPeerBaselineText
    if (given.kind !== "read") return given satisfies MainPeerBaseline
    const decoded = yield* decodePeerBaseline(given.text).pipe(Effect.option)
    return Option.isSome(decoded)
      ? ({
          kind: "read",
          commit: given.commit,
          baseline: decoded.value,
        } satisfies MainPeerBaseline)
      : ({
          kind: "unread",
          reason: `main's ${PEER_BASELINE_PATH} at ${given.commit.slice(0, 10)} is not one this check reads`,
        } satisfies MainPeerBaseline)
  })
}

function newFactFamilyProblems(
  main: MainPeerBaseline,
  current: AddressedProjection,
): ReadonlyArray<string> {
  if (
    main.kind !== "read" ||
    main.baseline.peerProtocol !== PEER_PROTOCOL_OLDEST
  )
    return []
  const newFacts = Object.keys(current.messages)
    .filter(
      (key) =>
        splitMessageKey(key).message.startsWith(FACT_MESSAGE) &&
        main.baseline.messages[key] === undefined,
    )
    .map((key) => splitMessageKey(key).message)
  return newFacts.length === 0
    ? []
    : [
        `${[...new Set(newFacts)].slice(0, 8).join(", ")} ${newFacts.length === 1 ? "is a fleet fact family or version" : "are fleet fact families or versions"} the parent commit's peer wire baseline does not hold at peer protocol ${PEER_PROTOCOL_OLDEST}; an older computer holds every later fact of that stream behind one it cannot admit, so it lands only in a commit that moves PEER_PROTOCOL_OLDEST.`,
      ]
}

function peerBaselineOnMainProblems(
  main: MainPeerBaseline,
  recorded: PeerBaseline | null,
  current: AddressedProjection,
): ReadonlyArray<string> {
  const made = peerBaselineOnMain(main, current)
  if ("refused" in made) return [`${made.refused}.`]
  if (recorded === null) return []
  const expected = made.baseline
  const keys = new Set([
    ...Object.keys(expected.messages),
    ...Object.keys(recorded.messages),
  ])
  const differing = [...keys].filter(
    (key) =>
      canonicalJson(
        (expected.messages[key] ?? []).map((form) => ({ ...form })),
      ) !==
      canonicalJson(
        (recorded.messages[key] ?? []).map((form) => ({ ...form })),
      ),
  )
  const definitions = new Set([
    ...Object.keys(expected.definitions),
    ...Object.keys(recorded.definitions),
  ])
  const wrongDefinitions = [...definitions].filter(
    (digest) =>
      canonicalJson(expected.definitions[digest] ?? null) !==
      canonicalJson(recorded.definitions[digest] ?? null),
  )
  if (
    recorded.peerProtocol === expected.peerProtocol &&
    canonicalJson([...recorded.spoken]) ===
      canonicalJson([...expected.spoken]) &&
    differing.length === 0 &&
    wrongDefinitions.length === 0
  )
    return []
  const on = main.kind === "read" ? ` at ${main.commit.slice(0, 10)}` : ""
  return [
    `The peer wire baseline is not the one recording makes from the parent commit's${on} and this tree: ${
      differing.length > 0
        ? `${differing
            .slice(0, 8)
            .map((key) => splitMessageKey(key).message)
            .join(
              ", ",
            )}${differing.length > 8 ? ` and ${differing.length - 8} more` : ""} differ`
        : `${wrongDefinitions.length} definition(s) differ`
    }. Run ${RECORD_PEER_BASELINE} on this tree, for each commit on its own parent; it keeps every form the parent records and adds this tree's changed forms as one new landing.`,
  ]
}

function peerProjectionOf(projection: ContractProjection): ContractProjection {
  const between = (messages: Readonly<Record<string, Json>>) =>
    Object.fromEntries(
      Object.entries(messages).filter(([key]) => {
        const { message } = splitMessageKey(key)
        return isPeerBaselineMessage(message)
      }),
    )
  const messages = between(projection.messages)
  const typeMessages = between(projection.typeMessages ?? {})
  return {
    messages,
    definitions: definitionsReached(
      Object.values(messages),
      projection.definitions,
    ),
    typeMessages,
    typeDefinitions: definitionsReached(
      Object.values(typeMessages),
      projection.typeDefinitions ?? {},
    ),
  }
}

function freshPeerBaseline(current: AddressedProjection): PeerBaseline {
  return {
    peerProtocol: PEER_PROTOCOL_OLDEST,
    spoken: [PEER_PROTOCOL_VERSION],
    messages: Object.fromEntries(
      Object.entries(current.messages).map(([key, form]) => [
        key,
        [{ ...form, landing: 0 }],
      ]),
    ),
    definitions: current.definitions,
  }
}

function landingsStillSpoken(recorded: PeerBaseline): PeerBaseline | null {
  const first = recorded.spoken.findIndex(
    (spoken) => spoken >= PEER_PROTOCOL_OLDEST,
  )
  if (first < 0) return null
  return {
    peerProtocol: PEER_PROTOCOL_OLDEST,
    spoken: recorded.spoken.slice(first),
    messages: Object.fromEntries(
      Object.entries(recorded.messages).flatMap(([key, forms]) => {
        const start = latestForm(forms, first)
        const kept = [
          ...(start === undefined ? [] : [{ ...start, landing: 0 }]),
          ...forms
            .filter((form) => form.landing > first)
            .map((form) => ({ ...form, landing: form.landing - first })),
        ]
        return kept.length === 0 ? [] : [[key, kept] as const]
      }),
    ),
    definitions: recorded.definitions,
  }
}

function peerBaselineOnMain(
  main: MainPeerBaseline,
  current: AddressedProjection,
): { readonly baseline: PeerBaseline } | { readonly refused: string } {
  if (main.kind === "unread")
    return {
      refused: `the parent commit's peer wire baseline could not be read: ${main.reason}. The file is made from the parent commit's through git, so a commit can only add a landing to it`,
    }
  if (main.kind === "none") return { baseline: freshPeerBaseline(current) }
  if (main.baseline.peerProtocol < PEER_PROTOCOL_OLDEST) {
    const carried = landingsStillSpoken(main.baseline)
    return {
      baseline:
        carried === null
          ? freshPeerBaseline(current)
          : peerBaselineUnion(carried, current),
    }
  }
  if (main.baseline.peerProtocol > PEER_PROTOCOL_OLDEST)
    return {
      refused: `PEER_PROTOCOL_OLDEST is ${PEER_PROTOCOL_OLDEST}, below the ${main.baseline.peerProtocol} the parent commit's peer wire baseline records at ${main.commit.slice(0, 10)}; the oldest never moves back`,
    }
  return { baseline: peerBaselineUnion(main.baseline, current) }
}

export function recordPeerBaseline(repositoryRoot: string) {
  return Effect.gen(function* () {
    const main = yield* readMainPeerBaseline()
    const current = addressedProjection(
      peerProjectionOf(yield* projectContractMessages()),
    )
    const made = peerBaselineOnMain(main, current)
    if ("refused" in made)
      return yield* new ContractRevisionCheckError({
        message: `${made.refused}; nothing was recorded.`,
      })
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.writeFileString(
      path.join(repositoryRoot, PEER_BASELINE_PATH),
      peerBaselineText(made.baseline),
    )
    const landings = Object.values(made.baseline.messages).flatMap((forms) =>
      forms.map((form) => form.landing),
    )
    const newest = made.baseline.spoken.length - 1
    const mainNewest =
      main.kind === "read" &&
      main.baseline.peerProtocol === PEER_PROTOCOL_OLDEST
        ? main.baseline.spoken.length - 1
        : -1
    const added = landings.filter((landing) => landing > mainNewest).length
    return {
      peerProtocol: PEER_PROTOCOL_OLDEST,
      spoken: made.baseline.spoken.at(-1),
      landing: newest,
      added,
      landings: newest + 1,
      onMain: main.kind === "read" ? main.commit : null,
    }
  })
}

const RecordedJournalContractSchema = Schema.Struct({
  schema: Schema.Json,
  definitions: Schema.Record(Schema.String, Schema.Json),
  typeSchema: Schema.optionalKey(Schema.Json),
  typeDefinitions: Schema.Record(Schema.String, Schema.Json),
})
type RecordedJournalContract = typeof RecordedJournalContractSchema.Type

const decodeJournalContracts = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Record(Schema.String, RecordedJournalContractSchema),
  ),
)

function readJournalContracts(repositoryRoot: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const location = path.join(repositoryRoot, JOURNAL_CONTRACTS_PATH)
    if (!(yield* fileSystem.exists(location)))
      return new Map<string, RecordedJournalContract>()
    return new Map(
      Object.entries(
        yield* decodeJournalContracts(
          yield* fileSystem.readFileString(location),
        ),
      ),
    )
  })
}

function definitionsReached(
  roots: ReadonlyArray<Json | undefined>,
  definitions: Readonly<Record<string, Json>>,
) {
  const reached = new Set<string>()
  const waiting: Array<string> = []
  referencedNames(
    roots.filter((root) => root !== undefined),
    waiting,
  )
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (reached.has(name)) continue
    reached.add(name)
    referencedNames(definitions[name], waiting)
  }
  return Object.fromEntries(
    [...reached]
      .sort()
      .flatMap((name) =>
        definitions[name] === undefined ? [] : [[name, definitions[name]]],
      ),
  )
}

function unsealedJournalKeys(
  baseline: ContractProjection | null,
  projection: ContractProjection,
) {
  return Object.keys(projection.messages)
    .filter(
      (key) =>
        splitMessageKey(key).message.startsWith(JOURNAL_MESSAGE) &&
        baseline?.messages[key] === undefined,
    )
    .sort()
}

function recordedJournalContract(
  key: string,
  projection: ContractProjection,
): RecordedJournalContract {
  const schema = projection.messages[key] ?? NOTHING
  const typeSchema = projection.typeMessages?.[key]
  return {
    schema,
    definitions: definitionsReached([schema], projection.definitions),
    ...(typeSchema === undefined ? {} : { typeSchema }),
    typeDefinitions: definitionsReached(
      [typeSchema],
      projection.typeDefinitions ?? {},
    ),
  }
}

function journalContractProjection(
  key: string,
  contract: RecordedJournalContract,
): ContractProjection {
  return {
    messages: { [key]: contract.schema },
    definitions: contract.definitions,
    typeMessages:
      contract.typeSchema === undefined ? {} : { [key]: contract.typeSchema },
    typeDefinitions: contract.typeDefinitions,
  }
}

function inPlaceJournalChanges(
  contracts: ReadonlyMap<string, RecordedJournalContract>,
  projection: ContractProjection,
  rerecorded: ReadonlySet<string>,
) {
  const breaks: Array<ContractBreak> = []
  for (const [key, contract] of contracts) {
    const kept = projection.messages[key]
    const { message } = splitMessageKey(key)
    if (kept === undefined || rerecorded.has(message)) continue
    const recorded = journalContractProjection(key, contract)
    breaks.push(
      ...(readAsOf(kept) === null
        ? sameVersionBreaks(
            message,
            recorded,
            projection,
            contract.schema,
            kept,
            IN_PLACE,
          ).breaks
        : journalBreaks(
            message,
            contract.schema,
            recorded,
            projection,
            false,
            () => false,
          ).uncovered),
    )
  }
  return breaks
}

function journalContractsAfterStep(
  contracts: ReadonlyMap<string, RecordedJournalContract>,
  baseline: ContractProjection | null,
  projection: ContractProjection,
  rerecorded: ReadonlySet<string>,
) {
  return Object.fromEntries(
    unsealedJournalKeys(baseline, projection).map((key) => {
      const recorded = contracts.get(key)
      return [
        key,
        recorded === undefined || rerecorded.has(splitMessageKey(key).message)
          ? recordedJournalContract(key, projection)
          : recorded,
      ]
    }),
  )
}

function writeJournalContracts(
  repositoryRoot: string,
  contracts: Readonly<Record<string, RecordedJournalContract>>,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.writeFileString(
      path.join(repositoryRoot, JOURNAL_CONTRACTS_PATH),
      `${JSON.stringify(contracts, null, 2)}\n`,
    )
  })
}

const CLIENT_MESSAGE_PREFIXES = [
  "http:",
  "runtime:",
  "app:",
  "event:",
  "event ",
]

function isClientMessage(key: string) {
  return CLIENT_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

function referencedNames(value: Json | undefined, found: Array<string>) {
  const name = referenced(value)
  if (name !== null) found.push(name)
  if (Array.isArray(value))
    for (const part of value) referencedNames(part, found)
  else if (isObject(value))
    for (const part of Object.values(value)) referencedNames(part, found)
}

function clientContract(
  messages: Readonly<Record<string, Json>>,
  definitions: Readonly<Record<string, Json>>,
) {
  const kept = Object.fromEntries(
    Object.entries(messages).filter(([key]) => isClientMessage(key)),
  )
  const reached = new Set<string>()
  const waiting: Array<string> = []
  referencedNames(Object.values(kept), waiting)
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (reached.has(name)) continue
    reached.add(name)
    referencedNames(definitions[name], waiting)
  }
  return {
    messages: kept,
    definitions: Object.fromEntries(
      [...reached]
        .sort()
        .flatMap((name) =>
          definitions[name] === undefined ? [] : [[name, definitions[name]]],
        ),
    ),
  }
}

function withoutPeerMarks(value: Json): Json {
  if (Array.isArray(value)) return value.map(withoutPeerMarks)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, inner]) =>
      key === CONTRACT_KEPT_EXACT_ANNOTATION
        ? []
        : [[key, withoutPeerMarks(inner)]],
    ),
  )
}

function clientContractDigest(projection: ContractProjection) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(
        canonicalJson(
          withoutPeerMarks({
            encoded: clientContract(
              projection.messages,
              projection.definitions,
            ),
            decoded: clientContract(
              projection.typeMessages ?? {},
              projection.typeDefinitions ?? {},
            ),
          }),
        ),
      ),
    )
    return `sha256:${Hex.encode(digest)}`
  })
}

type ContractRevisionEntry = (typeof CONTRACT_REVISIONS)[number]

type ContractStep = {
  readonly recorded: "unchanged" | "folded" | "stepped"
  readonly entries: ReadonlyArray<ContractRevisionEntry>
}

const lastShippedRevision = Math.max(
  0,
  ...CONTRACT_REVISIONS.filter((entry) => entry.sealed === true).map(
    (entry) => entry.revision,
  ),
)

function shipped(entry: ContractRevisionEntry) {
  return entry.sealed === true || entry.revision <= lastShippedRevision
}

function contractStep(contract: string): ContractStep {
  const last = CONTRACT_REVISIONS.at(-1)
  const pending = PENDING_CONTRACT_RULES.map((rule) => rule.id)
  if (last === undefined)
    return {
      recorded: "stepped",
      entries: [{ revision: 1, rules: pending, contract }],
    }
  if (last.contract === contract && pending.length === 0)
    return { recorded: "unchanged", entries: CONTRACT_REVISIONS }
  if (last.contract === undefined)
    return {
      recorded: "stepped",
      entries: [
        ...CONTRACT_REVISIONS.map((entry) => ({
          ...entry,
          sealed: true as const,
        })),
        ...(pending.length === 0
          ? [{ revision: last.revision + 1, rules: [], contract }]
          : [
              { revision: last.revision + 1, rules: pending },
              { revision: last.revision + 2, rules: [], contract },
            ]),
      ],
    }
  if (!shipped(last))
    return {
      recorded: "folded",
      entries: [
        ...CONTRACT_REVISIONS.slice(0, -1),
        {
          revision: last.revision,
          rules: [...last.rules, ...pending],
          contract,
        },
      ],
    }
  return {
    recorded: "stepped",
    entries: [
      ...CONTRACT_REVISIONS,
      { revision: last.revision + 1, rules: pending, contract },
    ],
  }
}

function peerBaselineProblems(
  recorded: PeerBaseline | null,
): ReadonlyArray<string> {
  if (recorded === null)
    return [
      `No peer wire baseline is committed; run ${RECORD_PEER_BASELINE}, which makes it from the parent commit's and this tree, so the peer wire messages and fleet fact payloads of peer protocol ${PEER_PROTOCOL_OLDEST} are checked against it.`,
    ]
  if (recorded.peerProtocol === PEER_PROTOCOL_OLDEST) return []
  return [
    recorded.peerProtocol < PEER_PROTOCOL_OLDEST
      ? `PEER_PROTOCOL_OLDEST moved from ${recorded.peerProtocol}, which the peer wire baseline records, to ${PEER_PROTOCOL_OLDEST}; the commit that moves it records the baseline again with ${RECORD_PEER_BASELINE}.`
      : `PEER_PROTOCOL_OLDEST is ${PEER_PROTOCOL_OLDEST}, below the ${recorded.peerProtocol} the peer wire baseline records; the oldest never moves back.`,
  ]
}

const RECORD_PEER_BASELINE = "`bun run contract:peer-baseline`"

function callGroupOf(key: string): ReadonlyArray<string> {
  const { message } = splitMessageKey(key)
  const name = message.slice(PEER_MESSAGE.length)
  if (!isPeerWireMessage(name)) return [key]
  const related = new Set<string>([name])
  const own = peerCallKindsOf(name)
  if (own?.answeredBy !== undefined) related.add(own.answeredBy)
  for (const request of Object.keys(PEER_CALL_KINDS))
    if (
      isPeerWireMessage(request) &&
      peerCallKindsOf(request)?.answeredBy === name
    )
      related.add(request)
  return [...related].map((each) =>
    messageKey(`${PEER_MESSAGE}${each}`, "request"),
  )
}

function overLandings<A>(
  views: ReadonlyArray<PeerBaselineView>,
  family: string,
  groupOf: (key: string) => ReadonlyArray<string>,
  compared: (view: PeerBaselineView) => A,
): ReadonlyArray<{ readonly message: string; readonly result: A }> {
  const seen = new Set<string>()
  const found: Array<{ readonly message: string; readonly result: A }> = []
  const pick = (
    from: Readonly<Record<string, Json>> | undefined,
    keys: ReadonlyArray<string>,
  ) =>
    Object.fromEntries(
      keys.flatMap((key) => {
        const value = from?.[key]
        return value === undefined ? [] : [[key, value]]
      }),
    )
  for (const view of views)
    for (const key of Object.keys(view.messages)) {
      if (!splitMessageKey(key).message.startsWith(family)) continue
      const group = groupOf(key).filter(
        (member) => view.messages[member] !== undefined,
      )
      const memo = `${key}\u0000${view.spoken}\u0000${group
        .map(
          (member) =>
            `${member}=${canonicalJson(view.messages[member] ?? null)}|${canonicalJson(view.typeMessages?.[member] ?? null)}`,
        )
        .join(";")}`
      if (seen.has(memo)) continue
      seen.add(memo)
      found.push({
        message: splitMessageKey(key).message,
        result: compared({
          ...view,
          messages: pick(view.messages, group),
          typeMessages: pick(view.typeMessages, group),
        }),
      })
    }
  return found
}

function patternMatches(pattern: string, value: string): boolean {
  return Option.getOrElse(
    Option.liftThrowable(() => new RegExp(pattern, "u").test(value))(),
    () => true,
  )
}

function bounded(
  actual: number,
  expected: JsonObject,
  least: string,
  most: string,
): boolean {
  const low = member(expected, least)
  const high = member(expected, most)
  return (
    (!Predicate.isNumber(low) || actual >= low) &&
    (!Predicate.isNumber(high) || actual <= high)
  )
}

function withinBounds(value: Json, expected: JsonObject): boolean {
  if (Predicate.isString(value)) {
    const pattern = member(expected, "pattern")
    return (
      bounded(Array.from(value).length, expected, "minLength", "maxLength") &&
      (!Predicate.isString(pattern) || patternMatches(pattern, value))
    )
  }
  if (Predicate.isNumber(value)) {
    const above = member(expected, "exclusiveMinimum")
    const below = member(expected, "exclusiveMaximum")
    const step = member(expected, "multipleOf")
    return (
      bounded(value, expected, "minimum", "maximum") &&
      (!Predicate.isNumber(above) || value > above) &&
      (!Predicate.isNumber(below) || value < below) &&
      (!Predicate.isNumber(step) || step <= 0 || Number.isInteger(value / step))
    )
  }
  if (Array.isArray(value))
    return bounded(value.length, expected, "minItems", "maxItems")
  if (isObject(value))
    return bounded(
      Object.keys(value).length,
      expected,
      "minProperties",
      "maxProperties",
    )
  return true
}

function astsAt(
  ast: SchemaAST.AST,
  tokens: ReadonlyArray<string>,
  depth = 0,
): ReadonlyArray<SchemaAST.AST> {
  if (depth > 64) return []
  if (ast._tag === "Union")
    return ast.types.flatMap((each) => astsAt(each, tokens, depth + 1))
  if (ast._tag === "Suspend") return astsAt(ast.thunk(), tokens, depth + 1)
  const [token, ...rest] = tokens
  if (token === undefined) return [ast]
  if (ast._tag === "Objects")
    return token === CONTRACT_EVERY_ITEM
      ? ast.indexSignatures.flatMap((index) =>
          astsAt(index.type, rest, depth + 1),
        )
      : ast.propertySignatures
          .filter((property) => String(property.name) === token)
          .flatMap((property) => astsAt(property.type, rest, depth + 1))
  if (ast._tag === "Arrays" && token === CONTRACT_EVERY_ITEM)
    return [...ast.elements, ...ast.rest].flatMap((item) =>
      astsAt(item, rest, depth + 1),
    )
  return []
}

function thisBuildTakes(
  rule: PeerContractRule,
  value: Json,
): boolean | undefined {
  const name = rule.message.slice(PEER_MESSAGE.length)
  if (!isPeerWireMessage(name)) return undefined
  const found = astsAt(PEER_WIRE_SCHEMAS[name].ast, rule.tokens)
  return found.length === 0
    ? undefined
    : found.some((ast) =>
        Option.isSome(
          Schema.decodeUnknownOption(
            Schema.make<Schema.Codec<unknown, unknown>>(ast),
          )(value),
        ),
      )
}

function literalsAt(
  message: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  tokens: ReadonlyArray<string>,
): ReadonlySet<string> {
  const found = new Set<string>()
  const collect = (schema: Json | undefined, depth: number): void => {
    const each = resolved(schema, definitions)
    if (!isObject(each) || depth > 16) return
    const constant = member(each, "const")
    if (Predicate.isString(constant)) found.add(constant)
    for (const value of list(member(each, "enum")))
      if (Predicate.isString(value)) found.add(value)
    for (const word of ["anyOf", "oneOf"])
      for (const alternative of list(member(each, word)))
        collect(alternative, depth + 1)
  }
  for (const schema of schemasAt(message, tokens, definitions))
    collect(schema, 0)
  return found
}

function valueFits(
  value: Json,
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  depth = 0,
): boolean {
  const expected = resolved(schema, definitions)
  if (!isObject(expected) || depth > 64) return true
  const anyOf = [
    ...list(member(expected, "anyOf")),
    ...list(member(expected, "oneOf")),
  ]
  if (anyOf.length > 0)
    return anyOf.some((each) => valueFits(value, each, definitions, depth + 1))
  if (
    !list(member(expected, "allOf")).every((each) =>
      valueFits(value, each, definitions, depth + 1),
    )
  )
    return false
  const constant = member(expected, "const")
  if (
    constant !== undefined &&
    canonicalJson(constant) !== canonicalJson(value)
  )
    return false
  const enumerated = member(expected, "enum")
  if (
    Array.isArray(enumerated) &&
    !enumerated.some((each) => canonicalJson(each) === canonicalJson(value))
  )
    return false
  const type = member(expected, "type")
  const types = Array.isArray(type) ? type : type === undefined ? [] : [type]
  const actual = jsonType(value)
  if (
    types.length > 0 &&
    !types.some(
      (each) => each === actual || (each === "number" && actual === "integer"),
    )
  )
    return false
  if (!withinBounds(value, expected)) return false
  const not = member(expected, "not")
  if (not !== undefined && valueFits(value, not, definitions, depth + 1))
    return false
  if (Array.isArray(value))
    return value.every((item) =>
      valueFits(item, member(expected, "items"), definitions, depth + 1),
    )
  if (isObject(value)) {
    const properties = member(expected, "properties")
    return (
      strings(member(expected, "required")).every((name) =>
        Object.hasOwn(value, name),
      ) &&
      Object.entries(value).every(([name, inner]) =>
        valueFits(inner, member(properties, name), definitions, depth + 1),
      )
    )
  }
  return true
}

function parentsHolding(
  message: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  tokens: ReadonlyArray<string>,
  name: string,
): ReadonlyArray<JsonObject> {
  return schemasAt(message, tokens.slice(0, -1), definitions)
    .filter(isObject)
    .filter(
      (parent) => member(member(parent, "properties"), name) !== undefined,
    )
}

type PeerLanding = Pick<ContractProjection, "messages" | "definitions">

function landingSpeaking(
  views: ReadonlyArray<PeerBaselineView>,
  protocol: number,
  fallback: PeerLanding,
): PeerLanding {
  return views.filter((view) => view.spoken === protocol).at(-1) ?? fallback
}

function peerRuleFitProblems(
  rule: PeerContractRule,
  projection: ContractProjection,
  views: ReadonlyArray<PeerBaselineView>,
): ReadonlyArray<string> {
  const pointer = rule.pointer
  const key = rule.tokens.at(-1)
  if (key === undefined)
    return [
      `Peer rule ${rule.id} sits at the root of ${rule.message}; a peer rule names the field it changes, and a transform names the value it rewrites.`,
    ]
  const messageAt = messageKey(rule.message, rule.direction)
  const at = landingSpeaking(views, rule.peerProtocol, projection)
  const ownNumber =
    at === projection ? "this build" : `peer protocol ${rule.peerProtocol}`
  const older = views.filter((view) => view.spoken < rule.peerProtocol)
  const olderHolding = (name: string) =>
    older.flatMap((view) =>
      parentsHolding(
        view.messages[messageAt],
        view.definitions,
        rule.tokens,
        name,
      ).map((parent) => ({ parent, view })),
    )
  const currentHolding = (name: string) =>
    parentsHolding(at.messages[messageAt], at.definitions, rule.tokens, name)
  const fitsAt = (
    value: Json,
    parents: ReadonlyArray<JsonObject>,
    definitions: Readonly<Record<string, Json>>,
  ) =>
    parents.every((parent) =>
      valueFits(value, member(member(parent, "properties"), key), definitions),
    ) &&
    (rule.peerProtocol !== PEER_PROTOCOL_VERSION ||
      thisBuildTakes(rule, value) !== false)
  const problems: Array<string> = []
  const change = rule.change
  const sharing = currentHolding(key).length
  if (sharing > 1 && (change.kind === "rename" || change.kind === "transform"))
    problems.push(
      `Peer rule ${rule.id} names ${pointer}, which ${sharing} members of a union in ${rule.message} hold, so it would ${change.kind} it in every one of them; name a pointer only one member has.`,
    )
  if (change.kind === "rename") {
    if (olderHolding(key).length === 0)
      problems.push(
        `Peer rule ${rule.id} renames ${pointer}, which no older build's ${rule.message} has.`,
      )
    if (currentHolding(change.to).length === 0)
      problems.push(
        `Peer rule ${rule.id} renames ${pointer} to ${change.to}, which ${ownNumber}'s ${rule.message} does not have.`,
      )
  }
  if (change.kind === "add") {
    if (olderHolding(key).length > 0)
      problems.push(
        `Peer rule ${rule.id} adds ${pointer}, which older builds already have; an add would drop it going down though they read it, so a change of whether it is required is a default rule, which fills it only on the way to the side that requires it.`,
      )
    const found = currentHolding(key)
    if (found.length === 0)
      problems.push(
        `Peer rule ${rule.id} adds ${pointer}, which ${ownNumber}'s ${rule.message} does not have.`,
      )
    else if (!fitsAt(change.value, found, at.definitions))
      problems.push(
        `Peer rule ${rule.id} fills ${pointer} with ${canonicalJson(change.value).slice(0, 80)}, which ${ownNumber}'s ${rule.message} refuses there.`,
      )
  }
  if (change.kind === "remove") {
    const found = olderHolding(key)
    if (found.length === 0)
      problems.push(
        `Peer rule ${rule.id} removes ${pointer}, which no older build's ${rule.message} has.`,
      )
    if (currentHolding(key).length > 0)
      problems.push(
        `Peer rule ${rule.id} removes ${pointer}, which ${ownNumber} still has; a remove would drop it going up though it is read there, so a change of whether it is required is a default rule, which fills it only on the way to the side that requires it.`,
      )
    const restore = change.restore
    if (
      restore !== undefined &&
      found.some(
        ({ parent, view }) =>
          !valueFits(
            restore,
            member(member(parent, "properties"), key),
            view.definitions,
          ),
      )
    )
      problems.push(
        `Peer rule ${rule.id} restores ${pointer} with ${canonicalJson(restore).slice(0, 80)}, which an older build's ${rule.message} refuses there.`,
      )
  }
  if (change.kind === "default") {
    const before = olderHolding(key)
    const after = currentHolding(key)
    if (before.length === 0 || after.length === 0)
      problems.push(
        `Peer rule ${rule.id} gives ${pointer} a default, which ${before.length === 0 ? "no older build's" : `${ownNumber}'s`} ${rule.message} does not have; a default changes only whether a field both sides have is required.`,
      )
    else if (change.requiredBy === "newer") {
      if (!after.every((parent) => requiredIn(parent, key)))
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} for the newer side, where ${rule.message} does not require it.`,
        )
      if (before.every(({ parent }) => requiredIn(parent, key)))
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} for the newer side, which every older build already sends.`,
        )
      if (!fitsAt(change.value, after, at.definitions))
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} with ${canonicalJson(change.value).slice(0, 80)}, which ${ownNumber}'s ${rule.message} refuses there.`,
        )
    } else {
      const requiring = before.filter(({ parent }) => requiredIn(parent, key))
      if (requiring.length === 0)
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} for the older side, where no older build's ${rule.message} requires it.`,
        )
      if (after.every((parent) => requiredIn(parent, key)))
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} for the older side, which ${ownNumber} always sends.`,
        )
      if (
        requiring.some(
          ({ parent, view }) =>
            !valueFits(
              change.value,
              member(member(parent, "properties"), key),
              view.definitions,
            ),
        )
      )
        problems.push(
          `Peer rule ${rule.id} fills ${pointer} with ${canonicalJson(change.value).slice(0, 80)}, which an older build's ${rule.message} refuses there.`,
        )
    }
  }
  if (change.kind === "literals") {
    const newer = Object.values(change.map)
    if (new Set(newer).size !== newer.length)
      problems.push(
        `Peer rule ${rule.id} maps two older literals at ${pointer} to one newer literal, so going down it cannot tell which to send.`,
      )
    const olderLiterals = new Set(
      older.flatMap((view) => [
        ...literalsAt(view.messages[messageAt], view.definitions, rule.tokens),
      ]),
    )
    const merged = newer.filter(
      (literal) =>
        olderLiterals.has(literal) && !Object.hasOwn(change.map, literal),
    )
    if (merged.length > 0)
      problems.push(
        `Peer rule ${rule.id} maps an older literal at ${pointer} to ${merged.join(", ")}, which older builds also send as itself, so going down every newer ${merged[0]} would arrive as the mapped one.`,
      )
    const kept = literalsAt(at.messages[messageAt], at.definitions, rule.tokens)
    const reused = Object.keys(change.map).filter((literal) =>
      kept.has(literal),
    )
    if (reused.length > 0)
      problems.push(
        `Peer rule ${rule.id} maps ${reused.join(", ")} at ${pointer}, which ${ownNumber}'s ${rule.message} still has, so going down a newer ${reused[0]} and a mapped one would arrive as the same literal.`,
      )
  }
  if (
    change.kind === "transform" &&
    olderHolding(key).length === 0 &&
    currentHolding(key).length === 0
  )
    problems.push(
      `Peer rule ${rule.id} transforms ${pointer}, which neither ${ownNumber}'s nor an older build's ${rule.message} has.`,
    )
  return problems
}

function peerRuleProblems(
  projection: ContractProjection,
  views: ReadonlyArray<PeerBaselineView>,
): ReadonlyArray<string> {
  const ids = new Set<string>()
  return PEER_CONTRACT_RULES.flatMap((rule) => {
    const name = rule.message.slice(PEER_MESSAGE.length)
    const problems: Array<string> = []
    if (ids.has(rule.id))
      problems.push(`Peer rule ${rule.id} is defined twice.`)
    ids.add(rule.id)
    if (!isPeerWireMessage(name))
      return [
        ...problems,
        `Peer rule ${rule.id} names ${rule.message}, which PEER_WIRE_SCHEMAS does not list.`,
      ]
    if (peerWireKeptExact(name))
      problems.push(
        `Peer rule ${rule.id} rewrites ${rule.message}, which is kept exactly as it arrives; it changes only by moving PEER_PROTOCOL_OLDEST.`,
      )
    if (PEER_SENT_UNTRANSLATED.some((untranslated) => untranslated === name))
      problems.push(
        `Peer rule ${rule.id} names ${rule.message}, which is sent or read untranslated where it is exchanged (PEER_SENT_UNTRANSLATED), so a rule on it would change nothing between computers.`,
      )
    if (rule.change.kind === "retire")
      problems.push(
        `Peer rule ${rule.id} retires ${rule.message}; a peer message leaves only when PEER_PROTOCOL_OLDEST passes every computer that sends it.`,
      )
    if (rule.peerProtocol > PEER_PROTOCOL_VERSION)
      problems.push(
        `Peer rule ${rule.id} is for peer protocol ${rule.peerProtocol}, newer than this build's ${PEER_PROTOCOL_VERSION}.`,
      )
    if (rule.peerProtocol <= PEER_PROTOCOL_OLDEST)
      problems.push(
        `Peer rule ${rule.id} is for peer protocol ${rule.peerProtocol}, at or below the oldest, ${PEER_PROTOCOL_OLDEST}, so no computer this build exchanges with needs it; remove it.`,
      )
    if (contractPointerTokens(rule.pointer).length !== rule.tokens.length)
      problems.push(`Peer rule ${rule.id} has an unreadable pointer.`)
    const chain = peerRuleChainProblem(rule, name)
    if (chain !== undefined)
      problems.push(`Peer rule ${rule.id} does not compile: ${chain}`)
    return [...problems, ...peerRuleFitProblems(rule, projection, views)]
  }).concat(
    [...new Set(PEER_CONTRACT_RULES.map((rule) => rule.message))].flatMap(
      (message) => {
        const name = message.slice(PEER_MESSAGE.length)
        if (!isPeerWireMessage(name)) return []
        const chain = peerMessageChainProblem(name)
        return chain === undefined
          ? []
          : [
              `The peer rules on ${message} do not compile together, from the oldest to the newest: ${chain}`,
            ]
      },
    ),
  )
}

function mustUnderstandProblems(
  projection: ContractProjection,
  views: ReadonlyArray<PeerBaselineView>,
): ReadonlyArray<string> {
  const ids = new Set<string>()
  return PEER_MUST_UNDERSTAND.flatMap((entry) => {
    const problems: Array<string> = []
    if (ids.has(entry.id))
      problems.push(`Must-understand entry ${entry.id} is defined twice.`)
    ids.add(entry.id)
    if (peerWireKeptExact(entry.message))
      problems.push(
        `Must-understand entry ${entry.id} names ${entry.message}, which is kept exactly as it arrives; a change to it needs a move of PEER_PROTOCOL_OLDEST.`,
      )
    if (!peerRequestAsked(entry.message))
      problems.push(
        `Must-understand entry ${entry.id} names ${entry.message}, which no computer checks before sending; only a request sent through askComputer (PEER_REQUESTS_ASKED) is held back from a computer that would not understand it.`,
      )
    if (
      entry.peerProtocol <= PEER_PROTOCOL_OLDEST ||
      entry.peerProtocol > PEER_PROTOCOL_VERSION
    )
      problems.push(
        `Must-understand entry ${entry.id} is for peer protocol ${entry.peerProtocol}, outside this build's ${PEER_PROTOCOL_OLDEST} to ${PEER_PROTOCOL_VERSION}; it is removed once the oldest reaches it.`,
      )
    const key = messageKey(`${PEER_MESSAGE}${entry.message}`, "request")
    const signedAbove = signedPointersOf(
      `${PEER_MESSAGE}${entry.message}`,
    ).find(
      (signed) =>
        signed.length < entry.at.length && underPointer([signed], entry.at),
    )
    if (entry.withheld === "field" && signedAbove !== undefined)
      problems.push(
        `Must-understand entry ${entry.id} takes ${contractPointer(entry.at)} out of ${entry.message}, inside the body signed at ${contractPointer(signedAbove)}, so the older computer would get a body whose signature no longer holds; withhold its unit instead.`,
      )
    if (
      schemasAt(projection.messages[key], entry.at, projection.definitions)
        .length === 0
    )
      problems.push(
        `Must-understand entry ${entry.id} names ${contractPointer(entry.at)} in ${entry.message}, which the message does not have.`,
      )
    const already = views.find(
      (view) =>
        view.spoken < entry.peerProtocol &&
        schemasAt(view.messages[key], entry.at, view.definitions).length > 0,
    )
    if (already !== undefined)
      problems.push(
        `Must-understand entry ${entry.id} names ${contractPointer(entry.at)} in ${entry.message}, which builds at peer protocol ${already.spoken} already send, so holding it back from them would stop a field they read.`,
      )
    return problems
  })
}

type PeerTravel = "up" | "down"

type Rewritten = { readonly schema: Json | undefined; readonly hits: number }

function withEntries(
  object: JsonObject,
  entries: Readonly<Record<string, Json>>,
): JsonObject {
  return Object.fromEntries([
    ...Object.entries(object),
    ...Object.entries(entries),
  ])
}

function rewrittenAt(
  value: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  tokens: ReadonlyArray<string>,
  edit: (parent: JsonObject) => JsonObject | null,
  depth = 0,
): Rewritten {
  const unchanged = { schema: value, hits: 0 }
  const schema = resolved(value, definitions)
  if (!isObject(schema) || depth > 64) return unchanged
  for (const word of ["anyOf", "oneOf", "allOf"]) {
    const alternatives = list(member(schema, word))
    if (alternatives.length === 0) continue
    const rewritten = alternatives.map((alternative) =>
      rewrittenAt(alternative, definitions, tokens, edit, depth + 1),
    )
    const hits = rewritten.reduce((sum, each) => sum + each.hits, 0)
    return hits === 0
      ? unchanged
      : {
          schema: withEntries(schema, {
            [word]: rewritten.map((each) => each.schema ?? null),
          }),
          hits,
        }
  }
  const [token, ...rest] = tokens
  if (token === undefined) {
    const edited = edit(schema)
    return edited === null ? unchanged : { schema: edited, hits: 1 }
  }
  if (token === CONTRACT_EVERY_ITEM) {
    for (const word of ["items", "additionalProperties"]) {
      const inner = member(schema, word)
      if (!isObject(inner)) continue
      const rewritten = rewrittenAt(inner, definitions, rest, edit, depth + 1)
      return rewritten.hits === 0
        ? unchanged
        : {
            schema: withEntries(schema, { [word]: rewritten.schema ?? null }),
            hits: rewritten.hits,
          }
    }
    return unchanged
  }
  const properties = member(schema, "properties")
  const child = member(properties, token)
  if (!isObject(properties) || child === undefined) return unchanged
  const rewritten = rewrittenAt(child, definitions, rest, edit, depth + 1)
  return rewritten.hits === 0
    ? unchanged
    : {
        schema: withEntries(schema, {
          properties: withEntries(properties, {
            [token]: rewritten.schema ?? null,
          }),
        }),
        hits: rewritten.hits,
      }
}

function withProperty(
  parent: JsonObject,
  key: string,
  schema: Json,
  required: boolean,
): JsonObject {
  const properties = member(parent, "properties")
  const kept = strings(member(parent, "required")).filter(
    (name) => name !== key,
  )
  return withEntries(parent, {
    properties: withEntries(isObject(properties) ? properties : {}, {
      [key]: schema,
    }),
    required: required ? [...kept, key] : kept,
  })
}

function withoutProperty(parent: JsonObject, key: string): JsonObject | null {
  const properties = member(parent, "properties")
  if (!isObject(properties) || !Object.hasOwn(properties, key)) return null
  return withEntries(parent, {
    properties: Object.fromEntries(
      Object.entries(properties).filter(([name]) => name !== key),
    ),
    required: strings(member(parent, "required")).filter(
      (name) => name !== key,
    ),
  })
}

function requiredIn(parent: JsonObject, key: string) {
  return strings(member(parent, "required")).includes(key)
}

function mappedLiterals(
  schema: Json | undefined,
  map: ReadonlyMap<string, string>,
  definitions: Readonly<Record<string, Json>>,
  depth = 0,
): Json | undefined {
  const own = resolved(schema, definitions)
  if (!isObject(own) || depth > 16) return schema
  const swap = (value: Json): Json =>
    Predicate.isString(value) ? (map.get(value) ?? value) : value
  const enumerated = member(own, "enum")
  const constant = member(own, "const")
  const mapped: Record<string, Json> = {}
  if (Array.isArray(enumerated)) mapped["enum"] = enumerated.map(swap)
  if (constant !== undefined) mapped["const"] = swap(constant)
  for (const word of ["anyOf", "oneOf"]) {
    const alternatives = list(member(own, word))
    if (alternatives.length > 0)
      mapped[word] = alternatives.map(
        (alternative) =>
          mappedLiterals(alternative, map, definitions, depth + 1) ?? null,
      )
  }
  return withEntries(own, mapped)
}

function discriminants(
  parent: JsonObject,
  definitions: Readonly<Record<string, Json>>,
): ReadonlyMap<string, string> {
  const properties = member(parent, "properties")
  if (!isObject(properties)) return new Map()
  return new Map(
    Object.entries(properties).flatMap(([name, schema]) => {
      const own = resolved(schema, definitions)
      const constant = member(own, "const")
      const enumerated = list(member(own, "enum"))
      const literal =
        constant !== undefined
          ? constant
          : enumerated.length === 1
            ? enumerated[0]
            : undefined
      return Predicate.isString(literal) ? [[name, literal] as const] : []
    }),
  )
}

function sameMember(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  return [...left].every(
    ([name, literal]) => !right.has(name) || right.get(name) === literal,
  )
}

type PeerOtherSide = {
  readonly schema: Json | undefined
  readonly definitions: Readonly<Record<string, Json>>
}

function translatedSchema(
  schema: Json | undefined,
  definitions: Readonly<Record<string, Json>>,
  otherFor: (rule: PeerContractRule) => PeerOtherSide,
  rules: ReadonlyArray<PeerContractRule>,
  travel: PeerTravel,
): Json | undefined {
  const ordered = [...rules].sort((left, right) =>
    travel === "up"
      ? left.peerProtocol - right.peerProtocol
      : right.peerProtocol - left.peerProtocol,
  )
  let current = schema
  for (const rule of ordered) {
    const key = rule.tokens.at(-1) ?? ""
    const change = rule.change
    const parentTokens = rule.tokens.slice(0, -1)
    const other = otherFor(rule)
    const otherParents = schemasAt(
      other.schema,
      parentTokens,
      other.definitions,
    )
      .filter(isObject)
      .map((parent) => ({
        parent,
        literals: discriminants(parent, other.definitions),
      }))
    const theirs = (parent: JsonObject) => {
      const own = discriminants(parent, definitions)
      for (const each of otherParents) {
        const property = member(member(each.parent, "properties"), key)
        if (property !== undefined && sameMember(own, each.literals))
          return { schema: property, required: requiredIn(each.parent, key) }
      }
      return undefined
    }
    const edit = (parent: JsonObject): JsonObject | null => {
      const properties = member(parent, "properties")
      const has = (name: string) =>
        isObject(properties) && Object.hasOwn(properties, name)
      if (change.kind === "rename") {
        const [from, to] = travel === "up" ? [key, change.to] : [change.to, key]
        if (!has(from) || !isObject(properties)) return null
        const moved = properties[from] ?? null
        const without = withoutProperty(parent, from)
        return without === null
          ? null
          : withProperty(without, to, moved, requiredIn(parent, from))
      }
      const fill = () => {
        const found = theirs(parent)
        return found === undefined
          ? null
          : withProperty(parent, key, found.schema, true)
      }
      if (change.kind === "add")
        return travel === "up" ? fill() : withoutProperty(parent, key)
      if (change.kind === "remove")
        return travel === "up"
          ? withoutProperty(parent, key)
          : change.restore === undefined
            ? null
            : fill()
      if (change.kind === "literals" && key === CONTRACT_EVERY_ITEM) {
        const pairs = new Map(
          Object.entries(change.map).map(([older, newer]) =>
            travel === "up" ? [older, newer] : [newer, older],
          ),
        )
        const mapped: Record<string, Json> = {}
        for (const word of ["items", "additionalProperties"]) {
          const inner = member(parent, word)
          if (isObject(inner))
            mapped[word] = mappedLiterals(inner, pairs, definitions) ?? null
        }
        return Object.keys(mapped).length === 0
          ? null
          : withEntries(parent, mapped)
      }
      if (change.kind === "default") {
        const own = isObject(properties) ? properties[key] : undefined
        if ((change.requiredBy === "newer") !== (travel === "up"))
          return own === undefined
            ? null
            : withProperty(parent, key, own, false)
        const filled = own ?? theirs(parent)?.schema
        return filled === undefined
          ? null
          : withProperty(parent, key, filled, true)
      }
      if (!has(key) || !isObject(properties)) return null
      if (change.kind === "literals") {
        const pairs = new Map(
          Object.entries(change.map).map(([older, newer]) =>
            travel === "up" ? [older, newer] : [newer, older],
          ),
        )
        return withProperty(
          parent,
          key,
          mappedLiterals(properties[key], pairs, definitions) ?? null,
          requiredIn(parent, key),
        )
      }
      if (change.kind === "transform") {
        const found = theirs(parent)
        return found === undefined
          ? withoutProperty(parent, key)
          : withProperty(parent, key, found.schema, requiredIn(parent, key))
      }
      return null
    }
    current = rewrittenAt(current, definitions, parentTokens, edit).schema
  }
  return current
}

function peerRulesFor(
  message: string,
  spoken: number,
): ReadonlyArray<PeerContractRule> {
  return PEER_CONTRACT_RULES.filter(
    (rule) =>
      rule.message === message &&
      rule.peerProtocol > spoken &&
      rule.peerProtocol <= PEER_PROTOCOL_VERSION &&
      rule.change.kind !== "retire",
  )
}

function translatedPeerChanges(
  view: PeerBaselineView,
  current: ContractProjection,
  found: ReadonlyArray<ContractBreak>,
  views: ReadonlyArray<PeerBaselineView>,
): ReadonlyArray<ContractBreak> {
  const ruled = new Set(
    Object.keys(view.messages)
      .map((key) => splitMessageKey(key).message)
      .filter((message) => peerRulesFor(message, view.spoken).length > 0),
  )
  if (ruled.size === 0) return found
  const between = views.filter(
    (each) => each.spoken > view.spoken && each.spoken <= PEER_PROTOCOL_VERSION,
  )
  const merged = Object.assign(
    {},
    view.definitions,
    ...between.map((each) => each.definitions),
    current.definitions,
  )
  const mergedTypes = Object.assign(
    {},
    view.typeDefinitions,
    ...between.map((each) => each.typeDefinitions),
    current.typeDefinitions,
  )
  const landingFor = (
    rule: PeerContractRule,
    travel: PeerTravel,
    to: ContractProjection,
  ): ContractProjection =>
    travel === "up"
      ? (between.filter((each) => each.spoken === rule.peerProtocol).at(-1) ??
        to)
      : (between
          .filter((each) => each.spoken < rule.peerProtocol)
          .reduce<PeerBaselineView | undefined>(
            (newest, each) =>
              newest === undefined || each.spoken >= newest.spoken
                ? each
                : newest,
            undefined,
          ) ?? to)
  const side = (
    from: ContractProjection,
    to: ContractProjection,
    travel: PeerTravel,
  ) => {
    const messages = { ...from.messages }
    const typeMessages = { ...from.typeMessages }
    for (const message of ruled) {
      const key = messageKey(message, "request")
      const rules = peerRulesFor(message, view.spoken)
      messages[key] =
        translatedSchema(
          from.messages[key],
          merged,
          (rule) => ({
            schema: landingFor(rule, travel, to).messages[key],
            definitions: merged,
          }),
          rules,
          travel,
        ) ?? null
      if (typeMessages[key] !== undefined)
        typeMessages[key] =
          translatedSchema(
            typeMessages[key],
            mergedTypes,
            (rule) => ({
              schema: landingFor(rule, travel, to).typeMessages?.[key],
              definitions: mergedTypes,
            }),
            rules,
            travel,
          ) ?? null
    }
    return {
      ...from,
      messages,
      typeMessages,
      definitions: merged,
      typeDefinitions: mergedTypes,
    }
  }
  const up = side(view, current, "up")
  const down = side(current, view, "down")
  const onRuled = (breaks: ReadonlyArray<ContractBreak>) =>
    breaks.filter((broken) => ruled.has(broken.message))
  return distinctBreaks([
    ...found.filter((broken) => !ruled.has(broken.message)),
    ...onRuled(peerWireChanges({ ...view, ...up }, current)),
    ...onRuled(peerWireChanges(view, down)),
  ])
}

function breaksOf(
  breaks: ReadonlyArray<ContractBreak>,
  message: string,
): ReadonlyArray<ContractBreak> {
  return breaks.filter((broken) => broken.message === message)
}

function contractRevisionReport(
  repositoryRoot: string,
  rerecorded: ReadonlySet<string> = new Set(),
) {
  return Effect.gen(function* () {
    const main = yield* readMainPeerBaseline()
    const baseline = yield* readContractBaseline(repositoryRoot)
    const projection = yield* projectContractMessages()
    const contracts = yield* readJournalContracts(repositoryRoot)
    const inPlace = inPlaceJournalChanges(contracts, projection, rerecorded)
    const unrecorded = unsealedJournalKeys(baseline, projection).filter(
      (key) => !contracts.has(key),
    )
    const breaks =
      baseline === null ? [] : breakingContractChanges(baseline, projection)
    const peerProtocolMoved =
      baseline !== null && PEER_PROTOCOL_OLDEST > baseline.peerProtocol
    const peerBaseline = yield* readPeerBaseline(repositoryRoot)
    const addressed = addressedProjection(peerProjectionOf(projection))
    const madeOnMain = peerBaselineOnMain(main, addressed)
    const comparedBaseline =
      "baseline" in madeOnMain ? madeOnMain.baseline : peerBaseline
    const views =
      comparedBaseline === null ? [] : peerBaselineViews(comparedBaseline)
    const oldestMoved =
      comparedBaseline !== null &&
      PEER_PROTOCOL_OLDEST > comparedBaseline.peerProtocol
    const journal =
      baseline === null
        ? { breaks: [], uncovered: [], covered: [] }
        : storedDataChanges(
            baseline,
            projection,
            peerProtocolMoved,
            JOURNAL_MESSAGE,
            (message, kept, signed) =>
              oldestMoved
                ? false
                : views.length === 0 ||
                  views.some((view) =>
                    signedChangedSince(view, projection, message, kept, signed),
                  ),
          )
    const factViews = overLandings(
      views,
      FACT_MESSAGE,
      (key) => [key],
      (view) => storedDataChanges(view, projection, oldestMoved, FACT_MESSAGE),
    )
    const facts = {
      breaks: distinctBreaks(
        factViews.flatMap((found) =>
          breaksOf(found.result.breaks, found.message),
        ),
      ),
      uncovered: distinctBreaks(
        factViews.flatMap((found) =>
          breaksOf(found.result.uncovered, found.message),
        ),
      ),
      covered: distinctBreaks(
        factViews.flatMap((found) =>
          breaksOf(found.result.covered, found.message),
        ),
      ),
    }
    const unreadableFacts =
      baseline === null
        ? []
        : storedDataChanges(baseline, projection, true, FACT_MESSAGE).uncovered
    const stored = {
      breaks: distinctBreaks([
        ...journal.breaks,
        ...facts.breaks,
        ...unreadableFacts,
      ]),
      uncovered: distinctBreaks([
        ...journal.uncovered,
        ...facts.uncovered,
        ...unreadableFacts,
      ]),
      covered: [...journal.covered, ...facts.covered].filter(
        (broken) =>
          !unreadableFacts.some(
            (unreadable) =>
              unreadable.message === broken.message &&
              unreadable.pointer === broken.pointer &&
              unreadable.change === broken.change,
          ),
      ),
    }
    const peerViews = overLandings(views, PEER_MESSAGE, callGroupOf, (view) => {
      const found = peerWireChanges(view, projection)
      return {
        found,
        uncovered: translatedPeerChanges(view, projection, found, views),
      }
    })
    const lostMarks = marksTheProjectionLoses(projection)
    const peer = distinctBreaks([
      ...peerViews.flatMap((found) =>
        breaksOf(found.result.found, found.message),
      ),
      ...lostMarks,
    ])
    const peerUncovered = distinctBreaks([
      ...peerViews.flatMap((found) =>
        breaksOf(found.result.uncovered, found.message),
      ),
      ...lostMarks,
    ])
    const report: ContractRevisionReport = {
      baseline: baseline?.revision ?? null,
      revision: CONTRACT_REVISION,
      peerProtocol: {
        sealed: baseline?.peerProtocol ?? null,
        recorded: peerBaseline?.peerProtocol ?? null,
        current: PEER_PROTOCOL_VERSION,
      },
      breaks: [...breaks, ...stored.breaks, ...peer, ...inPlace],
      uncovered: [
        ...inPlace,
        ...uncoveredContractChanges(
          breaks,
          CONTRACT_RULES.filter(
            (rule) =>
              baseline === null ||
              contractRuleRevision(rule) > baseline.revision,
          ),
        ),
        ...stored.uncovered,
        ...(oldestMoved ? [] : peerUncovered),
      ],
      coveredByPeerProtocol: [...stored.covered, ...(oldestMoved ? peer : [])],
      problems: [
        ...unboundRequestProblems(),
        ...peerBaselineProblems(peerBaseline),
        ...peerBaselineOnMainProblems(main, peerBaseline, addressed),
        ...newFactFamilyProblems(main, addressed),
        ...contractRuleProblems(projection, baseline),
        ...peerRuleProblems(projection, views),
        ...mustUnderstandProblems(projection, views),
        ...journalRuleProblems(projection),
        ...(main.kind === "read" &&
        PEER_PROTOCOL_VERSION < Math.max(...main.baseline.spoken)
          ? [
              `PEER_PROTOCOL_VERSION is ${PEER_PROTOCOL_VERSION}, below the ${Math.max(...main.baseline.spoken)} a build on main already landed at; the newest never moves back.`,
            ]
          : []),
        ...(PEER_PROTOCOL_OLDEST > PEER_PROTOCOL_VERSION
          ? [
              `The oldest peer protocol, ${PEER_PROTOCOL_OLDEST}, is newer than the newest, ${PEER_PROTOCOL_VERSION}.`,
            ]
          : []),
        ...(baseline !== null && PEER_PROTOCOL_VERSION < baseline.peerProtocol
          ? [
              `The peer protocol moved back from ${baseline.peerProtocol}, which the sealed baseline records, to ${PEER_PROTOCOL_VERSION}.`,
            ]
          : []),
      ],
      projection,
      journalContracts: journalContractsAfterStep(
        contracts,
        baseline,
        projection,
        rerecorded,
      ),
      journalContractsRecorded: contracts,
      journalContractsUnrecorded: unrecorded.map(
        (key) => splitMessageKey(key).message,
      ),
      contract: {
        recorded: CONTRACT_REVISIONS.at(-1)?.contract ?? null,
        current: yield* clientContractDigest(projection),
      },
    }
    return report
  })
}

export function checkContractRevision(repositoryRoot: string) {
  return Effect.map(contractRevisionReport(repositoryRoot), (unstepped) => {
    const report =
      unstepped.journalContractsUnrecorded.length === 0
        ? unstepped
        : {
            ...unstepped,
            problems: [
              ...unstepped.problems,
              `Journal kind versions no release has sealed are not recorded in ${JOURNAL_CONTRACTS_PATH}, so a later change to them in place would go unseen: ${unstepped.journalContractsUnrecorded.join(", ")}; run bun run contract:step.`,
            ],
          }
    const step = contractStep(report.contract.current)
    const next = step.entries.at(-1)?.revision ?? CONTRACT_REVISION
    const changed = `The contract an app or the outer command reads changed since revision ${CONTRACT_REVISIONS.at(-1)?.revision ?? 0} was recorded (${report.contract.recorded ?? "no contract recorded"}, now ${report.contract.current}); run bun run contract:step`
    return step.recorded === "unchanged"
      ? report
      : {
          ...report,
          problems: [
            ...report.problems,
            step.recorded === "folded"
              ? `${changed}, which records it in revision ${next}: no release has sealed revision ${next}, so a Gateway of another build of it is told apart by its contract digest.`
              : `${changed}, so this build speaks revision ${next} and an older Gateway refuses it as newer instead of answering in contracts it cannot read.`,
          ],
        }
  })
}

function quoted(value: string) {
  return JSON.stringify(value)
}

function renderRevisionEntry(entry: ContractRevisionEntry) {
  const inline = `    rules: [${entry.rules.map(quoted).join(", ")}],`
  const rules =
    inline.length <= 80
      ? inline
      : [
          "    rules: [",
          ...entry.rules.map((id) => `      ${quoted(id)},`),
          "    ],",
        ].join("\n")
  return [
    "  {",
    `    revision: ${entry.revision},`,
    rules,
    ...(entry.contract === undefined
      ? []
      : `    contract: ${quoted(entry.contract)},`.length <= 80
        ? [`    contract: ${quoted(entry.contract)},`]
        : ["    contract:", `      ${quoted(entry.contract)},`]),
    ...(entry.sealed === true ? ["    sealed: true,"] : []),
    "  },",
  ].join("\n")
}

function renderContractRevisions(
  entries: ReadonlyArray<ContractRevisionEntry>,
) {
  return [
    "export const CONTRACT_REVISIONS: ReadonlyArray<{",
    "  readonly revision: number",
    "  readonly rules: ReadonlyArray<string>",
    "  readonly contract?: string",
    "  readonly sealed?: true",
    `}> = [${entries.length === 0 ? "]" : ""}`,
    ...(entries.length === 0 ? [] : [...entries.map(renderRevisionEntry), "]"]),
    "",
  ].join("\n")
}

function writeContractRevisions(
  repositoryRoot: string,
  entries: ReadonlyArray<ContractRevisionEntry>,
) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.writeFileString(
      path.join(repositoryRoot, CONTRACT_REVISIONS_PATH),
      renderContractRevisions(entries),
    )
  })
}

function steppableReport(
  repositoryRoot: string,
  verb: string,
  rerecorded: ReadonlySet<string> = new Set(),
) {
  return Effect.gen(function* () {
    const report = yield* contractRevisionReport(repositoryRoot, rerecorded)
    if (report.uncovered.length > 0 || report.problems.length > 0)
      return yield* new ContractRevisionCheckError({
        message: `The contract cannot be ${verb}: ${report.uncovered.length} breaking change(s) have no rule and ${report.problems.length} rule problem(s) remain.`,
      })
    return report
  })
}

export function stepContractRevision(
  repositoryRoot: string,
  rerecorded: ReadonlySet<string> = new Set(),
) {
  return Effect.gen(function* () {
    const report = yield* steppableReport(repositoryRoot, "stepped", rerecorded)
    const step = contractStep(report.contract.current)
    if (step.recorded !== "unchanged")
      yield* writeContractRevisions(repositoryRoot, step.entries)
    if (
      canonicalJson(report.journalContracts) !==
      canonicalJson(Object.fromEntries(report.journalContractsRecorded))
    )
      yield* writeJournalContracts(repositoryRoot, report.journalContracts)
    return {
      revision: step.entries.at(-1)?.revision ?? 0,
      recorded: step.recorded,
      rules: PENDING_CONTRACT_RULES.length,
    }
  })
}

export function sealContractRevision(repositoryRoot: string) {
  return Effect.gen(function* () {
    const report = yield* steppableReport(repositoryRoot, "sealed")
    const stepped = contractStep(report.contract.current).entries
    const last = stepped.at(-1) ?? {
      revision: 1,
      rules: [],
      contract: report.contract.current,
    }
    const entries = [
      ...stepped.slice(0, -1),
      { ...last, sealed: true as const },
    ]
    yield* writeContractRevisions(repositoryRoot, entries)
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem.writeFileString(
      path.join(repositoryRoot, CONTRACT_BASELINE_PATH),
      `${JSON.stringify({ revision: last.revision, peerProtocol: PEER_PROTOCOL_VERSION, ...report.projection }, null, 2)}\n`,
    )
    yield* writeJournalContracts(repositoryRoot, {})
    return { revision: last.revision, rules: PENDING_CONTRACT_RULES.length }
  })
}
