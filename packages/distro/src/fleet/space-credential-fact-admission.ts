import {
  FleetSpaceCredentialEnvelopeV2Schema,
  FleetSpaceCredentialGrantV2Schema,
  FleetSpaceCredentialReceiptSchema,
} from "@outer/gate/contracts/fleet-space-credential"
import {
  FleetCredentialRecipientSchema,
  FleetPersonAccountEnvelopeSchema,
  FleetPersonAccountGrantSchema,
  FleetPersonAccountReceiptSchema,
} from "@outer/gate/contracts/fleet-space-credential-custody"
import {
  FleetEd25519Verifier,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX } from "@outer/gate/contracts/runtime-rpc"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import { Data, Effect, Option, Schema } from "effect"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { Journal } from "#outer/journal/journal-service"
import {
  journalRefusal,
  type JournalEntry,
  type JournalRefusal,
} from "#outer/journal/entry"
import {
  defineJournalKind,
  type TypedJournalKind,
} from "#outer/journal/registry"
import {
  noteAccountCustodyDue,
  noteCredentialRecipientChanged,
  noteSpaceCredentialChanged,
} from "#outer/plugins/account-changes"

export class FleetCredentialCustodyError extends Data.TaggedError(
  "FleetCredentialCustodyError",
)<{
  readonly message: string
  readonly stage?: string
  readonly failureKind?: "schema_refused" | "operation_refused"
  readonly cause?: unknown
}> {}

export const credentialStage =
  (stage: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((error) =>
        error instanceof FleetCredentialCustodyError &&
        error.stage !== undefined
          ? error
          : new FleetCredentialCustodyError({
              message: `The exact credential authority operation was refused at ${stage}.`,
              stage,
              failureKind: Schema.isSchemaError(error)
                ? "schema_refused"
                : "operation_refused",
              cause: error,
            }),
      ),
    )

export const refuseFleetCredential = () =>
  Effect.fail(
    new FleetCredentialCustodyError({
      message:
        "Current Space credential custody, recipient or generation authority refused this operation.",
    }),
  )

export const SPACE_CREDENTIAL_REF_PREFIX = "space-credential:"

export const spaceCredentialRecordRef = (credentialId: string) =>
  `${SPACE_CREDENTIAL_REF_PREFIX}${credentialId}`

export const credentialRecipientRecordRef = (computerId: string) =>
  `credential-recipient:${computerId}`

export const personAccountRecordRef = (accountId: string) =>
  `${RECORDS_CHANGED_PERSON_ACCOUNT_SUBJECT_PREFIX}${accountId}`

const CUSTODY_LIFETIME_MILLIS = 30 * 24 * 60 * 60 * 1_000

export const custodyExpiresAt = (at: string) =>
  new Date(Date.parse(at) + CUSTODY_LIFETIME_MILLIS).toISOString()

export const CUSTODY_POLICY_REVISION = 1

const SIGNING_KEY_GENERATION = 1

export const custodyDigest = (value: CanonicalJsonInput) =>
  FleetEd25519Verifier.pipe(
    Effect.flatMap((verifier) =>
      verifier.sha256(new TextEncoder().encode(canonicalJson(value))),
    ),
  )

export const credentialSigningKey = Effect.gen(function* () {
  const keys = yield* ComputerKeyService
  const verifier = yield* FleetEd25519Verifier
  const current = yield* keys.current()
  return {
    fingerprint: yield* verifier.sha256(
      new TextEncoder().encode(current.computerKey.publicKeyMultibase),
    ),
    keyId: yield* custodyDigest({
      computer: current.computer,
      keyId: current.computerKey.keyId,
    }),
    generation: SIGNING_KEY_GENERATION,
  }
})

const sameOwner = (entry: JournalEntry, owner: FleetOwnerRef) =>
  canonicalJson(entry.writtenBy.owner) === canonicalJson(owner)

const writtenBy = (entry: JournalEntry, computerId: string) =>
  entry.writtenBy.computer.computerId === computerId

const cites = (entry: JournalEntry, parents: ReadonlyArray<string>) =>
  parents.every((factId) =>
    entry.causes.some((cause) => cause.factId === factId),
  )

const plain = (entry: JournalEntry) =>
  entry.stream === null &&
  entry.changes.length === 0 &&
  entry.content.length === 0

const bound = (
  holds: boolean,
  message: string,
): Effect.Effect<void, JournalRefusal> =>
  holds ? Effect.void : Effect.fail(journalRefusal("domain_refused", message))

const inSpace = (entry: JournalEntry, spaceId: string) =>
  entry.scope.kind === "space" && entry.scope.space.spaceId === spaceId

const SPACE_CREDENTIAL_BINDING =
  "A Space credential record is written by its issuer for the Space's owner in that Space, under its credential's record ref, and cites every record it binds to."

const PERSON_ACCOUNT_BINDING =
  "A person's account record is written by its issuer for that person, under the account's record ref, and cites every record it binds to."

const RECIPIENT_BINDING =
  "A computer publishes only its own recipient key, for the owner whose feed holds it, and cites the generation it replaces."

const spaceCredentialKind = {
  group: "space_law",
  scope: "space",
  disclosure: "private",
  continuity: {
    reader: "space-computers",
    why: "Every computer holding the Space opens, installs and uses the credential sealed to it while the computer that issued it is away.",
  },
  resetFold: () => Effect.void,
} as const

export const spaceCredentialGrantKind = defineJournalKind({
  ...spaceCredentialKind,
  kind: "fleet-space-credential-grant",
  version: 2,
  consumer:
    "The Space's credential custody: the newest generation of a credential names its subject, its status and the computers it is sealed to, which the vault, the Space's secrets and repository routes read before they use it.",
  schema: FleetSpaceCredentialGrantV2Schema,
  subject: (value) =>
    Effect.succeed(spaceCredentialRecordRef(value.credentialId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.owner) &&
        writtenBy(entry, value.issuer.computerId) &&
        inSpace(entry, value.spaceId) &&
        cites(entry, [
          ...value.recipients.map((recipient) => recipient.keyFactId),
          ...(value.previousFactId === null ? [] : [value.previousFactId]),
        ]) &&
        plain(entry),
      SPACE_CREDENTIAL_BINDING,
    ),
  summary: ({ value }) =>
    value.status === "active"
      ? `Held generation ${value.revocationGeneration} of a Space credential.`
      : `Revoked a Space credential at generation ${value.revocationGeneration}.`,
  fold: ({ value, database }) =>
    noteSpaceCredentialChanged(database, value.subject),
})

const decodeGrant = Schema.decodeUnknownOption(
  FleetSpaceCredentialGrantV2Schema,
)

const citedGrantSubject = (
  causes: ReadonlyArray<JournalEntry>,
  grantFactId: string,
) =>
  Option.getOrUndefined(
    Option.flatMap(
      Option.fromNullishOr(
        causes.find(
          (cause) =>
            cause.entryId === grantFactId &&
            cause.kind === spaceCredentialGrantKind.kind &&
            cause.version === spaceCredentialGrantKind.version,
        ),
      ),
      (cause) => decodeGrant(cause.value),
    ),
  )?.subject

export const spaceCredentialEnvelopeKind = defineJournalKind({
  ...spaceCredentialKind,
  kind: "fleet-space-credential-envelope",
  version: 2,
  consumer:
    "The recipient computer installs the credential from the envelope sealed to its recipient key, so the credential is usable on that computer.",
  schema: FleetSpaceCredentialEnvelopeV2Schema,
  subject: (value) =>
    Effect.succeed(spaceCredentialRecordRef(value.header.credentialId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.header.owner) &&
        writtenBy(entry, value.header.issuer.computerId) &&
        inSpace(entry, value.header.spaceId) &&
        cites(entry, [
          value.header.grantFactId,
          value.header.recipient.keyFactId,
        ]) &&
        plain(entry),
      SPACE_CREDENTIAL_BINDING,
    ),
  summary: ({ value }) =>
    `Sealed a Space credential to ${value.header.recipient.computer.computerId}.`,
  fold: ({ value, causes, database }) =>
    noteSpaceCredentialChanged(
      database,
      citedGrantSubject(causes, value.header.grantFactId),
    ),
})

export const spaceCredentialReceiptKind = defineJournalKind({
  ...spaceCredentialKind,
  kind: "fleet-space-credential-receipt",
  version: 1,
  consumer:
    "The credential's custody reads which computers retained its envelopes and which installed it.",
  schema: FleetSpaceCredentialReceiptSchema,
  subject: (value) =>
    Effect.succeed(spaceCredentialRecordRef(value.credentialId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.owner) &&
        writtenBy(entry, value.issuer.computerId) &&
        inSpace(entry, value.spaceId) &&
        cites(entry, [value.grantFactId, ...value.envelopeFactIds]) &&
        plain(entry),
      SPACE_CREDENTIAL_BINDING,
    ),
  summary: ({ value }) =>
    value.installedEnvelopeFactId === null
      ? "Retained a Space credential's envelopes."
      : "Installed a Space credential.",
  fold: () => Effect.void,
})

const recipientKind = {
  version: 1,
  group: "fleet_trust",
  disclosure: "private",
  consumer:
    "Space credentials and the person's accounts are sealed to the recipient key a computer publishes here, and only that computer opens them.",
  schema: FleetCredentialRecipientSchema,
  subject: (value: Schema.Schema.Type<typeof FleetCredentialRecipientSchema>) =>
    Effect.succeed(credentialRecipientRecordRef(value.computer.computerId)),
  validate: ({
    entry,
    value,
  }: {
    readonly entry: JournalEntry
    readonly value: Schema.Schema.Type<typeof FleetCredentialRecipientSchema>
  }) =>
    bound(
      sameOwner(entry, value.owner) &&
        writtenBy(entry, value.computer.computerId) &&
        cites(
          entry,
          value.previousFactId === null ? [] : [value.previousFactId],
        ) &&
        plain(entry),
      RECIPIENT_BINDING,
    ),
  summary: ({
    value,
  }: {
    readonly value: Schema.Schema.Type<typeof FleetCredentialRecipientSchema>
  }) =>
    `Published recipient key generation ${value.generation} of ${value.computer.computerId}.`,
  fold: ({ database }: { readonly database: SqliteGatewayDatabaseService }) =>
    noteCredentialRecipientChanged(database),
  resetFold: () => Effect.void,
} as const

const credentialRecipientKind = defineJournalKind({
  ...recipientKind,
  kind: "fleet-space-credential-recipient",
  scope: "context",
  continuity: {
    reader: "person-computers",
    why: "The person's computers seal credentials to this computer's recipient key while this computer is asleep.",
  },
})

const collectiveCredentialRecipientKind = defineJournalKind({
  ...recipientKind,
  kind: "fleet-collective-credential-recipient",
  scope: "collective",
  continuity: {
    reader: "collective-computers",
    why: "The collective's computers seal its Spaces' credentials to this computer's recipient key while this computer is asleep.",
  },
})

export const credentialRecipientKindOf = (owner: FleetOwnerRef) =>
  owner.kind === "context_identity"
    ? credentialRecipientKind
    : collectiveCredentialRecipientKind

const personAccountKind = {
  group: "fleet_trust",
  scope: "context",
  disclosure: "private",
  continuity: {
    reader: "person-computers",
    why: "The person's other computers take the account sealed to them while the computer that sealed it is asleep.",
  },
  fold: ({ database }: { readonly database: SqliteGatewayDatabaseService }) =>
    noteAccountCustodyDue(database),
  resetFold: () => Effect.void,
} as const

export const personAccountGrantKind = defineJournalKind({
  ...personAccountKind,
  kind: "fleet-person-account-grant",
  version: 1,
  consumer:
    "The person's account custody: the newest generation of a plugin account names the person's computers it is sealed to, or that it was removed everywhere.",
  schema: FleetPersonAccountGrantSchema,
  subject: (value) => Effect.succeed(personAccountRecordRef(value.accountId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.owner) &&
        writtenBy(entry, value.issuer.computerId) &&
        cites(entry, [
          ...value.recipients.map((recipient) => recipient.keyFactId),
          ...(value.previousFactId === null ? [] : [value.previousFactId]),
        ]) &&
        plain(entry),
      PERSON_ACCOUNT_BINDING,
    ),
  summary: ({ value }) =>
    value.status === "active"
      ? `Sealed generation ${value.revocationGeneration} of a plugin account to the person's computers.`
      : "Removed a plugin account from the person's computers.",
})

export const personAccountEnvelopeKind = defineJournalKind({
  ...personAccountKind,
  kind: "fleet-person-account-envelope",
  version: 1,
  consumer:
    "The recipient computer takes the person's plugin account from the envelope sealed to its recipient key.",
  schema: FleetPersonAccountEnvelopeSchema,
  subject: (value) =>
    Effect.succeed(personAccountRecordRef(value.header.accountId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.header.owner) &&
        writtenBy(entry, value.header.issuer.computerId) &&
        cites(entry, [
          value.header.grantFactId,
          value.header.recipient.keyFactId,
        ]) &&
        plain(entry),
      PERSON_ACCOUNT_BINDING,
    ),
  summary: ({ value }) =>
    `Sealed a plugin account to ${value.header.recipient.computer.computerId}.`,
})

export const personAccountReceiptKind = defineJournalKind({
  ...personAccountKind,
  kind: "fleet-person-account-receipt",
  version: 1,
  consumer:
    "The person's account custody reads which computers took each generation of an account, and which hold it to seal it again.",
  schema: FleetPersonAccountReceiptSchema,
  subject: (value) => Effect.succeed(personAccountRecordRef(value.accountId)),
  validate: ({ entry, value }) =>
    bound(
      sameOwner(entry, value.owner) &&
        writtenBy(entry, value.issuer.computerId) &&
        cites(entry, [
          value.grantFactId,
          ...(value.installedEnvelopeFactId === null
            ? []
            : [value.installedEnvelopeFactId]),
        ]) &&
        plain(entry),
      PERSON_ACCOUNT_BINDING,
    ),
  summary: ({ value }) =>
    value.installedEnvelopeFactId === null
      ? "Took a plugin account's generation without installing it."
      : "Installed a plugin account.",
})

export const credentialCustodyKinds = [
  spaceCredentialGrantKind,
  spaceCredentialEnvelopeKind,
  spaceCredentialReceiptKind,
  credentialRecipientKind,
  collectiveCredentialRecipientKind,
  personAccountGrantKind,
  personAccountEnvelopeKind,
  personAccountReceiptKind,
] as const

export type CredentialRecordCommit<Value> = {
  readonly kind: TypedJournalKind<Value>
  readonly owner: FleetOwnerRef
  readonly spaceId?: string
  readonly subject: string
  readonly value: Value
  readonly causes: ReadonlyArray<string>
}

export const commitCredentialRecord = <Value>(
  input: CredentialRecordCommit<Value>,
) =>
  Effect.gen(function* () {
    const journal = yield* Journal
    const encoded = yield* input.kind.encode(input.value)
    const committed = yield* journal.commit({
      owner: input.owner,
      ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
      kind: input.kind.kind,
      subject: input.subject,
      idempotencyKey: yield* custodyDigest(encoded),
      input: encoded,
      author: { kind: "runtime", for: input.owner },
      decide: Effect.succeed([
        {
          kind: input.kind,
          value: encoded,
          changes: [],
          causes: [...new Set(input.causes)]
            .toSorted()
            .map((factId) => ({ factId, payloadDigest: factId })),
          content: [],
        },
      ]),
    })
    const entry = committed.entries[0]
    if (entry === undefined) return yield* refuseFleetCredential()
    return entry.entryId
  }).pipe(credentialStage(`${input.kind.kind}.commit`))
