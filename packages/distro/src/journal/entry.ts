import type { ContractRule } from "@outer/gate/contracts/contract-rule"
import {
  contractUpgradeChain,
  translateContractValue,
  type ContractChain,
} from "@outer/gate/contracts/contract-translation"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  FleetFactRecordFamilySchema,
  fleetOwnerFactScope,
  type FleetFactJsonValue,
  type FleetFactRecordFamily,
  type FleetFactRef,
  type FleetFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  decodeJournalEntryBody,
  journalDisclosureRestriction,
  journalRecordSchemaVersion,
  type JournalActor,
  type JournalChange,
  type JournalCommandIdentity,
  type JournalDisclosureClass,
} from "@outer/gate/contracts/journal"
import { LEAD_MAX_CITES, type LeadRecord } from "@outer/gate/contracts/lead"
import {
  canonicalJson,
  type CanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import { Data, Effect, Schema } from "effect"
import { JOURNAL_RULES } from "#outer/journal/journal-rules"

export class JournalRefusal extends Data.TaggedError("JournalRefusal")<{
  readonly code:
    | "invalid_entry"
    | "binding_mismatch"
    | "scope_not_entitled"
    | "author_not_eligible"
    | "seat_not_held"
    | "seat_superseded"
    | "content_missing"
    | "domain_refused"
    | "awaits_record"
  readonly message: string
  readonly awaitedEntryId?: string
  readonly rejectedEntryId?: string
  readonly cause?: unknown
}> {}

export class JournalPersistenceError extends Data.TaggedError(
  "JournalPersistenceError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export function journalPersistence(message: string) {
  return (cause: unknown) => new JournalPersistenceError({ message, cause })
}

export function journalRefusal(
  code: JournalRefusal["code"],
  message: string,
  cause?: unknown,
) {
  return new JournalRefusal({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

export function rejectedJournalEntry(entryId: string, message: string) {
  return new JournalRefusal({
    code: "domain_refused",
    rejectedEntryId: entryId,
    message,
  })
}

export function requireJournalCause(
  entry: JournalEntry,
  causes: ReadonlyArray<JournalEntry>,
  id: string | null | undefined,
) {
  if (
    id === undefined ||
    id === null ||
    !entry.causes.some((ref) => ref.factId === id)
  )
    return Effect.fail(
      rejectedJournalEntry(
        entry.entryId,
        "The Journal entry does not cite its predecessor.",
      ),
    )
  const found = causes.find((cause) => cause.entryId === id)
  return found === undefined
    ? Effect.fail(
        new JournalRefusal({
          code: "awaits_record",
          message: `The cited Journal entry ${id} has not been applied on this computer.`,
          awaitedEntryId: id,
        }),
      )
    : Effect.succeed(found)
}

export type JournalWriter = {
  readonly computer: { readonly computerId: string }
  readonly owner: FleetOwnerRef
}

export type JournalEntry = {
  readonly entryId: string
  readonly kind: string
  readonly version: number
  readonly group: FleetFactRecordFamily
  readonly scope: FleetFactScope
  readonly subject: string
  readonly log: { readonly author: string; readonly sequence: number }
  readonly revision: number | null
  readonly writtenBy: JournalWriter
  readonly author: JournalActor
  readonly command: JournalCommandIdentity
  readonly causes: ReadonlyArray<FleetFactRef>
  readonly changes: ReadonlyArray<JournalChange>
  readonly content: ReadonlyArray<string>
  readonly disclosure: JournalDisclosureClass
  readonly stream: {
    readonly family: JournalSeatedFamily
    readonly position: number
  } | null
  readonly claim: string | null
  readonly task: string | null
  readonly value: FleetFactJsonValue
  readonly valueRef?: string
  readonly authoredAt: string
  readonly record: LeadRecord
}

export type StoredJournalRecord = {
  readonly record: LeadRecord
  readonly revision: number | null
}

const recordSchemaVersionPattern = /^(.+)\.v([1-9][0-9]*)$/u

export function parseJournalRecordSchemaVersion(recordSchemaVersion: string) {
  const match = recordSchemaVersionPattern.exec(recordSchemaVersion)
  const kind = match?.[1]
  const version = match?.[2]
  return kind === undefined || version === undefined
    ? null
    : { kind, version: Number(version) }
}

const JOURNAL_RULE_PREFIX = "journal:"

export function journalRuleTarget(rule: Pick<ContractRule, "message">) {
  return rule.message.startsWith(JOURNAL_RULE_PREFIX)
    ? parseJournalRecordSchemaVersion(
        rule.message.slice(JOURNAL_RULE_PREFIX.length),
      )
    : null
}

const journalRuleSteps = new Map<string, Map<number, Array<ContractRule>>>()
for (const rule of JOURNAL_RULES) {
  const target = journalRuleTarget(rule)
  if (target === null || rule.direction !== "request") continue
  const steps = journalRuleSteps.get(target.kind) ?? new Map()
  steps.set(target.version, [...(steps.get(target.version) ?? []), rule])
  journalRuleSteps.set(target.kind, steps)
}

export function journalUpgradeRules(
  kind: string,
  version: number,
): ReadonlyArray<ContractRule> {
  return journalRuleSteps.get(kind)?.get(version) ?? []
}

function journalReadableVersions(
  kind: string,
  version: number,
): ReadonlyArray<number> {
  const versions = [version]
  for (
    let step = version;
    step > 1 && journalUpgradeRules(kind, step).length > 0;
    step -= 1
  )
    versions.push(step - 1)
  return versions
}

export function journalReadableRecordSchemaVersions(
  kind: string,
  version: number,
): ReadonlyArray<string> {
  return journalReadableVersions(kind, version).map((readable) =>
    journalRecordSchemaVersion(kind, readable),
  )
}

type JournalRead = {
  readonly version: number
  readonly chain: ContractChain | null
}

const journalReads = new Map<string, JournalRead>()

function journalReadOf(kind: string, stored: number): JournalRead {
  if (!journalRuleSteps.has(kind)) return { version: stored, chain: null }
  const key = `${kind}\u0000${stored}`
  const known = journalReads.get(key)
  if (known !== undefined) return known
  const steps: Array<ReadonlyArray<ContractRule>> = []
  for (
    let next = stored + 1;
    journalUpgradeRules(kind, next).length > 0;
    next += 1
  )
    steps.push(journalUpgradeRules(kind, next))
  const read = {
    version: stored + steps.length,
    chain: contractUpgradeChain(steps),
  }
  if (read.chain !== null) journalReads.set(key, read)
  return read
}

const decodeUpgradedValue = Schema.decodeUnknownEffect(FleetFactJsonValueSchema)

function upgradedJournalValue(read: JournalRead, value: FleetFactJsonValue) {
  return read.chain === null
    ? Effect.succeed(value)
    : decodeUpgradedValue(translateContractValue(read.chain, value)).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The Journal entry value does not upgrade to a JSON value.",
            cause,
          ),
        ),
      )
}

export const JOURNAL_ENTRY_REF_PREFIX = "journal:"

export const JOURNAL_ENTRY_CAUSES_MAX = LEAD_MAX_CITES

export const journalSeatedFamilies = ["folder", "task"] as const

export type JournalSeatedFamily = (typeof journalSeatedFamilies)[number]

export function journalSeatedStreamId(
  family: JournalSeatedFamily,
  objectId: string,
) {
  return `journal:${family}:${objectId}`
}

export function journalSpaceScope(spaceId: string): FleetFactScope {
  return { kind: "space", space: { kind: "space", spaceId } }
}

export function journalScopeIdentityId(scope: FleetFactScope) {
  return scope.kind === "context"
    ? scope.context.contextIdentityId
    : scope.kind === "collective"
      ? scope.collective.collectiveContextId
      : scope.space.spaceId
}

export function journalDigest(
  namespace: string,
  value: FleetFactJsonValue,
  encoder?: CanonicalJsonEncoder,
) {
  return FleetEd25519Verifier.pipe(
    Effect.flatMap((crypto) =>
      crypto.sha256(
        new TextEncoder().encode(
          encoder === undefined
            ? canonicalJson({ namespace, value })
            : encoder.encode({ namespace, value }),
        ),
      ),
    ),
  )
}

export function journalCommandId(input: {
  readonly kind: string
  readonly subject: string
  readonly idempotencyKey: string
}) {
  return journalDigest("outer.journal.command.v1", input)
}

export function journalInputDigest(
  input: FleetFactJsonValue,
  encoder?: CanonicalJsonEncoder,
) {
  return journalDigest("outer.journal.command-input.v1", input, encoder)
}

export function journalKeyedInputDigest(
  input: {
    readonly key: string
    readonly input: FleetFactJsonValue
  },
  encoder?: CanonicalJsonEncoder,
) {
  return journalDigest(
    "outer.journal.command-input.keyed.v1",
    {
      key: input.key,
      input: input.input,
    },
    encoder,
  )
}

export function journalInputKeyed(entry: {
  readonly disclosure: JournalDisclosureClass
}) {
  return journalDisclosureRestriction(entry.disclosure).length > 0
}

export const journalRecordKind = (group: string, recordSchemaVersion: string) =>
  `${group}/${recordSchemaVersion}`

const recordKindPattern = /^([a-z_]+)\/(.+)$/u

function parseJournalRecordKind(kind: string) {
  const match = recordKindPattern.exec(kind)
  const group = match?.[1]
  const recordSchemaVersion = match?.[2]
  return group === undefined || recordSchemaVersion === undefined
    ? null
    : { group, recordSchemaVersion }
}

function journalRecordScope(record: LeadRecord): FleetFactScope {
  return record.body.space === null
    ? fleetOwnerFactScope(record.body.owner)
    : journalSpaceScope(record.body.space)
}

const decodedHeaders = new WeakMap<LeadRecord, JournalEntry>()

export function decodeJournalEntryHeader(
  stored: StoredJournalRecord,
): Effect.Effect<JournalEntry, JournalRefusal> {
  const known = decodedHeaders.get(stored.record)
  return known !== undefined && known.revision === stored.revision
    ? Effect.succeed(known)
    : decodeHeaderNow(stored).pipe(
        Effect.tap((entry) =>
          Effect.sync(() => decodedHeaders.set(stored.record, entry)),
        ),
      )
}

function decodeHeaderNow({ record, revision }: StoredJournalRecord) {
  return Effect.gen(function* () {
    const named = parseJournalRecordKind(record.body.kind)
    const parsed =
      named === null
        ? null
        : parseJournalRecordSchemaVersion(named.recordSchemaVersion)
    if (named === null || parsed === null)
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "A Journal entry is a record whose kind is <group>/<kind>.v<version>.",
        ),
      )
    const body = yield* decodeJournalEntryBody(record.body.value).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "The Journal entry body is not an exact current contract.",
          cause,
        ),
      ),
    )
    const read = journalReadOf(parsed.kind, parsed.version)
    return {
      entryId: record.id,
      kind: parsed.kind,
      version: read.version,
      group: yield* Schema.decodeUnknownEffect(FleetFactRecordFamilySchema)(
        named.group,
      ).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "The Journal entry names a family no Journal kind has.",
            cause,
          ),
        ),
      ),
      scope: journalRecordScope(record),
      subject: body.subject,
      log: { author: record.body.author, sequence: record.body.log.sequence },
      revision,
      writtenBy: {
        computer: { computerId: record.body.author },
        owner: record.body.owner,
      },
      author: body.author,
      command: body.command,
      causes: record.body.cites.map((factId) => ({
        factId,
        payloadDigest: factId,
      })),
      changes: body.changes,
      content: body.content,
      disclosure: body.disclosure,
      stream: body.stream ?? null,
      claim: record.body.claim,
      task: record.body.task,
      value:
        body.valueRef === undefined
          ? yield* upgradedJournalValue(read, body.value)
          : body.value,
      ...(body.valueRef === undefined ? {} : { valueRef: body.valueRef }),
      authoredAt: record.body.writtenAt,
      record,
    } satisfies JournalEntry
  })
}

export function decodeJournalEntry(
  stored: StoredJournalRecord,
  content: ReadonlyMap<string, FleetFactJsonValue> = new Map(),
) {
  return decodeJournalEntryHeader(stored).pipe(
    Effect.flatMap((entry) => journalEntryWithValue(entry, content)),
  )
}

export function journalEntryWithValue(
  entry: JournalEntry,
  content: ReadonlyMap<string, FleetFactJsonValue>,
) {
  return Effect.gen(function* () {
    if (entry.valueRef === undefined) return entry
    const value = content.get(entry.valueRef)
    if (value === undefined)
      return yield* Effect.fail(
        journalRefusal(
          "content_missing",
          "The Journal entry value is unavailable.",
        ),
      )
    const named = parseJournalRecordKind(entry.record.body.kind)
    const stored =
      named === null
        ? null
        : parseJournalRecordSchemaVersion(named.recordSchemaVersion)
    return {
      ...entry,
      value:
        stored === null
          ? value
          : yield* upgradedJournalValue(
              journalReadOf(stored.kind, stored.version),
              value,
            ),
    } satisfies JournalEntry
  })
}
