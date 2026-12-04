import type { ContractRule } from "@outer/gate/contracts/contract-rule"
import {
  contractUpgradeChain,
  translateContractValue,
  type ContractChain,
} from "@outer/gate/contracts/contract-translation"
import {
  FLEET_FACT_MAX_CAUSAL_PARENTS,
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  type FleetFactEnvelope,
  type FleetFactJsonValue,
  type FleetFactRecordFamily,
  type FleetFactRef,
  type FleetFactScope,
  type FleetFactStreamPosition,
  type FleetFullComputerFactAuthor,
} from "@outer/gate/contracts/fleet-fact"
import {
  decodeJournalEntryBody,
  journalDisclosureRestriction,
  journalRecordSchemaVersion,
  type JournalActor,
  type JournalBindingRef,
  type JournalChange,
  type JournalCommandIdentity,
  type JournalDisclosureClass,
  type JournalPolicyBinding,
  type JournalSeat,
} from "@outer/gate/contracts/journal"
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

export type JournalEntry = {
  readonly entryId: string
  readonly kind: string
  readonly version: number
  readonly group: FleetFactRecordFamily
  readonly scope: FleetFactScope
  readonly subject: string
  readonly stream: FleetFactStreamPosition
  readonly admittedBy: FleetFullComputerFactAuthor
  readonly author: JournalActor
  readonly binding: JournalBindingRef
  readonly command: JournalCommandIdentity
  readonly causes: ReadonlyArray<FleetFactRef>
  readonly changes: ReadonlyArray<JournalChange>
  readonly content: ReadonlyArray<string>
  readonly disclosure: JournalDisclosureClass
  readonly seat: JournalSeat | null
  readonly value: FleetFactJsonValue
  readonly valueRef?: string
  readonly authoredAt: string
  readonly envelope: FleetFactEnvelope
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

const JOURNAL_COMMIT_OWN_PARENTS = 4

export const JOURNAL_ENTRY_CAUSES_MAX =
  FLEET_FACT_MAX_CAUSAL_PARENTS - JOURNAL_COMMIT_OWN_PARENTS

export function journalStreamId(
  scope: FleetFactScope,
  family: FleetFactRecordFamily,
) {
  return scope.kind === "context"
    ? `journal:context:${scope.context.contextIdentityId.slice(4)}`
    : scope.kind === "space"
      ? `journal:space:${scope.space.spaceId}:${family}`
      : `journal:collective:${scope.collective.collectiveContextId.slice(4)}`
}

export const journalSeatedFamilies = ["folder", "task"] as const

export type JournalSeatedFamily = (typeof journalSeatedFamilies)[number]

export function journalSeatedStreamId(
  family: JournalSeatedFamily,
  objectId: string,
) {
  return `journal:${family}:${objectId}`
}

export function journalSeatedFamilyOf(
  streamId: string,
  objectId: string,
): JournalSeatedFamily | null {
  return (
    journalSeatedFamilies.find(
      (family) => streamId === journalSeatedStreamId(family, objectId),
    ) ?? null
  )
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

export function journalPolicyBindingOf(
  envelope: FleetFactEnvelope,
): JournalPolicyBinding {
  return {
    lawFrontierDigest: envelope.payload.authorPolicy.lawFrontierDigest,
    authorPolicy: envelope.payload.authorPolicy,
    entitlement: envelope.payload.entitlement,
    retention: envelope.payload.retention,
  }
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

export function journalBindingDigest(binding: JournalPolicyBinding) {
  return journalDigest("outer.journal.policy-binding.v1", binding)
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

const decodedHeaders = new WeakMap<FleetFactEnvelope, JournalEntry>()

export function decodeJournalEntryHeader(envelope: FleetFactEnvelope) {
  const known = decodedHeaders.get(envelope)
  return known === undefined
    ? decodeHeaderNow(envelope).pipe(
        Effect.tap((entry) =>
          Effect.sync(() => decodedHeaders.set(envelope, entry)),
        ),
      )
    : Effect.succeed(known)
}

function decodeHeaderNow(envelope: FleetFactEnvelope) {
  return Effect.gen(function* () {
    const parsed = parseJournalRecordSchemaVersion(
      envelope.payload.recordSchemaVersion,
    )
    const author = envelope.payload.author
    const inline = envelope.payload.payload
    if (parsed === null || inline.kind !== "inline")
      return yield* Effect.fail(
        journalRefusal(
          "invalid_entry",
          "A Journal entry is an inline fact authored by a full computer under a kind@version record schema.",
        ),
      )
    const body = yield* decodeJournalEntryBody(inline.value).pipe(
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
      entryId: envelope.factId,
      kind: parsed.kind,
      version: read.version,
      group: envelope.payload.recordFamily,
      scope: envelope.payload.scope,
      subject: envelope.payload.recordRef,
      stream: envelope.payload.stream,
      admittedBy: author,
      author: body.author,
      binding: body.binding,
      command: body.command,
      causes: envelope.payload.causalParents,
      changes: body.changes,
      content: body.content,
      disclosure: body.disclosure,
      seat: body.seat ?? null,
      value:
        body.valueRef === undefined
          ? yield* upgradedJournalValue(read, body.value)
          : body.value,
      ...(body.valueRef === undefined ? {} : { valueRef: body.valueRef }),
      authoredAt: envelope.payload.authoredAt,
      envelope,
    } satisfies JournalEntry
  })
}

export function decodeJournalEntry(
  envelope: FleetFactEnvelope,
  content: ReadonlyMap<string, FleetFactJsonValue> = new Map(),
) {
  return decodeJournalEntryHeader(envelope).pipe(
    Effect.flatMap((entry) => journalEntryWithValue(entry, content)),
  )
}

export function journalEntryWithValue(
  entry: JournalEntry,
  content: ReadonlyMap<string, FleetFactJsonValue>,
) {
  return Effect.gen(function* () {
    if (entry.valueRef === undefined) return entry
    const envelope = entry.envelope
    const value = content.get(entry.valueRef)
    if (value === undefined)
      return yield* Effect.fail(
        journalRefusal(
          "content_missing",
          "The Journal entry value is unavailable.",
        ),
      )
    const stored = parseJournalRecordSchemaVersion(
      envelope.payload.recordSchemaVersion,
    )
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
