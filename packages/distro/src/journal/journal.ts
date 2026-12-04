import { cachedJournalEntries } from "#outer/journal/journal-read-cache"
import { decodeStoredEnvelope } from "#outer/journal/stored-envelope"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FLEET_FACT_MAX_CANONICAL_BYTES,
  FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
  FLEET_FACT_REGISTRY_VERSION,
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  fleetOwnerFactScope,
  sealFleetFactPayload,
  sealFleetFactValue,
  signSealedFleetFact,
  type FleetFactEnvelope,
  type FleetFactJsonValue,
  type FleetFactRef,
  type FleetFactScope,
  type FleetFullComputerFactAuthor,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import {
  JournalSeatSchema,
  type JournalActor,
  type JournalEntryBody,
  type JournalContentObject,
} from "@outer/gate/contracts/journal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  type CanonicalJsonEncoder,
  compareCanonicalText,
  makeCanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm"
import { Clock, Duration, Effect, Layer, Option, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  awaitOwnStreamCaughtUp,
  awaitOwnStreamsSettled,
  ownSigningStoodDown,
  ownStreamHeldAheadInCause,
} from "#outer/fleet/own-stream-gate"
import { isStorageFailure } from "#outer/database/storage-failure"
import { FleetFactAdmissionRegistryError } from "#outer/fleet/fact-admission-registry"
import {
  FleetFactRepository,
  FleetFactRepositoryError,
  fleetFactCommitReads,
  type FleetFactCommitReads,
} from "#outer/fleet/fact-repository"
import {
  CurrentTaskFleetSeatResolverError,
  resolveCurrentTaskFleetSeatDecision,
} from "#outer/fleet/task-seat-authority"
import { TaskSeatsOnDemand } from "#outer/fleet/held-task-seats"
import { SeatLiveness } from "#outer/fleet/seat-liveness"
import { makeFrontier } from "#outer/fleet/task-seat-birth-authority"
import { JournalAuthor, type JournalSigner } from "#outer/journal/author"
import {
  journalCommandInputMatches,
  journalContentDigest,
  journalValueAsStored,
  journalValueDigest,
  noteJournalContentDigested,
  storeJournalContent,
  resolveJournalEntry,
} from "#outer/journal/content"
import {
  journalCommandId,
  journalInputDigest,
  journalInputKeyed,
  journalKeyedInputDigest,
  journalScopeIdentityId,
  journalSeatedStreamId,
  journalSpaceScope,
  journalStreamId,
  type JournalEntry,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  isSeatedKind,
  journalKindAdmitsDisclosure,
  JournalKinds,
  type LocalCauses,
  type LocalSeatedPlacement,
} from "#outer/journal/registry"
import {
  readRestrictionDisclosure,
  readTaskReadRestriction,
} from "#outer/task/core/read-restriction-record"
import {
  interpretSeatedStream,
  readSeatedHead,
  readSeatedStream,
} from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  keepLocalStreamMemo,
  localStreamAppends,
  localStreamMemo,
  writingOn,
  type LocalStream,
  type LocalStreamMemo,
} from "#outer/journal/stream-memo"
import {
  COMMAND_FILTER_LARGEST,
  commandFilterHolds,
  commandFilterOf,
  commandFilterWith,
  type CommandFilter,
} from "#outer/journal/command-filter"
import {
  assertNoRedactionLeaks,
  redactBoundaryRecord,
} from "#outer/redaction/shared"

export {
  Journal,
  JournalCommandConflict,
  JournalCommitError,
  type JournalApi,
} from "#outer/journal/journal-service"
import {
  Journal,
  JournalCommandConflict,
  JournalCommitError,
  type JournalApi,
  type JournalAuthorInput,
  type JournalProposal,
  type JournalSeatedStream,
} from "#outer/journal/journal-service"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

function commitFailure(
  code: JournalCommitError["code"],
  message: string,
  cause?: unknown,
) {
  return new JournalCommitError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function seatLapsed(cause: unknown) {
  return (
    cause instanceof JournalCommitError &&
    cause.code === "seat_not_held" &&
    cause.cause instanceof CurrentTaskFleetSeatResolverError &&
    cause.cause.code === "seat_unconfirmed"
  )
}

function unavailable(cause: unknown) {
  return (
    cause instanceof FleetFactRepositoryError &&
    (cause.code === "persistence_failure" ||
      (cause.cause instanceof FleetFactAdmissionRegistryError &&
        cause.cause.code === "verification_unavailable"))
  )
}

const seatedFamilyLabel = {
  folder: "Folder head",
  task: "Task",
} satisfies Record<JournalSeatedFamily, string>

const decodeJournalSeat = Schema.decodeUnknownEffect(JournalSeatSchema, {
  onExcessProperty: "error",
})

type CommitStreamHeads = Map<string, FleetFactEnvelope | null>

const LOCAL_ENTRIES_KEPT = 8

function streamHeadKey(author: FleetFullComputerFactAuthor, streamId: string) {
  return canonicalJson([author, streamId])
}

function uniqueCauses(causes: ReadonlyArray<FleetFactRef>) {
  return [
    ...new Map(causes.map((cause) => [cause.factId, cause])).values(),
  ].toSorted((left, right) => compareCanonicalText(left.factId, right.factId))
}

function readCommandEntries(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly groups: ReadonlyArray<string>
  readonly scope: FleetFactScope
  readonly subject: string
  readonly commandId: string
}) {
  const scopeIdentityId = journalScopeIdentityId(input.scope)
  return cachedJournalEntries({
    database: input.database,
    scopeKind: input.scope.kind,
    scopeIdentityId,
    subject: input.subject,
    key: JSON.stringify([
      "command-entries",
      input.scope.kind,
      scopeIdentityId,
      input.groups,
      input.subject,
      input.commandId,
    ]),
    read: readCommandEntriesNow(input),
  })
}

function readCommandEntriesNow(
  input: Parameters<typeof readCommandEntries>[0],
) {
  return Effect.gen(function* () {
    if (input.groups.length === 0) return []
    const rows = yield* input.database.db
      .select({ envelopeJson: outerFleetFacts.envelopeJson })
      .from(outerFleetFacts)
      .where(
        and(
          eq(outerFleetFacts.scopeKind, input.scope.kind),
          eq(
            outerFleetFacts.scopeIdentityId,
            journalScopeIdentityId(input.scope),
          ),
          inArray(outerFleetFacts.recordFamily, [...input.groups]),
          eq(outerFleetFacts.recordRef, input.subject),
          eq(outerFleetFacts.commandId, input.commandId),
        ),
      )
      .orderBy(sql`rowid`)
      .all()
    const entries: Array<JournalEntry> = []
    for (const row of rows) {
      const entry = yield* decodeStoredEnvelope(row.envelopeJson).pipe(
        Effect.flatMap((envelope) =>
          resolveJournalEntry(envelope, input.database),
        ),
      )
      if (entry.command.commandId === input.commandId) entries.push(entry)
    }
    return entries
  })
}

function readCommandIds(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly groups: ReadonlyArray<string>
  readonly scope: FleetFactScope
  readonly subject: string
}) {
  return input.database.db
    .select({ commandId: outerFleetFacts.commandId })
    .from(outerFleetFacts)
    .where(
      and(
        eq(outerFleetFacts.scopeKind, input.scope.kind),
        eq(
          outerFleetFacts.scopeIdentityId,
          journalScopeIdentityId(input.scope),
        ),
        inArray(outerFleetFacts.recordFamily, [...input.groups]),
        eq(outerFleetFacts.recordRef, input.subject),
        isNotNull(outerFleetFacts.commandId),
      ),
    )
    .limit(COMMAND_FILTER_LARGEST + 1)
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.flatMap(({ commandId }) =>
          commandId === null ? [] : [commandId],
        ),
      ),
    )
}

export const journalLayer = Layer.effect(
  Journal,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    const authors = yield* JournalAuthor
    const registry = yield* JournalKinds
    const verifier = yield* FleetEd25519Verifier
    const localComputer = yield* LocalComputerIdentity
    const crypto = yield* Crypto.Crypto
    const seatsOnDemand = yield* Effect.serviceOption(TaskSeatsOnDemand)
    const liveness = yield* Effect.serviceOption(SeatLiveness)
    const currentComputerId = localComputer
      .current()
      .pipe(Effect.map((computer): string | null => computer.computerId))

    const seatedReadable = (group: string, version: string) =>
      registry.find(group, version) !== undefined
    const citesOnlyFacts = !registry.groups.some(
      (group) => group === "seat" || group === "fleet_trust",
    )
    const seatedGroups = [
      ...new Set(registry.kinds.filter(isSeatedKind).map((kind) => kind.group)),
    ].sort()

    const currentSeat = (input: {
      readonly stream: JournalSeatedStream
      readonly scope: FleetFactScope
      readonly at: string
    }) =>
      resolveCurrentTaskFleetSeatDecision(facts, {
        taskId: input.stream.objectId,
        objectFamily: input.stream.family,
        scope: input.scope,
        at: input.at,
      })

    const streamHead = (input: {
      readonly stream: JournalSeatedStream
      readonly scope: FleetFactScope
      readonly memo: LocalStreamMemo | undefined
    }) =>
      Effect.gen(function* () {
        if (input.memo !== undefined)
          return {
            entry:
              input.memo.placed.head.kind === "head"
                ? input.memo.placed.head.entry
                : undefined,
            placed: input.memo.placed,
          }
        const { head, parks } = yield* readSeatedHead({
          database,
          scope: input.scope,
          groups: seatedGroups,
          subject: input.stream.objectId,
          readable: seatedReadable,
        })
        if (head.kind === "empty")
          return { entry: undefined, placed: { head, parks } }
        if (head.kind === "head")
          return { entry: head.entry, placed: { head, parks } }
        return {
          entry: interpretSeatedStream(
            yield* readSeatedStream({
              database,
              scope: input.scope,
              groups: seatedGroups,
              subject: input.stream.objectId,
              readable: seatedReadable,
            }),
          ).chain.at(-1),
          placed: undefined,
        }
      }).pipe(
        Effect.mapError((cause) =>
          commitFailure(
            "persistence_failure",
            "The seated stream head could not be read.",
            cause,
          ),
        ),
      )

    const seatHeld = (input: {
      readonly stream: JournalSeatedStream
      readonly scope: FleetFactScope
      readonly at: string
      readonly memo: LocalStreamMemo | undefined
    }) =>
      Effect.gen(function* () {
        const computer = yield* localComputer
          .current()
          .pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "persistence_failure",
                "The local computer identity could not be read.",
                cause,
              ),
            ),
          )
        const label = `${seatedFamilyLabel[input.stream.family]} ${input.stream.objectId}`
        const current = yield* currentSeat(input).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "seat_not_held",
              `This computer does not hold the seat of ${label}: ${cause.message}`,
              cause,
            ),
          ),
        )
        if (current.seat.holderComputer.computerId !== computer.computerId)
          return yield* Effect.fail(
            commitFailure(
              "seat_not_held",
              `${label} is seated on computer ${current.seat.holderComputer.computerId}, not on this computer.`,
            ),
          )
        if (
          Option.isSome(liveness) &&
          !(yield* liveness.value.holdsHere(current.seat))
        )
          return yield* Effect.fail(
            commitFailure(
              "seat_not_held",
              `This computer holds ${label}, but first hears from its paired computers whether another took it over.`,
              new CurrentTaskFleetSeatResolverError({
                code: "seat_unconfirmed",
                message: `This computer has not yet heard from its paired computers since it might have been away, so it does not act for ${label} yet.`,
              }),
            ),
          )
        const factId = current.binding.authorStreamHead.factRef
        if (factId === null)
          return yield* Effect.fail(
            commitFailure(
              "seat_not_held",
              `The seat of ${label} has no current seat fact.`,
            ),
          )
        const { entry: head, placed } = yield* streamHead(input)
        const seat = yield* decodeJournalSeat({
          epoch: current.seat.epoch,
          recoveryGeneration: current.seat.recoveryGeneration,
          seatFact: { factId, payloadDigest: factId },
          position: (head?.seat?.position ?? 0) + 1,
          previous:
            head === undefined
              ? null
              : { factId: head.entryId, payloadDigest: head.entryId },
        }).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "seat_not_held",
              "The held seat does not form one exact seated position.",
              cause,
            ),
          ),
        )
        return { seat, placed }
      })

    const append = (input: {
      readonly signer: JournalSigner
      readonly stream: JournalSeatedStream | undefined
      readonly scope: FleetFactScope
      readonly proposal: JournalProposal
      readonly subject: string
      readonly body: JournalEntryBody
      readonly at: string
      readonly heads: CommitStreamHeads
      readonly reads: FleetFactCommitReads
      readonly placed: LocalSeatedPlacement | undefined
      readonly known: LocalCauses
      readonly encoder: CanonicalJsonEncoder
    }) =>
      Effect.gen(function* () {
        const scope = input.scope
        const seat = input.body.seat
        const streamId =
          seat === undefined
            ? journalStreamId(scope, input.proposal.kind.group)
            : input.stream === undefined
              ? null
              : journalSeatedStreamId(input.stream.family, input.subject)
        if (streamId === null)
          return yield* Effect.fail(
            commitFailure(
              "admission_refused",
              "A Journal commit names a Context, a Space or a seated stream.",
            ),
          )
        yield* assertNoRedactionLeaks({
          value: {
            body: input.body,
            content: input.proposal.content.map((object) => object.value),
          },
        }).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "secret_detected",
              "A Journal entry cannot carry secret-shaped values.",
              cause,
            ),
          ),
        )
        const author = input.signer.author.identity.author
        const headKey = streamHeadKey(author, streamId)
        const previous = input.heads.has(headKey)
          ? (input.heads.get(headKey) ?? null)
          : yield* facts.readAuthorStreamHead({
              scope,
              author,
              streamId,
              reads: input.reads,
            })
        const previousFact =
          previous === null
            ? null
            : { factId: previous.factId, payloadDigest: previous.payloadDigest }
        const sequence = (previous?.payload.stream.sequence ?? 0) + 1
        const sealed = (body: JournalEntryBody) =>
          Effect.gen(function* () {
            const value = yield* sealFleetFactValue(body, input.encoder)
            if (value.bytes.byteLength > FLEET_FACT_MAX_CANONICAL_BYTES)
              return undefined
            const payload = yield* sealFleetFactPayload({
              value,
              frame: {
                schemaVersion: FLEET_FACT_PAYLOAD_SCHEMA_VERSION,
                registryVersion: FLEET_FACT_REGISTRY_VERSION,
                scope,
                recordFamily: input.proposal.kind.group,
                recordSchemaVersion: input.proposal.kind.recordSchemaVersion,
                recordRef: input.subject,
                author: input.signer.author.identity.author,
                authorPolicy: input.signer.binding.authorPolicy,
                entitlement: input.signer.binding.entitlement,
                assurance: {
                  kind: "domain_verified",
                  basisRef: "journal:commit",
                  basisDigest: input.body.command.commandId,
                  verifierComputer: input.signer.computer,
                  observedAt: input.at,
                },
                retention: input.signer.binding.retention,
                causalParents: uniqueCauses([
                  ...input.proposal.causes,
                  input.signer.introducedBy,
                  ...(previousFact === null ? [] : [previousFact]),
                  ...(seat === undefined
                    ? []
                    : [
                        seat.seatFact,
                        ...(seat.previous === null ? [] : [seat.previous]),
                      ]),
                ]),
                stream: { streamId, sequence, previousFact },
                observedAt: input.at,
                effectiveAt: input.at,
                authoredAt: input.at,
              },
            })
            return payload.payloadBytes.byteLength >
              FLEET_FACT_MAX_CANONICAL_BYTES
              ? undefined
              : payload
          })
        const separated = Effect.gen(function* () {
          const nonce = Hex.encode(yield* crypto.randomBytes(32))
          const value = yield* journalValueAsStored(
            input.body.value,
            input.encoder,
          ).pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "admission_refused",
                "The Journal entry's value is not JSON.",
                cause,
              ),
            ),
          )
          const object = noteJournalContentDigested(
            {
              nonce,
              value,
              digest: yield* journalValueDigest(
                {
                  scope,
                  subject: input.subject,
                  nonce,
                  value,
                },
                input.encoder,
              ),
            },
            { scope, subject: input.subject },
          )
          const metadata = yield* sealed({
            ...input.body,
            value: null,
            valueRef: object.digest,
          })
          if (metadata === undefined)
            return yield* Effect.fail(
              commitFailure(
                "admission_refused",
                "Journal metadata exceeds the signed entry size limit even with its value stored separately.",
              ),
            )
          return { metadata, valueObject: object }
        })
        const inline = yield* sealed(input.body)
        const { metadata, valueObject } =
          inline === undefined
            ? yield* separated
            : { metadata: inline, valueObject: undefined }
        const objects: Array<JournalContentObject> = [
          ...input.proposal.content,
          ...(valueObject === undefined ? [] : [valueObject]),
        ]
        const { envelopeJson } = yield* signSealedFleetFact({
          sealed: metadata,
          keyId: input.signer.author.identity.signingKey.keyId,
          sign: input.signer.author.signCanonicalFleetFactPayload,
        })
        const envelope = yield* decodeStoredEnvelope(envelopeJson).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "admission_refused",
              "The signed Journal entry does not read back as a fact envelope.",
              cause,
            ),
          ),
        )
        const factId = envelope.factId
        yield* storeJournalContent({
          database,
          scope,
          subject: input.subject,
          objects,
          encoder: input.encoder,
          ...(valueObject === undefined
            ? {}
            : { valueRef: valueObject.digest }),
        }).pipe(
          Effect.catchTag("JournalPersistenceError", (cause) =>
            Effect.fail(
              commitFailure(
                "persistence_failure",
                "The Journal entry's content could not be stored.",
                cause,
              ),
            ),
          ),
        )
        const frontier = yield* makeFrontier({
          previous: null,
          scope,
          computer: input.signer.computer,
          lawFrontierDigest: input.signer.binding.lawFrontierDigest,
          entitlementFrontierDigest: input.signer.entitlementFrontierDigest,
          observedAt: input.at,
          streamId,
          sequence,
          factId,
        })
        yield* facts.appendLocal({
          envelope,
          envelopeJson,
          frontier,
          context: input.signer.owner,
          identity: input.signer.author.identity,
          admittedAt: input.at,
          ...(valueObject === undefined
            ? {}
            : { journalValue: valueObject.value }),
        })
        input.heads.set(headKey, envelope)
        const entry = yield* registry
          .admitLocal({
            kind: input.proposal.kind,
            envelope,
            valueContent: valueObject,
            placed: input.placed,
            known: input.known,
            database,
            localComputerId: input.signer.computer.computerId,
          })
          .pipe(
            Effect.mapError((cause) =>
              commitFailure(
                cause._tag === "JournalPersistenceError"
                  ? "persistence_failure"
                  : "admission_refused",
                "The Journal entry was not admitted.",
                cause,
              ),
            ),
          )
        return entry
      })

    const signingInstant = (input: {
      readonly owner: FleetOwnerRef
      readonly scope: FleetFactScope
      readonly headStreamId?: string | undefined
      readonly heads?: CommitStreamHeads
      readonly reads?: FleetFactCommitReads
      readonly memo?: LocalStreamMemo | undefined
    }) =>
      Effect.gen(function* () {
        const now = new Date(yield* Clock.currentTimeMillis).toISOString()
        const current = yield* localComputer.current().pipe(
          Effect.flatMap((computer) =>
            facts.resolveCurrentCertifiedComputerAuthor({
              context: input.owner,
              computer,
            }),
          ),
          Effect.map(({ identity }) => identity),
          Effect.catchTag("FleetFactRepositoryError", (cause) =>
            cause.code === "projection_missing"
              ? Effect.succeed(null)
              : Effect.fail(cause),
          ),
          Effect.mapError((cause) =>
            commitFailure(
              isStorageFailure(cause)
                ? "persistence_failure"
                : "author_unavailable",
              "The Journal author's current certificate could not be read.",
              cause,
            ),
          ),
        )
        const headKey =
          input.headStreamId === undefined || current === null
            ? undefined
            : streamHeadKey(current.author, input.headStreamId)
        const remembered =
          headKey === undefined ? undefined : input.memo?.heads.get(headKey)
        const head =
          headKey === undefined ||
          input.headStreamId === undefined ||
          current === null
            ? null
            : (remembered ??
              (yield* facts
                .readAuthorStreamHead({
                  scope: input.scope,
                  author: current.author,
                  streamId: input.headStreamId,
                  ...(input.reads === undefined ? {} : { reads: input.reads }),
                })
                .pipe(
                  Effect.mapError((cause) =>
                    commitFailure(
                      "persistence_failure",
                      "The Journal stream head could not be read.",
                      cause,
                    ),
                  ),
                )))
        if (headKey !== undefined) input.heads?.set(headKey, head)
        return [
          now,
          ...(head === null ? [] : [head.payload.authoredAt]),
          ...(current === null ? [] : [current.issuedAt]),
        ].reduce((latest, candidate) =>
          Date.parse(candidate) > Date.parse(latest) ? candidate : latest,
        )
      })

    const commit: JournalApi["commit"] = (command) =>
      Effect.gen(function* () {
        yield* awaitOwnStreamsSettled(database)
        const stoodDown = ownSigningStoodDown(database)
        if (Option.isSome(stoodDown))
          return yield* Effect.fail(
            commitFailure("author_unavailable", stoodDown.value),
          )
        const encoder = command.encoder ?? makeCanonicalJsonEncoder()
        const commandId = yield* journalCommandId({
          kind: command.kind,
          subject: command.subject,
          idempotencyKey: command.idempotencyKey,
        })
        const stream = command.stream
        if (
          stream !== undefined &&
          (stream.objectId !== command.subject || command.spaceId !== undefined)
        )
          return yield* Effect.fail(
            commitFailure(
              "admission_refused",
              "A seated stream command's subject is its seated object, in the seated object's Space.",
            ),
          )
        const spaceId = stream?.spaceId ?? command.spaceId
        const scope =
          spaceId === undefined
            ? fleetOwnerFactScope(command.owner)
            : journalSpaceScope(spaceId)
        const local: LocalStream | undefined =
          stream === undefined
            ? undefined
            : {
                scopeKind: scope.kind,
                scopeIdentityId: journalScopeIdentityId(scope),
                subject: command.subject,
              }
        const recorded = () =>
          readCommandEntries({
            database,
            groups: registry.groups,
            scope,
            subject: command.subject,
            commandId,
          }).pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "persistence_failure",
                "Recorded Journal commands could not be read.",
                cause,
              ),
            ),
          )
        const replay = (entries: ReadonlyArray<JournalEntry>) =>
          journalCommandInputMatches({
            database,
            entries,
            input: command.input,
          }).pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "persistence_failure",
                "The recorded command's input key could not be read.",
                cause,
              ),
            ),
            Effect.flatMap((same) =>
              same
                ? Effect.succeed({ status: "replayed" as const, entries })
                : Effect.fail(
                    new JournalCommandConflict({
                      commandId,
                      message:
                        "The command identity was already recorded with different input, or with an input this computer cannot confirm.",
                    }),
                  ),
            ),
          )
        let commands:
          | { readonly filter: CommandFilter; readonly appends: number }
          | undefined
        const appendsNow = () =>
          local === undefined ? -1 : localStreamAppends(database, local)
        const knownCommands = (memo: LocalStreamMemo | undefined) => {
          if (memo?.commands !== undefined)
            commands = { filter: memo.commands, appends: appendsNow() }
          return commands !== undefined && commands.appends === appendsNow()
            ? commands.filter
            : undefined
        }
        const unrecorded = (filter: CommandFilter | undefined) =>
          filter !== undefined && !commandFilterHolds(filter, commandId)
        const before =
          local === undefined
            ? undefined
            : yield* localStreamMemo(database, local)
        if (
          local !== undefined &&
          before?.commands === undefined &&
          (yield* writingOn(database))
        )
          commands = {
            filter: commandFilterOf(
              yield* readCommandIds({
                database,
                groups: registry.groups,
                scope,
                subject: command.subject,
              }).pipe(
                Effect.mapError((cause) =>
                  commitFailure(
                    "persistence_failure",
                    "Recorded Journal commands could not be read.",
                    cause,
                  ),
                ),
              ),
            ),
            appends: appendsNow(),
          }
        const earlier = unrecorded(knownCommands(before))
          ? []
          : yield* recorded()
        if (earlier.length > 0) return yield* replay(earlier)
        if (command.prepare !== undefined) yield* command.prepare
        const personAuthor = (input: JournalAuthorInput): JournalActor =>
          !("personId" in input)
            ? input
            : input.kind === "person"
              ? { kind: "person", person: personRef(input.personId) }
              : { kind: "runtime", for: personRef(input.personId) }
        const resolveSigner = (at: string) =>
          authors
            .resolve({
              owner: command.owner,
              ...(spaceId === undefined ? {} : { spaceId }),
              at,
            })
            .pipe(
              Effect.mapError((cause) =>
                commitFailure(cause.code, cause.message, cause),
              ),
            )
        const signed = withSqliteTransaction(
          Effect.gen(function* () {
            const memo =
              local === undefined
                ? undefined
                : yield* localStreamMemo(database, local)
            const filter = knownCommands(memo)
            const racing = unrecorded(filter) ? [] : yield* recorded()
            if (racing.length > 0) return yield* replay(racing)
            const proposals = yield* command.decide
            const unregistered = proposals.find(
              ({ kind }) =>
                registry.find(kind.group, kind.recordSchemaVersion) !== kind,
            )
            if (unregistered !== undefined)
              return yield* Effect.fail(
                commitFailure(
                  "admission_refused",
                  `The kind ${unregistered.kind.kind}.v${unregistered.kind.version} is not in the Journal kind roster.`,
                ),
              )
            const taskDisclosure =
              stream?.family === "task"
                ? readRestrictionDisclosure(
                    yield* readTaskReadRestriction(
                      database,
                      stream.objectId,
                    ).pipe(
                      Effect.mapError((cause) =>
                        commitFailure(
                          "persistence_failure",
                          "The Task's read restriction could not be read.",
                          cause,
                        ),
                      ),
                    ),
                  )
                : "private"
            const firstKind = proposals[0]?.kind
            const heads: CommitStreamHeads = new Map()
            const reads = fleetFactCommitReads()
            const at = yield* signingInstant({
              owner: command.owner,
              scope,
              heads,
              reads,
              memo,
              headStreamId:
                stream !== undefined
                  ? journalSeatedStreamId(stream.family, command.subject)
                  : firstKind === undefined
                    ? undefined
                    : journalStreamId(scope, firstKind.group),
            })
            const signer = yield* resolveSigner(at)
            const author = personAuthor(command.author)
            const held =
              stream === undefined
                ? undefined
                : yield* seatHeld({ stream, scope, at, memo })
            const plainInputDigest = yield* journalInputDigest(
              command.input,
              encoder,
            )
            const planned = proposals
              .map((proposal) => ({
                proposal,
                disclosure: journalKindAdmitsDisclosure(
                  proposal.kind,
                  taskDisclosure,
                )
                  ? taskDisclosure
                  : proposal.kind.disclosure,
              }))
              .map((plan) => ({
                ...plan,
                keyed: journalInputKeyed(plan),
              }))
            const inputKey = planned.some(({ keyed }) => keyed)
              ? yield* commandInputKey(commandId)
              : undefined
            if (inputKey !== undefined)
              yield* storeJournalContent({
                database,
                scope,
                subject: command.subject,
                objects: [inputKey.object],
              }).pipe(
                Effect.mapError((cause) =>
                  commitFailure(
                    "persistence_failure",
                    "The command's input key could not be stored.",
                    cause,
                  ),
                ),
              )
            const entries: Array<JournalEntry> = []
            let placed = held?.placed
            for (const { proposal, disclosure, keyed: inputKeyed } of planned) {
              const prior = entries.at(-1)
              const seat =
                held === undefined
                  ? undefined
                  : prior === undefined
                    ? held.seat
                    : yield* decodeJournalSeat({
                        ...held.seat,
                        position: (prior.seat?.position ?? 0) + 1,
                        previous: {
                          factId: prior.entryId,
                          payloadDigest: prior.entryId,
                        },
                      }).pipe(
                        Effect.mapError((cause) =>
                          commitFailure(
                            "seat_not_held",
                            "The seated stream position could not advance.",
                            cause,
                          ),
                        ),
                      )
              const keyed = inputKeyed ? inputKey : undefined
              entries.push(
                yield* append({
                  signer,
                  stream,
                  scope,
                  proposal,
                  subject: command.subject,
                  at,
                  heads,
                  reads,
                  placed,
                  encoder,
                  known: {
                    entries: new Map(
                      [...(memo?.entries.values() ?? []), ...entries].map(
                        (entry) => [entry.entryId, entry] as const,
                      ),
                    ),
                    facts: new Set(
                      citesOnlyFacts
                        ? [
                            signer.introducedBy.factId,
                            ...(seat === undefined
                              ? []
                              : [seat.seatFact.factId]),
                          ]
                        : [],
                    ),
                  },
                  body: {
                    command: {
                      commandId,
                      idempotencyKey: command.idempotencyKey,
                      ...(keyed === undefined
                        ? { inputDigest: plainInputDigest }
                        : {
                            inputDigest: yield* journalKeyedInputDigest(
                              {
                                key: keyed.object.nonce,
                                input: command.input,
                              },
                              encoder,
                            ),
                            inputKey: keyed.object.digest,
                          }),
                    },
                    author,
                    binding: {
                      bindingDigest: signer.bindingDigest,
                      introducedBy: signer.introducedBy,
                    },
                    changes: proposal.changes,
                    content: [
                      ...proposal.content.map((object) => object.digest),
                      ...(proposal.storedContent ?? []),
                    ],
                    disclosure,
                    ...(seat === undefined ? {} : { seat }),
                    value: proposal.value,
                  },
                }).pipe(
                  Effect.mapError((cause) =>
                    cause._tag === "JournalCommitError" ||
                    cause._tag === "JournalRefusal"
                      ? cause
                      : commitFailure(
                          unavailable(cause)
                            ? "persistence_failure"
                            : "admission_refused",
                          "The Journal entry was not admitted.",
                          cause,
                        ),
                  ),
                ),
              )
              const appended = entries.at(-1)
              placed =
                placed === undefined || appended === undefined
                  ? undefined
                  : {
                      head: { kind: "head", entry: appended },
                      parks: placed.parks,
                    }
            }
            if (
              local !== undefined &&
              placed !== undefined &&
              [...reads.quarantines.values()].every(
                (read) => read.value === undefined,
              )
            )
              yield* keepLocalStreamMemo(database, local, {
                heads: new Map([
                  ...(memo?.heads ?? []),
                  ...[...heads].flatMap(([key, envelope]) =>
                    envelope === null ? [] : [[key, envelope] as const],
                  ),
                ]),
                placed,
                entries: new Map(
                  [...(memo?.entries.values() ?? []), ...entries]
                    .slice(-LOCAL_ENTRIES_KEPT)
                    .map((entry) => [entry.entryId, entry] as const),
                ),
                commands:
                  filter === undefined
                    ? undefined
                    : commandFilterWith(filter, commandId),
              })
            if (command.outbox !== undefined) yield* command.outbox(entries)
            return { status: "committed" as const, entries }
          }),
          database,
        )
        const committed = signed.pipe(
          Effect.catchIf(
            (cause) => Option.isSome(ownStreamHeldAheadInCause(cause)),
            (refused) =>
              Option.match(ownStreamHeldAheadInCause(refused), {
                onNone: () => Effect.fail(refused),
                onSome: (ahead) =>
                  awaitOwnStreamCaughtUp(database, ahead.key).pipe(
                    Effect.flatMap((caughtUp) =>
                      caughtUp ? signed : Effect.fail(refused),
                    ),
                  ),
              }),
          ),
        )
        const resumed =
          stream === undefined
            ? undefined
            : stream.family === "task"
              ? Option.isNone(seatsOnDemand)
                ? undefined
                : seatsOnDemand.value
                    .resume({ taskId: stream.objectId, scope })
                    .pipe(Effect.map((hold) => hold.kind === "held"))
              : Option.isNone(liveness)
                ? undefined
                : liveness.value.untilHeld.pipe(
                    Effect.timeout(Duration.seconds(10)),
                    Effect.option,
                    Effect.as(true),
                  )
        return yield* resumed === undefined
          ? committed
          : committed.pipe(
              Effect.catchIf(seatLapsed, (lapsed) =>
                resumed.pipe(
                  Effect.flatMap((held) =>
                    held ? committed : Effect.fail(lapsed),
                  ),
                ),
              ),
            )
      }).pipe(
        Effect.catchTag("FleetEd25519VerifierError", (cause) =>
          Effect.fail(
            commitFailure(
              "persistence_failure",
              "The Journal command could not be digested.",
              cause,
            ),
          ),
        ),
        Effect.provideService(FleetEd25519Verifier, verifier),
      )

    const commandInputKey = (commandId: string) =>
      Effect.gen(function* () {
        const nonce = Hex.encode(yield* crypto.randomBytes(32))
        return {
          object: noteJournalContentDigested({
            digest: yield* journalContentDigest({ nonce, value: commandId }),
            nonce,
            value: commandId,
          }),
        }
      }).pipe(
        Effect.mapError((cause) =>
          commitFailure(
            "persistence_failure",
            "The command's input key could not be made.",
            cause,
          ),
        ),
      )

    const contentObject = (given: FleetFactJsonValue) =>
      Effect.gen(function* () {
        const nonce = Hex.encode(yield* crypto.randomBytes(32))
        const value = yield* journalValueAsStored(given)
        return noteJournalContentDigested({
          digest: yield* journalContentDigest({ nonce, value }),
          nonce,
          value,
        })
      }).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.mapError((cause) =>
          commitFailure(
            "persistence_failure",
            "A Journal content object could not be made.",
            cause,
          ),
        ),
      )

    const content: JournalApi["content"] = (value) =>
      assertNoRedactionLeaks({ value }).pipe(
        Effect.mapError((cause) =>
          commitFailure(
            "secret_detected",
            "This holds a value that looks like a secret, such as an API key, and the Journal keeps what is read back exactly or not at all, so nothing was recorded. Keep secrets in the Space's secrets instead.",
            cause,
          ),
        ),
        Effect.andThen(contentObject(value)),
      )

    const shownContent: JournalApi["shownContent"] = (value) =>
      redactBoundaryRecord({ value }).pipe(
        Effect.flatMap((redacted) =>
          Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(redacted.value),
        ),
        Effect.mapError((cause) =>
          commitFailure(
            "persistence_failure",
            "A Journal content object could not be made.",
            cause,
          ),
        ),
        Effect.flatMap(contentObject),
      )

    return Journal.of({
      commit,
      content,
      shownContent,
      establishAuthor: (input) =>
        Effect.gen(function* () {
          const at = yield* signingInstant({
            owner: input.owner,
            scope: journalSpaceScope(input.spaceId),
          })
          yield* authors
            .resolve({ owner: input.owner, spaceId: input.spaceId, at })
            .pipe(
              Effect.mapError((cause) =>
                commitFailure(cause.code, cause.message, cause),
              ),
            )
        }),
      resumeHeld: () =>
        currentComputerId.pipe(
          Effect.flatMap((localComputerId) =>
            registry.resumeHeld(database, localComputerId),
          ),
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "Held Journal streams could not be resumed.",
              cause,
            ),
          ),
        ),
      rebuild: () =>
        currentComputerId.pipe(
          Effect.flatMap((localComputerId) =>
            withSqliteTransaction(
              registry.rebuild(database, localComputerId),
              database,
            ),
          ),
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "The Journal folds could not be rebuilt.",
              cause,
            ),
          ),
        ),
    })
  }),
)
