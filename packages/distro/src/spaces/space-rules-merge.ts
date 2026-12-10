import {
  decodeSpaceRules,
  type SpaceRules,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import type { SpaceCallableAdmissionPolicy } from "@outer/gate/contracts/callable-admission"
import { placeKey } from "@outer/gate/contracts/place"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import { canonicalJson } from "@outer/utils/canonical-json"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import { Data, Effect, Predicate, Schema } from "effect"

type Json = Schema.Json
type JsonRecord = { readonly [key: string]: Json }
type JsonList = ReadonlyArray<Json>

export class JsonMergeClash extends Data.TaggedError("JsonMergeClash")<{
  readonly at: string
  readonly message: string
}> {}

type Merged =
  | { readonly kind: "merged"; readonly value: Json | undefined }
  | { readonly kind: "clash"; readonly at: string }

type Identity = (entry: Json) => string | undefined

type Where = {
  readonly pattern: string
  readonly shown: string
}

type Identities = (pattern: string) => Identity | undefined

type MergeRules = {
  readonly identities: Identities
  readonly emptyWhenAbsent: ReadonlySet<string>
  readonly indivisible?: ReadonlySet<string>
  readonly takenFromWinner?: ReadonlySet<string>
}

const merged = (value: Json | undefined): Merged => ({ kind: "merged", value })

const clash = (where: Where): Merged => ({
  kind: "clash",
  at: where.shown.length === 0 ? "the whole file" : where.shown,
})

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
)

const isJsonRecord = (value: Json | undefined): value is JsonRecord =>
  Predicate.isObject(value) && !Array.isArray(value)

const isJsonList = (value: Json | undefined): value is JsonList =>
  Array.isArray(value)

const isScalar = (value: Json) => value === null || !Predicate.isObject(value)

function sameJson(left: Json | undefined, right: Json | undefined) {
  return left === undefined || right === undefined
    ? left === right
    : canonicalJson(left) === canonicalJson(right)
}

const stringField =
  (field: string): Identity =>
  (entry) =>
    isJsonRecord(entry) && Predicate.isString(entry[field])
      ? entry[field]
      : undefined

const placeIdentity: Identity = (entry) =>
  isJsonRecord(entry) && Predicate.isString(entry.placeId)
    ? placeKey(
        entry.placeId,
        Predicate.isString(entry.computer) ? entry.computer : undefined,
      )
    : undefined

const managerComputerIdentity: Identity = (entry) => {
  if (!isJsonRecord(entry)) return undefined
  if (entry.kind === "lead") return "lead"
  return entry.kind === "computer" && Predicate.isString(entry.computer)
    ? `computer:${entry.computer}`
    : undefined
}

const commandRuleIdentity: Identity = (entry) =>
  isJsonRecord(entry) && isJsonList(entry.prefix)
    ? canonicalJson(entry.prefix)
    : undefined

const valueIdentity: Identity = (entry) => canonicalJson(entry)

const callableSourceIdentity: Identity = (entry) =>
  isJsonRecord(entry) &&
  Predicate.isString(entry.group) &&
  Predicate.isString(entry.sourceId)
    ? `${entry.group}:${entry.sourceId}`
    : undefined

const CALLABLE_ADMISSION = "policies.callableAdmission"

const folderPrewarmPlaceIdentity: Identity = (entry) =>
  isJsonRecord(entry) &&
  Predicate.isString(entry.folderId) &&
  Predicate.isString(entry.placeId)
    ? `${entry.folderId}\u0000${placeKey(
        entry.placeId,
        Predicate.isString(entry.computer) ? entry.computer : undefined,
      )}`
    : undefined

const SPACE_RULES_IDENTITIES: ReadonlyMap<string, Identity> = new Map([
  ["places.attached", placeIdentity],
  ["places.agents", placeIdentity],
  ["places.programs", placeIdentity],
  ["managerComputers", managerComputerIdentity],
  ["folders", stringField("folderId")],
  ["folderPrewarm", stringField("folderId")],
  ["folderPrewarmPlaces", folderPrewarmPlaceIdentity],
  ["intents", stringField("name")],
  ["mcpServers", stringField("serverId")],
  ["plugins", stringField("id")],
  ["plugins.*.computers", valueIdentity],
  ["declarations", stringField("key")],
  ["off", valueIdentity],
  ["runtime.accessRoots", stringField("hostPath")],
  ["runtime.modelBindings", valueIdentity],
  ["permissions", placeIdentity],
  ["permissions.*.commandRules", commandRuleIdentity],
  ["privateNetwork.computers", stringField("computer")],
  [`${CALLABLE_ADMISSION}.entries`, stringField("address")],
  [`${CALLABLE_ADMISSION}.seededSources`, callableSourceIdentity],
])

const CALLABLE_ADMISSION_OBSERVED: ReadonlySet<string> = new Set([
  `${CALLABLE_ADMISSION}.revision`,
  ...[
    "displayName",
    "fingerprint",
    "required",
    "web",
    "transcription",
    "image",
    "source.revision",
  ].map((field) => `${CALLABLE_ADMISSION}.entries.*.${field}`),
  ...["revision", "seededAt", "metadata"].map(
    (field) => `${CALLABLE_ADMISSION}.seededSources.*.${field}`,
  ),
])

const SPACE_RULES_EMPTY_WHEN_ABSENT: ReadonlySet<string> = new Set([
  "folderPrewarm",
  "folderPrewarmPlaces",
  "folderInstructions",
  "idleCompaction",
  "privateNetwork",
  "privateNetwork.computers",
  "privateNetwork.computers.*.names",
])

const SPACE_RULES_MERGE: MergeRules = {
  identities: (pattern) => SPACE_RULES_IDENTITIES.get(pattern),
  emptyWhenAbsent: SPACE_RULES_EMPTY_WHEN_ABSENT,
  indivisible: new Set(["runtime.model"]),
  takenFromWinner: CALLABLE_ADMISSION_OBSERVED,
}

const NAMED_FIELDS = ["serverId", "pluginId", "id", "computer", "path"]

const namedIdentity: Identity = (entry) => {
  const place = placeIdentity(entry)
  if (place !== undefined) return place
  if (!isJsonRecord(entry)) return undefined
  for (const field of NAMED_FIELDS) {
    const named = entry[field]
    if (Predicate.isString(named)) return `${field}:${named}`
  }
  return undefined
}

const NAMED_MERGE: MergeRules = {
  identities: () => namedIdentity,
  emptyWhenAbsent: new Set(),
}

const keyed = (
  list: JsonList,
  identity: Identity,
): ReadonlyMap<string, Json> | undefined => {
  const entries = new Map<string, Json>()
  for (const entry of list) {
    const key = identity(entry)
    if (key === undefined || entries.has(key)) return undefined
    entries.set(key, entry)
  }
  return entries
}

const within = (where: Where, field: string): Where => ({
  pattern: where.pattern.length === 0 ? field : `${where.pattern}.${field}`,
  shown: where.shown.length === 0 ? field : `${where.shown}.${field}`,
})

const entryOf = (where: Where, key: string): Where => ({
  pattern: `${where.pattern}.*`,
  shown: `${where.shown}[${key}]`,
})

function mergeList(
  where: Where,
  rules: MergeRules,
  base: JsonList,
  ours: JsonList,
  theirs: JsonList,
): Merged {
  const identity =
    rules.identities(where.pattern) ??
    ([...base, ...ours, ...theirs].every(isScalar) ? valueIdentity : undefined)
  if (identity === undefined) return clash(where)
  const was = keyed(base, identity)
  const mine = keyed(ours, identity)
  const other = keyed(theirs, identity)
  if (was === undefined || mine === undefined || other === undefined)
    return clash(where)
  const order = sameJson([...mine.keys()], [...was.keys()])
    ? [...other.keys()]
    : [...mine.keys()]
  const result: Array<Json> = []
  for (const key of new Set([...order, ...other.keys(), ...mine.keys()])) {
    const value = mergeJson(
      entryOf(where, key),
      rules,
      was.get(key),
      mine.get(key),
      other.get(key),
    )
    if (value.kind === "clash") return value
    if (value.value !== undefined) result.push(value.value)
  }
  return merged(result)
}

function mergeRecord(
  where: Where,
  rules: MergeRules,
  base: JsonRecord,
  ours: JsonRecord,
  theirs: JsonRecord,
): Merged {
  const result: Record<string, Json> = {}
  for (const key of new Set([
    ...Object.keys(base),
    ...Object.keys(ours),
    ...Object.keys(theirs),
  ])) {
    const value = mergeJson(
      within(where, key),
      rules,
      base[key],
      ours[key],
      theirs[key],
    )
    if (value.kind === "clash") return value
    if (value.value !== undefined) result[key] = value.value
  }
  return merged(result)
}

function emptyOf(sides: ReadonlyArray<Json | undefined>): Json | undefined {
  const present = sides.filter((side) => side !== undefined)
  if (present.length === 0 || present.length === sides.length) return undefined
  if (present.every(isJsonRecord)) return {}
  if (present.every(isJsonList)) return []
  return undefined
}

function isEmptied(value: Json | undefined): boolean {
  if (value === undefined) return true
  if (isJsonList(value)) return value.length === 0
  return isJsonRecord(value) && Object.values(value).every(isEmptied)
}

function mergeJson(
  where: Where,
  rules: MergeRules,
  base: Json | undefined,
  ours: Json | undefined,
  theirs: Json | undefined,
): Merged {
  if (sameJson(ours, theirs) || sameJson(theirs, base)) return merged(ours)
  if (sameJson(ours, base)) return merged(theirs)
  if (rules.indivisible?.has(where.pattern)) return clash(where)
  if (rules.takenFromWinner?.has(where.pattern)) return merged(theirs)
  if (!rules.emptyWhenAbsent.has(where.pattern))
    return mergeContainers(where, rules, base, ours, theirs)
  const empty = emptyOf([base, ours, theirs])
  const outcome = mergeContainers(
    where,
    rules,
    base ?? empty,
    ours ?? empty,
    theirs ?? empty,
  )
  return outcome.kind === "merged" && isEmptied(outcome.value)
    ? merged(undefined)
    : outcome
}

function mergeContainers(
  where: Where,
  rules: MergeRules,
  base: Json | undefined,
  ours: Json | undefined,
  theirs: Json | undefined,
): Merged {
  if (
    isJsonRecord(ours) &&
    isJsonRecord(theirs) &&
    (base === undefined || isJsonRecord(base))
  )
    return mergeRecord(where, rules, base ?? {}, ours, theirs)
  if (
    isJsonList(ours) &&
    isJsonList(theirs) &&
    (base === undefined || isJsonList(base))
  )
    return mergeList(where, rules, base ?? [], ours, theirs)
  return clash(where)
}

const TOP: Where = { pattern: "", shown: "" }

const combined = (outcome: Merged, file: string) =>
  outcome.kind === "clash"
    ? Effect.fail(
        new JsonMergeClash({
          at: outcome.at,
          message: `Both changes set ${outcome.at} in ${file} differently, so they cannot be combined.`,
        }),
      )
    : Effect.succeed(outcome.value)

function attachedKey(value: Json) {
  return isJsonRecord(value) && Predicate.isString(value.placeId)
    ? placeKey(
        value.placeId,
        Predicate.isString(value.computer) ? value.computer : undefined,
      )
    : ""
}

function byAttachedKey(left: Json, right: Json) {
  const leftKey = attachedKey(left)
  const rightKey = attachedKey(right)
  if (leftKey === rightKey) return 0
  return leftKey < rightKey ? -1 : 1
}

function replaced(record: JsonRecord, key: string, value: Json): JsonRecord {
  return Object.fromEntries(
    Object.entries(record).map(([name, held]) => [
      name,
      name === key ? value : held,
    ]),
  )
}

function withAttachedInKeyOrder(rules: Json | undefined) {
  if (!isJsonRecord(rules) || !isJsonRecord(rules.places)) return rules
  const attached = rules.places.attached
  if (!isJsonList(attached)) return rules
  return replaced(
    rules,
    "places",
    replaced(rules.places, "attached", attached.toSorted(byAttachedKey)),
  )
}

export const mergeJsonFileText = (input: {
  readonly path: string
  readonly base: string | null
  readonly ours: string
  readonly theirs: string
}) =>
  Effect.all([
    input.base === null
      ? Effect.succeed<Json | undefined>(undefined)
      : decodeJson(input.base),
    decodeJson(input.ours),
    decodeJson(input.theirs),
  ]).pipe(
    Effect.flatMap(([base, ours, theirs]) =>
      combined(mergeJson(TOP, NAMED_MERGE, base, ours, theirs), input.path),
    ),
    Effect.map((value) => `${JSON.stringify(value ?? null, null, 2)}\n`),
  )

export function mergeSpaceRules(input: {
  readonly base: SpaceRules
  readonly ours: SpaceRules
  readonly theirs: SpaceRules
}) {
  return Effect.all([
    decodeJson(spaceRulesText(input.base)),
    decodeJson(spaceRulesText(input.ours)),
    decodeJson(spaceRulesText(input.theirs)),
  ]).pipe(
    Effect.flatMap(([base, ours, theirs]) =>
      combined(
        mergeJson(TOP, SPACE_RULES_MERGE, base, ours, theirs),
        "the Space's rules",
      ),
    ),
    Effect.flatMap((value) =>
      decodeSpaceRules(JSON.stringify(withAttachedInKeyOrder(value))),
    ),
    Effect.flatMap((rules) =>
      Effect.gen(function* () {
        const admission = rules.policies.callableAdmission
        if (admission === undefined) return rules
        const revision = yield* mergedAdmissionRevision({
          merged: admission,
          sides: [
            input.ours.policies.callableAdmission,
            input.theirs.policies.callableAdmission,
          ],
        })
        return revision === admission.revision
          ? rules
          : {
              ...rules,
              policies: {
                ...rules.policies,
                callableAdmission: { ...admission, revision },
              },
            }
      }),
    ),
  )
}

const admissionContent = (policy: SpaceCallableAdmissionPolicy) =>
  canonicalJson({ ...policy, revision: "" })

function mergedAdmissionRevision(input: {
  readonly merged: SpaceCallableAdmissionPolicy
  readonly sides: ReadonlyArray<SpaceCallableAdmissionPolicy | undefined>
}) {
  const content = admissionContent(input.merged)
  const same = input.sides.find(
    (side) => side !== undefined && admissionContent(side) === content,
  )
  return same === undefined
    ? executionSelectionContentDigest(input.merged).pipe(
        Effect.provide(BunCrypto.layer),
      )
    : Effect.succeed(same.revision)
}
