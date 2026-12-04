import { fieldsUnknownSentence } from "#outer/fleet/computer-peer-request"
import {
  resolveJournalEntry,
  exportJournalContent,
  decodeJournalEntryValue,
} from "#outer/journal/content"
import { isJournalCommandKind } from "@outer/gate/contracts/journal-command-kinds"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import {
  FleetEd25519Verifier,
  verifyFleetFactEnvelopeIntegrity,
  type FleetFullComputerFactAuthor,
  type FleetHeldStream,
  type FleetOwnerRef,
  type FleetFactJsonValue,
  type FleetFactEnvelope,
  fleetHeldStreamKey,
  fleetOwnerFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { FleetReplicaBootstrapFact } from "@outer/gate/contracts/fleet-replica-bootstrap"
import type { FleetCertifiedComputerAuthorIdentity } from "@outer/gate/contracts/fleet-roster"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  ComputerAuthContextSchema,
  type GatewayAuthContext,
} from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { overFeedSocketOr } from "#outer/fleet/feed-socket-calls"
import { outerCollectiveContexts } from "#outer/database/collective-context-schema"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  outerDeletedSpaceReaders,
  outerUserSpaces,
} from "#outer/database/space-ownership-schema"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { FleetOwnerPublicAuthority } from "#outer/fleet/owner-public-authority"
import { FleetPeerSyncClient } from "#outer/fleet/peer-sync-client"
import {
  admitJournalCommandTrust,
  exportJournalCommandTrust,
} from "#outer/fleet/journal-command-trust"
import {
  JOURNAL_COMMAND_TRUST_SCHEMA_VERSION,
  JOURNAL_COMMAND_PROBE_SCHEMA_VERSION,
  JOURNAL_COMMAND_REPLY_SCHEMA_VERSION,
  JOURNAL_COMMAND_DELIVERY_SCHEMA_VERSION,
  JOURNAL_COMMAND_DELIVERY_PATH,
  JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES,
  JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES,
  JOURNAL_COMMAND_SIGNATURE_DOMAIN,
  JournalCommandDeliveryRequestSchema,
  JournalCommandDeliveryReplySchema,
  JournalCommandOutcomeValueSchema,
  JournalCommandProbeReplySchema,
  JournalCommandTrustReplySchema,
  type JournalCommandWaiting,
  type JournalCommandDeliveryRequest,
  type JournalCommandEntryAdmission,
  type JournalCommandTarget,
  type OutboxCommand,
} from "@outer/gate/contracts/journal-command"
import {
  journalCommandOutcomeKind,
  collectiveJournalCommandOutcomeKind,
} from "#outer/fleet/journal-command-kind"
import { CommandDeliveryFaultProbe } from "#outer/journal/command-outbox"
import { journalCommandId, type JournalEntry } from "#outer/journal/entry"
import { readJournalSubjectRecords } from "#outer/journal/read"
import { readJournalEntry } from "#outer/journal/seated-stream"
import {
  CommandRequestedSchema,
  commandRequestedKind,
  collectiveComputerCommandRequestedKind,
  computerCommandRequestedKind,
  personCommandRequestedKind,
} from "#outer/journal/command-kinds"
import { commandPayloadDigest } from "#outer/journal/task-command-delivery"
import { Journal } from "#outer/journal/journal"
import { JournalCommandConflict } from "#outer/journal/journal-service"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  atAgreedPeerProtocol,
  askPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import { PeerDial } from "#outer/fleet/peer-dial"
import { latestPeerTime } from "#outer/fleet/peer-clock"
import {
  compressPeerBytes,
  decodePeerBody,
  peerBodyEncodingOf,
  peerFetchInit,
} from "#outer/fleet/peer-body-encoding"
import { FLEET_FACT_SYNC_ZSTD_ENCODING } from "@outer/gate/contracts/fleet-fact-sync"
import * as Crypto from "@outer/utils/crypto"
import {
  decodePeerAnswerText,
  decodePeerMessageText,
} from "@outer/gate/contracts/peer-wire"
import {
  PEER_CALL_UNKNOWN,
  PEER_CALL_UNKNOWN_STATUS,
  PEER_FIELDS_UNKNOWN,
  PEER_FIELDS_UNKNOWN_STATUS,
} from "@outer/gate/contracts/computer-pairing"

export class JournalCommandRelayError extends Data.TaggedError(
  "JournalCommandRelayError",
)<{
  readonly message: string
  readonly code?:
    | undefined
    | "identity_conflict"
    | "request_too_large"
    | "trust_needed"
    | "not_recorded"
    | "refused"
    | "unauthorized"
    | "seat_disagreement"
    | typeof PEER_CALL_UNKNOWN
    | typeof PEER_FIELDS_UNKNOWN
  readonly computerName?: string
  readonly fields?: ReadonlyArray<string>
  readonly refusal?: "member_access_revoked" | "refused"
  readonly waiting?: JournalCommandWaiting
  readonly holderComputerId?: string | undefined
  readonly cause?: unknown
}> {}

const SPACE_DELETED_HERE =
  "This Space was deleted, so nothing sent to it can be taken."

const NotReadyAnswerSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.NonEmptyString }),
})

function unavailableAnswer<E, R>(input: {
  readonly text: Effect.Effect<string, E, R>
  readonly phase: string
  readonly computerName: string
  readonly localComputerId: string
  readonly agreed: number
}) {
  return Effect.gen(function* () {
    const text = yield* input.text.pipe(Effect.option)
    const body = Option.getOrElse(text, () => "")
    const waiting = yield* decodePeerMessageText("journal-command.unavailable")(
      body,
      input.agreed,
    ).pipe(Effect.option)
    if (Option.isSome(waiting)) {
      const { holderComputerId } = waiting.value
      const disagrees =
        waiting.value.waiting === "task_moved" &&
        holderComputerId === input.localComputerId
      return yield* new JournalCommandRelayError({
        code: disagrees ? "seat_disagreement" : undefined,
        message: disagrees
          ? `${input.computerName} believes this computer holds the Task, as this computer believes ${input.computerName} does: ${waiting.value.message}`
          : `${input.computerName} could not take the command yet: ${waiting.value.message}`,
        computerName: input.computerName,
        waiting: waiting.value.waiting,
        holderComputerId,
      })
    }
    const notReady = Schema.decodeUnknownOption(
      Schema.fromJsonString(NotReadyAnswerSchema),
    )(body)
    return yield* new JournalCommandRelayError({
      message: Option.isSome(notReady)
        ? `${input.computerName} could not take the command yet: ${notReady.value.data.message}`
        : `The target answered 503 to the ${input.phase} request, so its original command outcome is unavailable.`,
      computerName: input.computerName,
    })
  })
}

export type JournalCommandReceiveInput = {
  readonly command: OutboxCommand
  readonly sourceOwner: FleetOwnerRef
  readonly sourceComputer: ComputerIdentityRef
  readonly sourceEntry: JournalEntry
  readonly authority?: Schema.Schema.Type<typeof Schema.JsonObject>
  readonly transport: {
    readonly auth: GatewayAuthContext
    readonly pairId: string
  } | null
  readonly target: JournalCommandTarget
  readonly request: JournalCommandRequest
}

export class JournalCommandReceiver extends Context.Service<
  JournalCommandReceiver,
  {
    readonly receive: (input: JournalCommandReceiveInput) => Effect.Effect<
      {
        readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
        readonly trustFrontiers?: ReadonlyArray<string>
      },
      JournalCommandRelayError
    >
    readonly arrives: (input: JournalCommandReceiveInput) => Effect.Effect<void>
    readonly probes: (kind: string) => boolean
    readonly probe: (
      input: JournalCommandReceiveInput,
    ) => Effect.Effect<
      Schema.Schema.Type<typeof Schema.JsonObject>,
      JournalCommandRelayError
    >
  }
>()("@outer/distro/JournalCommandReceiver") {}

type JournalCommandProbe =
  | {
      readonly kind: "recorded"
      readonly entryId: string
      readonly outcomeEntry: FleetFactEnvelope
      readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
      readonly outcomeHeld: boolean
    }
  | {
      readonly kind: "probed"
      readonly answer: Schema.Schema.Type<typeof Schema.JsonObject>
    }

export type JournalCommandRequest = (input: {
  readonly command: OutboxCommand
  readonly phase?: "inspect" | "deliver"
  readonly sourceOwner: FleetOwnerRef
  readonly sourceSpaceId?: string
  readonly target: JournalCommandTarget
  readonly authority?: Schema.Schema.Type<typeof Schema.JsonObject>
}) => Effect.Effect<
  {
    readonly entryId: string
    readonly outcomeEntry: FleetFactEnvelope
    readonly result: Schema.Schema.Type<typeof Schema.JsonObject>
    readonly outcomeHeld: boolean
  },
  JournalCommandRelayError
>

function orderedHeld(streams: ReadonlyArray<FleetHeldStream>) {
  return streams.toSorted((left, right) =>
    compareCanonicalText(fleetHeldStreamKey(left), fleetHeldStreamKey(right)),
  )
}

function streamsOf(facts: ReadonlyArray<FleetReplicaBootstrapFact>) {
  return facts.map(({ envelope }) => ({
    authorComputerId: envelope.payload.author.computer.computerId,
    streamId: envelope.payload.stream.streamId,
  }))
}

const KNOWN_TRUST_STREAMS_KEPT = 32

function keepStream<A>(streams: Map<string, A>, key: string, value: A) {
  streams.delete(key)
  streams.set(key, value)
  for (const oldest of streams.keys()) {
    if (streams.size <= KNOWN_TRUST_STREAMS_KEPT) break
    streams.delete(oldest)
  }
}

function heldCovers(
  held: ReadonlyArray<FleetHeldStream>,
  needs: ReadonlyArray<FleetHeldStream>,
) {
  const positions = new Map(
    held.map((stream) => [fleetHeldStreamKey(stream), stream.sequence]),
  )
  return needs.every(
    (need) => (positions.get(fleetHeldStreamKey(need)) ?? 0) >= need.sequence,
  )
}

const requestedKinds: ReadonlySet<string> = new Set([
  commandRequestedKind.kind,
  personCommandRequestedKind.kind,
  computerCommandRequestedKind.kind,
  collectiveComputerCommandRequestedKind.kind,
])

const makeJournalCommandRelay = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const journal = yield* Journal
  const facts = yield* FleetFactRepository
  const authors = yield* CertifiedComputerAuthorLifecycle
  const verifier = yield* FleetEd25519Verifier
  const crypto = yield* Crypto.Crypto
  const local = yield* LocalComputerIdentity
  const pairs = yield* OuterComputerPairingRepository
  const identities = yield* ContextIdentityPersistenceRepository
  const computerKey = yield* ComputerKeyService
  const http = yield* HttpClient.HttpClient
  const peerDial = yield* PeerDial
  const faultProbe = yield* Effect.serviceOption(CommandDeliveryFaultProbe)
  const syncClient = yield* Effect.serviceOption(FleetPeerSyncClient)
  const admissionOf = (envelope: FleetFactEnvelope) =>
    facts.exportAdmittedFacts([envelope]).pipe(
      Effect.map(([fact]) =>
        fact === undefined
          ? Option.none<JournalCommandEntryAdmission>()
          : Option.some({
              frontier: fact.frontier,
              admittedAt: fact.admittedAt,
            }),
      ),
      Effect.catchCause((cause) =>
        Effect.logInfo(
          "A command's signed entry goes to the other computer without its admission record, so that computer takes the entry with its person's streams.",
          cause,
        ).pipe(Effect.as(Option.none<JournalCommandEntryAdmission>())),
      ),
    )
  const outcomeAdmission = (envelope: FleetFactEnvelope) =>
    admissionOf(envelope).pipe(
      Effect.map(
        Option.match({
          onNone: () => ({}),
          onSome: (admission) => ({ outcomeAdmission: admission }),
        }),
      ),
    )
  const holdsCarriedPredecessor = (input: {
    readonly owner: FleetOwnerRef
    readonly envelope: FleetFactEnvelope
    readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
  }) =>
    facts
      .readAuthorStreamHead({
        scope: fleetOwnerFactScope(input.owner),
        author: input.certifiedAuthor.author,
        streamId: input.envelope.payload.stream.streamId,
      })
      .pipe(
        Effect.map(
          (head) =>
            (head?.payload.stream.sequence ?? 0) >=
            input.envelope.payload.stream.sequence - 1,
        ),
      )
  const keepCarried = (input: {
    readonly owner: FleetOwnerRef
    readonly envelope: FleetFactEnvelope
    readonly admission: JournalCommandEntryAdmission | undefined
    readonly certifiedAuthor: FleetCertifiedComputerAuthorIdentity
    readonly value: JournalContentObject | undefined
  }) =>
    Effect.gen(function* () {
      const admission = input.admission
      if (admission === undefined || Option.isNone(syncClient)) return false
      if (!(yield* holdsCarriedPredecessor(input))) return false
      return yield* syncClient.value.admitCarriedOwnerEntries({
        owner: input.owner,
        entries: [
          {
            envelope: input.envelope,
            frontier: admission.frontier,
            certifiedAuthor: input.certifiedAuthor,
            admittedAt: admission.admittedAt,
            ...(input.value === undefined ? {} : { content: [input.value] }),
          },
        ],
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logInfo(
          "A command's signed entry was not kept with the command; this computer takes it with its person's streams.",
          cause,
        ).pipe(Effect.as(false)),
      ),
    )
  const admitted = (command: OutboxCommand) =>
    Option.isSome(faultProbe)
      ? faultProbe.value.at("admitted", command).pipe(
          Effect.mapError(
            (cause) =>
              new JournalCommandRelayError({
                message: "The target stopped after admitting the command.",
                cause,
              }),
          ),
        )
      : Effect.void
  const trustContext = yield* Effect.context<
    | SqliteGatewayDatabase
    | FleetFactRepository
    | FleetEd25519Verifier
    | FleetOwnerPublicAuthority
  >()
  const refuse = (message: string) =>
    Effect.fail(new JournalCommandRelayError({ message }))
  const refuseForGood = (message: string) =>
    Effect.fail(new JournalCommandRelayError({ code: "refused", message }))
  const decisions = yield* Effect.scope
  const acknowledgedTrust = new Map<string, Map<string, FleetHeldStream>>()
  const targetTrustStreams = new Map<
    string,
    Map<
      string,
      { readonly authorComputerId: string; readonly streamId: string }
    >
  >()
  const deciding = new Map<string, Deferred.Deferred<void>>()
  const decidedEvenUnheard = <A, E, R>(
    commandId: string,
    decide: Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      for (;;) {
        const earlier = deciding.get(commandId)
        if (earlier === undefined) break
        yield* Deferred.await(earlier)
      }
      const settled = Deferred.makeUnsafe<void>()
      deciding.set(commandId, settled)
      const decision = yield* decide.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (deciding.get(commandId) === settled) deciding.delete(commandId)
            Deferred.doneUnsafe(settled, Effect.void)
          }),
        ),
        Effect.forkIn(decisions),
      )
      return yield* Fiber.join(decision)
    })
  const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof JournalCommandRelayError
          ? cause
          : cause instanceof JournalCommandConflict
            ? new JournalCommandRelayError({
                code: "identity_conflict",
                message:
                  "The target already admitted a different command under this command identity and keeps its first outcome.",
                cause,
              })
            : new JournalCommandRelayError({
                message:
                  "The exact Journal command awaits delivery or its signed outcome.",
                cause,
              }),
      ),
    )
  const digest = (value: FleetFactJsonValue) =>
    verifier.sha256(new TextEncoder().encode(canonicalJson(value)))
  const commandDigest = (
    command: OutboxCommand,
    target: JournalCommandTarget,
  ) => digest({ command, target })
  const verifySigned = (
    request: JournalCommandDeliveryRequest,
    certified: Effect.Success<
      ReturnType<typeof facts.resolveAdmittedCertifiedComputerAuthor>
    >,
  ) =>
    Effect.gen(function* () {
      const body = request.body
      const currentSource = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: body.author.owner,
        computer: body.author.computer,
      })
      if (
        canonicalJson(currentSource.identity.author) !==
        canonicalJson(body.author)
      )
        return yield* refuse(
          "The command's certified source author is no longer current.",
        )
      const payloadDigest = yield* digest({
        domain: JOURNAL_COMMAND_SIGNATURE_DOMAIN,
        body,
      })
      if (
        body.signedAt < certified.issuedAt ||
        body.signedAt >= certified.expiresAt ||
        (certified.revokedAt !== null &&
          body.signedAt >= certified.revokedAt) ||
        request.signature.keyId !== certified.signingKey.keyId ||
        payloadDigest !== request.signature.payloadDigest ||
        !(yield* verifier.verifyEd25519({
          payload: new TextEncoder().encode(payloadDigest),
          publicKeyMultibase: certified.signingKey.publicKeyMultibase,
          signature: request.signature.signatureMultibase,
        }))
      )
        return yield* refuse(
          "The command's certified source signature is invalid.",
        )
      return yield* Effect.void
    })
  const recordedOutcome = (owner: FleetOwnerRef, commandId: string) =>
    Effect.gen(function* () {
      const outcomeKind =
        owner.kind === "context_identity"
          ? journalCommandOutcomeKind
          : collectiveJournalCommandOutcomeKind
      const id = yield* journalCommandId({
        kind: outcomeKind.kind,
        subject: commandId,
        idempotencyKey: commandId,
      })
      const rows = yield* readJournalSubjectRecords({
        database,
        scope: fleetOwnerFactScope(owner),
        groups: [outcomeKind.group],
        subject: commandId,
      })
      const outcomes = yield* Effect.forEach(rows, (row) =>
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            JournalCommandDeliveryReplySchema.fields.outcomeEntry,
          ),
        )(row.envelopeJson).pipe(
          Effect.flatMap((envelope) => resolveJournalEntry(envelope, database)),
        ),
      )
      const entry = outcomes.find(
        (candidate) => candidate.command.commandId === id,
      )
      if (entry === undefined) return undefined
      return {
        entry,
        outcome: yield* Schema.decodeUnknownEffect(
          JournalCommandOutcomeValueSchema,
        )(entry.value),
      }
    })
  const receive = (input: {
    readonly auth: GatewayAuthContext
    readonly request: JournalCommandDeliveryRequest
  }) =>
    boundary(
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(
          JournalCommandDeliveryRequestSchema,
          { onExcessProperty: "error" },
        )(input.request)
        const auth = yield* Schema.decodeUnknownEffect(
          ComputerAuthContextSchema,
        )(input.auth)
        const body = request.body
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const pair = yield* pairs.getPairedComputerByPairId(body.pairId)
        if (
          pair === null ||
          pair === undefined ||
          pair.status !== "active" ||
          pair.revokedAt !== null ||
          pair.pairId !== auth.computerPairId ||
          pair.peer.computerId !== auth.computerId ||
          body.author.computer.computerId !== auth.computerId
        )
          return yield* refuse(
            "The current paired computer does not authorize this command transport.",
          )
        if (
          (yield* local.current()).computerId !==
            body.target.computer.computerId ||
          body.target.subject !== body.command.target ||
          body.signedAt > latestPeerTime(at)
        )
          return yield* refuse(
            "The command changed its exact destination or signing time.",
          )
        const addressed =
          body.target.spaceId === null
            ? body.target.owner.kind === "collective"
              ? yield* database.db
                  .select({ id: outerCollectiveContexts.collectiveContextId })
                  .from(outerCollectiveContexts)
                  .where(
                    eq(
                      outerCollectiveContexts.collectiveContextId,
                      body.target.owner.collectiveContextId,
                    ),
                  )
                  .get()
              : ((yield* identities.getActiveLocalAuthBindingForContext(
                  body.target.owner,
                )) ?? undefined)
            : yield* database.db
                .select({ id: outerUserSpaces.id })
                .from(outerUserSpaces)
                .where(eq(outerUserSpaces.id, body.target.spaceId))
                .get()
        if (
          addressed === undefined &&
          body.target.spaceId !== null &&
          (yield* database.db
            .select({ spaceId: outerDeletedSpaceReaders.spaceId })
            .from(outerDeletedSpaceReaders)
            .where(eq(outerDeletedSpaceReaders.spaceId, body.target.spaceId))
            .limit(1)
            .get()) !== undefined
        )
          return yield* refuseForGood(SPACE_DELETED_HERE)
        if (addressed === undefined)
          return yield* refuse(
            "The paired transport does not admit the exact target Space or collective.",
          )
        const sender = yield* withSqliteTransaction(
          Effect.gen(function* () {
            yield* admitJournalCommandTrust({
              owner: body.author.owner,
              ...(body.sourceSpaceId === null
                ? {}
                : { spaceId: body.sourceSpaceId }),
              facts: body.trustFacts,
            }).pipe(Effect.provide(trustContext))
            const certified = yield* facts
              .resolveAdmittedCertifiedComputerAuthor({ author: body.author })
              .pipe(
                Effect.map(Option.some),
                Effect.catchIf(
                  (cause) => cause.code === "projection_missing",
                  () => Effect.succeedNone,
                ),
              )
            if (Option.isSome(certified))
              yield* verifySigned(request, certified.value)
            return certified
          }),
          database,
        )
        if (body.phase === "trust") {
          const own = yield* facts.resolveCurrentCertifiedComputerAuthor({
            context: body.target.owner,
            computer: yield* local.current(),
          })
          const recorded = Option.isSome(sender)
            ? yield* recordedOutcome(body.target.owner, body.command.commandId)
            : undefined
          const page = Option.isSome(sender)
            ? yield* exportJournalCommandTrust({
                owner: body.target.owner,
                authors: [own.identity.author],
                frontierIds: recorded?.outcome.trustFrontiers ?? [],
                held: body.held,
                budgetBytes: JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES / 2,
              }).pipe(Effect.provide(trustContext))
            : { facts: [], complete: false, needs: [] }
          return yield* Schema.decodeUnknownEffect(
            JournalCommandTrustReplySchema,
          )({
            schemaVersion: JOURNAL_COMMAND_TRUST_SCHEMA_VERSION,
            trustFacts: page.facts,
            trustComplete: page.complete,
            trustNeeds: orderedHeld(page.needs),
            held: yield* facts.readHeldStreams({
              owner: body.author.owner,
              streams: streamsOf(body.trustFacts),
            }),
          })
        }
        if (Option.isNone(sender))
          return yield* new JournalCommandRelayError({
            code: "trust_needed",
            message: "The command's certified source author is not admitted.",
          })
        const source = yield* decodeJournalEntryValue(
          body.sourceEntry,
          body.sourceValue,
        ).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
        const sourceAuthor = yield* facts
          .resolveAdmittedCertifiedComputerAuthor({
            author: source.admittedBy,
          })
          .pipe(
            Effect.catchIf(
              (cause) => cause.code === "projection_missing",
              (cause) =>
                Effect.fail(
                  new JournalCommandRelayError({
                    code: "trust_needed",
                    message:
                      "The command's source entry author is not admitted.",
                    cause,
                  }),
                ),
            ),
          )
        if (
          source.entryId !== body.command.sourceEntryId ||
          source.authoredAt < sourceAuthor.issuedAt ||
          source.authoredAt >= sourceAuthor.expiresAt ||
          (sourceAuthor.revokedAt !== null &&
            source.authoredAt >= sourceAuthor.revokedAt) ||
          (body.command.sourceTaskId !== null &&
            source.subject !== body.command.sourceTaskId) ||
          !ownerPrincipalRefsEqual(
            source.admittedBy.owner,
            body.author.owner,
          ) ||
          (yield* verifyFleetFactEnvelopeIntegrity({
            envelope: body.sourceEntry,
            signingKey: sourceAuthor.signingKey,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
            .status !== "valid"
        )
          return yield* refuseForGood(
            "The command does not carry its original signed source entry.",
          )
        const outcomeKind =
          body.target.owner.kind === "context_identity"
            ? journalCommandOutcomeKind
            : collectiveJournalCommandOutcomeKind
        const value = {
          commandId: body.command.commandId,
          commandKind: body.command.kind,
          sourceTaskId: body.command.sourceTaskId,
          sourceEntryId: body.command.sourceEntryId,
          commandDigest: yield* commandDigest(body.command, body.target),
          sourceOwner: body.author.owner,
          target: body.target,
        }
        const sourcePayloadMatches = Effect.gen(function* () {
          if (!requestedKinds.has(source.kind)) return true
          const requested = yield* Schema.decodeUnknownEffect(
            CommandRequestedSchema,
          )(source.value)
          return (
            requested.commandId === body.command.commandId &&
            requested.kind === body.command.kind &&
            requested.target === body.command.target &&
            requested.payloadDigest ===
              (yield* commandPayloadDigest(body.command.payload).pipe(
                Effect.provideService(Crypto.Crypto, crypto),
              ))
          )
        })
        const receiverInput = {
          command: body.command,
          sourceOwner: body.author.owner,
          sourceComputer: body.author.computer,
          sourceEntry: source,
          authority: body.authority,
          transport: { auth, pairId: body.pairId },
          target: body.target,
          request: deliver,
        }
        if (body.phase === "inspect") {
          const recorded = yield* recordedOutcome(
            body.target.owner,
            body.command.commandId,
          )
          if (recorded === undefined) {
            const receiver = yield* JournalCommandReceiver
            if (!receiver.probes(body.command.kind))
              return yield* new JournalCommandRelayError({
                code: "not_recorded",
                message: "The target has no recorded outcome for this command.",
              })
            if (!(yield* sourcePayloadMatches))
              return yield* refuseForGood(
                "The probed command changed its signed source payload.",
              )
            return yield* Schema.decodeUnknownEffect(
              JournalCommandProbeReplySchema,
            )({
              schemaVersion: JOURNAL_COMMAND_PROBE_SCHEMA_VERSION,
              answer: yield* receiver.probe(receiverInput),
            })
          }
          const { entry, outcome } = recorded
          if (
            outcome.commandKind !== value.commandKind ||
            outcome.sourceTaskId !== value.sourceTaskId ||
            outcome.sourceEntryId !== value.sourceEntryId ||
            !ownerPrincipalRefsEqual(outcome.sourceOwner, value.sourceOwner) ||
            canonicalJson(outcome.target) !== canonicalJson(value.target)
          )
            return yield* refuseForGood(
              "The recorded outcome belongs to a different source command.",
            )
          const page = yield* exportJournalCommandTrust({
            owner: body.target.owner,
            authors: [entry.admittedBy],
            frontierIds: outcome.trustFrontiers,
            held: body.held,
            budgetBytes: JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES / 2,
          }).pipe(Effect.provide(trustContext))
          return yield* Schema.decodeUnknownEffect(
            JournalCommandDeliveryReplySchema,
          )({
            schemaVersion: JOURNAL_COMMAND_REPLY_SCHEMA_VERSION,
            outcomeEntry: entry.envelope,
            ...(entry.valueRef === undefined
              ? {}
              : {
                  outcomeValue: (yield* exportJournalContent({
                    database,
                    digests: [entry.valueRef],
                  }))[0],
                }),
            ...(yield* outcomeAdmission(entry.envelope)),
            trustFacts: page.facts,
            trustComplete: page.complete,
          })
        }
        if (!(yield* sourcePayloadMatches))
          return yield* refuseForGood(
            "The delivered command changed its signed source payload.",
          )
        if (
          body.target.owner.kind === "context_identity" &&
          (yield* identities.getActiveLocalAuthBindingForContext(
            body.target.owner,
          )) === null
        )
          return yield* refuse("The target's local author is unavailable.")
        const receiver = yield* JournalCommandReceiver
        const received = yield* Ref.make<Effect.Success<
          ReturnType<typeof receiver.receive>
        > | null>(null)
        const admittedBeforeOutcome = isJournalCommandKind(body.command.kind)
        const prepare = receiver.receive(receiverInput).pipe(
          Effect.flatMap((result) => Ref.set(received, result)),
          Effect.andThen(admitted(body.command)),
        )
        const committing = journal.commit({
          owner: body.target.owner,
          kind: outcomeKind.kind,
          subject: body.command.commandId,
          idempotencyKey: body.command.commandId,
          input: value,
          author: {
            kind: "runtime",
            personId:
              body.target.owner.kind === "context_identity"
                ? body.target.owner.contextIdentityId
                : auth.personId,
          },
          ...(admittedBeforeOutcome ? { prepare } : {}),
          decide: Effect.gen(function* () {
            const result = admittedBeforeOutcome
              ? yield* Ref.get(received)
              : yield* receiver.receive(receiverInput)
            if (result === null)
              return yield* refuse(
                "The target has no prepared command decision.",
              )
            return [
              {
                kind: outcomeKind,
                value: yield* outcomeKind.encode({
                  ...value,
                  result: result.result,
                  trustFrontiers: result.trustFrontiers ?? [],
                }),
                content: [],
                causes: [],
                changes: [],
              },
            ]
          }),
        })
        const committed = yield* decidedEvenUnheard(
          body.command.commandId,
          receiver.arrives(receiverInput).pipe(Effect.andThen(committing)),
        )
        const outcome = committed.entries[0]
        if (outcome === undefined)
          return yield* refuse("The target did not record a command outcome.")
        yield* keepCarried({
          owner: body.author.owner,
          envelope: body.sourceEntry,
          admission: body.sourceAdmission,
          certifiedAuthor: sourceAuthor,
          value: body.sourceValue,
        })
        const decided = yield* Schema.decodeUnknownEffect(
          JournalCommandOutcomeValueSchema,
        )(outcome.value)
        const page = yield* exportJournalCommandTrust({
          owner: body.target.owner,
          authors: [outcome.admittedBy],
          frontierIds: decided.trustFrontiers,
          held: body.held,
          budgetBytes: JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES / 2,
        }).pipe(Effect.provide(trustContext))
        return yield* Schema.decodeUnknownEffect(
          JournalCommandDeliveryReplySchema,
        )({
          schemaVersion: JOURNAL_COMMAND_REPLY_SCHEMA_VERSION,
          outcomeEntry: outcome.envelope,
          ...(outcome.valueRef === undefined
            ? {}
            : {
                outcomeValue: (yield* exportJournalContent({
                  database,
                  digests: [outcome.valueRef],
                }))[0],
              }),
          ...(yield* outcomeAdmission(outcome.envelope)),
          trustFacts: page.facts,
          trustComplete: page.complete,
        })
      }),
    )
  const send = (
    input: Parameters<JournalCommandRequest>[0],
    probing: boolean,
  ) =>
    boundary(
      Effect.gen(function* () {
        const computer = yield* local.current()
        if (
          computer.computerId === input.target.computer.computerId ||
          input.command.target !== input.target.subject
        )
          return yield* refuse(
            "A remote command requires its exact distinct target computer and subject.",
          )
        const queued = yield* database.db
          .select()
          .from(outerCommandOutbox)
          .where(eq(outerCommandOutbox.commandId, input.command.commandId))
          .get()
        if (
          queued === undefined ||
          queued.sourceEntryId !== input.command.sourceEntryId ||
          queued.kind !== input.command.kind
        )
          return yield* refuse(
            "A remote command must remain in its source's durable outbox.",
          )
        const source = yield* readJournalEntry({
          database,
          entryId: queued.sourceEntryId,
        })
        if (source === null)
          return yield* refuse(
            "The queued command has no durable source entry.",
          )
        const sourceEntry = source.envelope
        const sourceValue =
          source.valueRef === undefined
            ? undefined
            : (yield* exportJournalContent({
                database,
                digests: [source.valueRef],
              }))[0]
        if (
          !ownerPrincipalRefsEqual(source.admittedBy.owner, input.sourceOwner)
        )
          return yield* refuse(
            "The queued command changed its immutable source owner.",
          )
        const candidates = (yield* pairs.listActivePairedComputers()).filter(
          (pair) =>
            pair.peer.computerId === input.target.computer.computerId &&
            pair.status === "active" &&
            pair.revokedAt === null,
        )
        const pair = candidates[0]
        if (candidates.length !== 1 || pair === undefined)
          return yield* refuse(
            "The exact target has no unambiguous paired transport.",
          )
        if (!peerDial.known(pair))
          return yield* refuse("The exact target has no current endpoint.")
        const sourceAdmission =
          canonicalJson(sourceEntry.payload.scope) ===
          canonicalJson(fleetOwnerFactScope(input.sourceOwner))
            ? yield* admissionOf(sourceEntry)
            : Option.none<JournalCommandEntryAdmission>()
        const authorization = yield* computerKey.authorization(pair)
        const signer = Effect.gen(function* () {
          const current = yield* facts.resolveCurrentCertifiedComputerAuthor({
            context: input.sourceOwner,
            computer,
          })
          const signedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          const author = yield* authors.resolveLocalAuthor({
            computer,
            lawFrontierDigest: current.lawFrontierDigest,
            signatureDomain: JOURNAL_COMMAND_SIGNATURE_DOMAIN,
            issuedAt: signedAt,
            expiresAt: current.identity.expiresAt,
          })
          return { author, signedAt }
        })
        const trustPage = (
          author: FleetFullComputerFactAuthor,
          held: ReadonlyArray<FleetHeldStream>,
        ) =>
          exportJournalCommandTrust({
            owner: input.sourceOwner,
            authors: [author, source.admittedBy],
            held,
            budgetBytes: JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES / 2,
          }).pipe(Effect.provide(trustContext))
        const knownKey = canonicalJson([pair.pairId, input.sourceOwner])
        const targetKey = canonicalJson([pair.pairId, input.target.owner])
        const targetStreams =
          targetTrustStreams.get(targetKey) ??
          new Map<
            string,
            { readonly authorComputerId: string; readonly streamId: string }
          >()
        targetTrustStreams.set(targetKey, targetStreams)
        const acknowledge = (
          trustFacts: ReadonlyArray<FleetReplicaBootstrapFact>,
        ) =>
          Effect.sync(() => {
            if (trustFacts.length === 0) return
            const known =
              acknowledgedTrust.get(knownKey) ??
              new Map<string, FleetHeldStream>()
            for (const { envelope } of trustFacts) {
              const stream = {
                authorComputerId: envelope.payload.author.computer.computerId,
                streamId: envelope.payload.stream.streamId,
              }
              const key = fleetHeldStreamKey(stream)
              keepStream(known, key, {
                ...stream,
                sequence: Math.max(
                  known.get(key)?.sequence ?? 0,
                  envelope.payload.stream.sequence,
                ),
              })
            }
            acknowledgedTrust.set(knownKey, known)
          })
        const post = (request: {
          readonly phase: "inspect" | "deliver" | "trust"
          readonly signed: Effect.Success<typeof signer>
          readonly trustFacts: ReadonlyArray<FleetReplicaBootstrapFact>
        }) =>
          atAgreedPeerProtocol(database, pair.peer.computerId, (agreed) =>
            Effect.gen(function* () {
              let body: JournalCommandDeliveryRequest["body"] = {
                pairId: pair.pairId,
                deliveryId: yield* crypto.randomUUIDv4,
                phase: request.phase,
                command:
                  request.phase === "trust"
                    ? { ...input.command, payload: {} }
                    : input.command,
                sourceEntry,
                sourceSpaceId: input.sourceSpaceId ?? null,
                trustFacts: request.trustFacts,
                held: yield* facts.readHeldStreams({
                  owner: input.target.owner,
                  streams: [...targetStreams.values()],
                }),
                target: input.target,
                author: request.signed.author.identity.author,
                signedAt: request.signed.signedAt,
              }
              if (sourceValue !== undefined) body = { ...body, sourceValue }
              if (request.phase === "deliver" && Option.isSome(sourceAdmission))
                body = { ...body, sourceAdmission: sourceAdmission.value }
              if (input.authority !== undefined)
                body = { ...body, authority: input.authority }
              const payloadDigest = yield* digest({
                domain: JOURNAL_COMMAND_SIGNATURE_DOMAIN,
                body,
              })
              const encoded = canonicalJson(
                yield* Schema.decodeUnknownEffect(
                  JournalCommandDeliveryRequestSchema,
                )({
                  schemaVersion: JOURNAL_COMMAND_DELIVERY_SCHEMA_VERSION,
                  body,
                  signature: {
                    keyId: request.signed.author.identity.signingKey.keyId,
                    payloadDigest,
                    signatureMultibase:
                      yield* request.signed.author.signPayloadSha256(
                        payloadDigest,
                      ),
                  },
                }),
              )
              if (
                new TextEncoder().encode(encoded).byteLength >
                JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES
              )
                return yield* new JournalCommandRelayError({
                  code: "request_too_large",
                  message:
                    "The command exceeds the relay's bounded request size.",
                })
              yield* askPeerProtocol({
                database,
                peerComputerId: pair.peer.computerId,
                localComputerId: computer.computerId,
              })
              const sent = yield* compressPeerBytes(
                new TextEncoder().encode(encoded),
                true,
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new JournalCommandRelayError({
                      message: cause.message,
                      cause,
                    }),
                ),
              )
              const delivery = HttpClientRequest.post(
                JOURNAL_COMMAND_DELIVERY_PATH,
                {
                  headers: {
                    ...peerProtocolHeaders(agreed),
                    authorization,
                    "content-type": "application/json",
                    "accept-encoding": FLEET_FACT_SYNC_ZSTD_ENCODING,
                    ...(sent.encoding === "identity"
                      ? {}
                      : { "content-encoding": sent.encoding }),
                  },
                },
              ).pipe(
                HttpClientRequest.bodyUint8Array(
                  sent.bytes,
                  "application/json",
                ),
              )
              const response = yield* overFeedSocketOr(
                {
                  database,
                  peerComputerId: pair.peer.computerId,
                  request: delivery,
                },
                peerDial.execute(http, pair, delivery),
              ).pipe(
                Effect.provideService(
                  FetchHttpClient.RequestInit,
                  peerFetchInit,
                ),
              )
              yield* heardPeerProtocol({
                database,
                peerComputerId: pair.peer.computerId,
                status: response.status,
                headers: response.headers,
                body: response.text,
              })
              if (response.status === 401 || response.status === 403) {
                const refusal = yield* response.text.pipe(
                  Effect.flatMap((text) =>
                    decodePeerMessageText("journal-command.refused")(
                      text,
                      agreed,
                    ),
                  ),
                  Effect.option,
                )
                return yield* new JournalCommandRelayError({
                  ...(response.status === 403 && Option.isSome(refusal)
                    ? {
                        code: "refused",
                        refusal: refusal.value.code,
                        message: refusal.value.message,
                      }
                    : {
                        code: "unauthorized",
                        message: `The target answered ${response.status} to the ${request.phase} request.`,
                      }),
                  computerName: pair.peer.displayName,
                })
              }
              if (response.status === PEER_CALL_UNKNOWN_STATUS) {
                const unknown = yield* response.text.pipe(
                  Effect.flatMap((text) =>
                    decodePeerMessageText("peer-call.unknown")(text, agreed),
                  ),
                  Effect.option,
                )
                if (Option.isSome(unknown))
                  return yield* new JournalCommandRelayError({
                    code: PEER_CALL_UNKNOWN,
                    message: `${pair.peer.displayName} runs an Outer that does not know ${unknown.value.call}; it is sent again when that computer comes back, as it does after an update.`,
                    computerName: pair.peer.displayName,
                  })
              }
              if (response.status === PEER_FIELDS_UNKNOWN_STATUS) {
                const unknown = yield* response.text.pipe(
                  Effect.flatMap((text) =>
                    decodePeerMessageText("peer-fields.unknown")(text, agreed),
                  ),
                  Effect.option,
                )
                if (Option.isSome(unknown))
                  return yield* new JournalCommandRelayError({
                    code: PEER_FIELDS_UNKNOWN,
                    message: `${fieldsUnknownSentence({ computerName: pair.peer.displayName, fields: unknown.value.fields })} The command waits here and is sent again when that computer comes back, as it does after an update.`,
                    computerName: pair.peer.displayName,
                    fields: unknown.value.fields,
                  })
              }
              if (response.status === 409) {
                const refusal = yield* response.text.pipe(
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(
                      Schema.fromJsonString(
                        Schema.Struct({
                          code: Schema.optional(Schema.String),
                          message: Schema.String,
                        }),
                      ),
                    ),
                  ),
                  Effect.orElseSucceed(() => ({
                    code: undefined,
                    message:
                      "The target refused a different command under this identity.",
                  })),
                )
                return yield* new JournalCommandRelayError({
                  code:
                    refusal.code === "trust_needed"
                      ? "trust_needed"
                      : "identity_conflict",
                  message: refusal.message,
                })
              }
              if (response.status === 503)
                return yield* unavailableAnswer({
                  text: response.text,
                  phase: request.phase,
                  computerName: pair.peer.displayName,
                  localComputerId: (yield* local.current()).computerId,
                  agreed,
                })
              const encoding =
                response.headers["content-encoding"] ?? "identity"
              if (
                response.status !== 200 ||
                (encoding !== "identity" &&
                  encoding !== FLEET_FACT_SYNC_ZSTD_ENCODING)
              )
                return yield* refuse(
                  `The target answered ${response.status} to the ${request.phase} request, so its original command outcome is unavailable.`,
                )
              const received = yield* response.stream.pipe(
                Stream.runFoldEffect(
                  () => new Uint8Array(0),
                  (prior, chunk) => {
                    if (
                      prior.byteLength + chunk.byteLength >
                      JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES
                    )
                      return refuse(
                        "The target reply exceeds the relay's bounded outcome size.",
                      )
                    const merged = new Uint8Array(
                      prior.byteLength + chunk.byteLength,
                    )
                    merged.set(prior)
                    merged.set(chunk, prior.byteLength)
                    return Effect.succeed(merged)
                  },
                ),
              )
              const bytes = yield* decodePeerBody({
                bytes: received,
                encoding: peerBodyEncodingOf(encoding),
                maxBytes: JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES,
              }).pipe(
                Effect.mapError(
                  (cause) =>
                    new JournalCommandRelayError({
                      message: cause.message,
                      cause,
                    }),
                ),
              )
              const text = yield* Effect.try(() =>
                new TextDecoder("utf-8", { fatal: true }).decode(bytes),
              )
              yield* acknowledge(request.trustFacts)
              return { text, agreed }
            }),
          ).pipe(Effect.timeout("20 seconds"))
        const admitTargetTrust = (
          trustFacts: ReadonlyArray<FleetReplicaBootstrapFact>,
        ) =>
          admitJournalCommandTrust({
            owner: input.target.owner,
            ...(input.target.spaceId === null
              ? {}
              : { spaceId: input.target.spaceId }),
            facts: trustFacts,
          }).pipe(
            Effect.provide(trustContext),
            Effect.tap(() =>
              Effect.sync(() => {
                for (const stream of streamsOf(trustFacts))
                  keepStream(targetStreams, fleetHeldStreamKey(stream), stream)
              }),
            ),
          )
        const exchangeTrust = Effect.gen(function* () {
          let theirs: ReadonlyArray<FleetHeldStream> = []
          for (;;) {
            const signed = yield* signer
            const page = yield* trustPage(signed.author.identity.author, theirs)
            const answered = yield* post({
              phase: "trust",
              signed,
              trustFacts: page.facts,
            })
            const reply = yield* decodePeerAnswerText(
              "journal-command.trust-reply",
            )(answered.text, answered.agreed)
            yield* admitTargetTrust(reply.data.trustFacts)
            const ours = yield* facts.readHeldStreams({
              owner: input.target.owner,
              streams: [...targetStreams.values()],
            })
            if (
              page.complete &&
              heldCovers(reply.data.held, page.needs) &&
              reply.data.trustComplete &&
              heldCovers(ours, reply.data.trustNeeds)
            )
              return reply.data.held
            if (page.facts.length === 0 && reply.data.trustFacts.length === 0)
              return yield* refuse(
                "A public trust page exchange admitted nothing new on either computer.",
              )
            theirs = reply.data.held
          }
        })
        const phase = input.phase ?? "deliver"
        const known = [...(acknowledgedTrust.get(knownKey)?.values() ?? [])]
        const delivered = (from: ReadonlyArray<FleetHeldStream>) =>
          Effect.gen(function* () {
            const firstSigned = yield* signer
            const inline = yield* trustPage(
              firstSigned.author.identity.author,
              from,
            )
            const held = inline.complete ? null : yield* exchangeTrust
            const signed = held === null ? firstSigned : yield* signer
            return yield* post({
              phase,
              signed,
              trustFacts:
                held === null
                  ? inline.facts
                  : (yield* trustPage(signed.author.identity.author, held))
                      .facts,
            })
          })
        const sent = yield* delivered(known).pipe(
          Effect.catchIf(
            (error) =>
              error instanceof JournalCommandRelayError &&
              error.code === "trust_needed" &&
              known.length > 0,
            () =>
              Effect.suspend(() => {
                acknowledgedTrust.delete(knownKey)
                return delivered([])
              }),
          ),
        )
        const probed = probing
          ? yield* decodePeerAnswerText("journal-command.probe-reply")(
              sent.text,
              sent.agreed,
            ).pipe(Effect.option)
          : Option.none()
        if (Option.isSome(probed))
          return {
            kind: "probed" as const,
            answer: probed.value.data.answer,
          }
        const decodeReply = decodePeerAnswerText("journal-command.reply")
        const first = yield* decodeReply(sent.text, sent.agreed)
        yield* admitTargetTrust(first.data.trustFacts)
        const reply = first.data.trustComplete
          ? first
          : yield* Effect.gen(function* () {
              yield* exchangeTrust
              const inspected = yield* post({
                phase: "inspect",
                signed: yield* signer,
                trustFacts: [],
              })
              return yield* decodeReply(inspected.text, inspected.agreed)
            })
        if (reply !== first) yield* admitTargetTrust(reply.data.trustFacts)
        const entry = yield* decodeJournalEntryValue(
          reply.data.outcomeEntry,
          reply.data.outcomeValue,
        ).pipe(Effect.provideService(FleetEd25519Verifier, verifier))
        const outcome = yield* Schema.decodeUnknownEffect(
          JournalCommandOutcomeValueSchema,
        )(entry.value)
        const targetAuthor =
          yield* facts.resolveAdmittedCertifiedComputerAuthor({
            author: entry.admittedBy,
          })
        if (
          entry.kind !==
            (input.target.owner.kind === "context_identity"
              ? journalCommandOutcomeKind.kind
              : collectiveJournalCommandOutcomeKind.kind) ||
          entry.subject !== input.command.commandId ||
          entry.admittedBy.computer.computerId !==
            input.target.computer.computerId ||
          !ownerPrincipalRefsEqual(
            entry.admittedBy.owner,
            input.target.owner,
          ) ||
          outcome.commandId !== input.command.commandId ||
          outcome.commandKind !== input.command.kind ||
          outcome.sourceTaskId !== input.command.sourceTaskId ||
          outcome.sourceEntryId !== input.command.sourceEntryId ||
          (input.phase !== "inspect" &&
            outcome.commandDigest !==
              (yield* commandDigest(input.command, input.target))) ||
          !ownerPrincipalRefsEqual(outcome.sourceOwner, input.sourceOwner) ||
          canonicalJson(outcome.target) !== canonicalJson(input.target) ||
          (yield* verifyFleetFactEnvelopeIntegrity({
            envelope: reply.data.outcomeEntry,
            signingKey: targetAuthor.signingKey,
          }).pipe(Effect.provideService(FleetEd25519Verifier, verifier)))
            .status !== "valid"
        )
          return yield* refuse(
            "The signed outcome does not match the original command and its exact target.",
          )
        const outcomeHeld = yield* keepCarried({
          owner: input.target.owner,
          envelope: reply.data.outcomeEntry,
          admission: reply.data.outcomeAdmission,
          certifiedAuthor: targetAuthor,
          value: reply.data.outcomeValue,
        })
        return {
          kind: "recorded" as const,
          entryId: entry.entryId,
          outcomeEntry: reply.data.outcomeEntry,
          result: outcome.result,
          outcomeHeld,
        }
      }),
    )
  const deliver: JournalCommandRequest = (input) =>
    send(input, false).pipe(
      Effect.flatMap((sent) =>
        sent.kind === "recorded"
          ? Effect.succeed({
              entryId: sent.entryId,
              outcomeEntry: sent.outcomeEntry,
              result: sent.result,
              outcomeHeld: sent.outcomeHeld,
            })
          : refuse("The target answered a probe to a delivered command."),
      ),
    )
  const probe = (
    input: Omit<Parameters<JournalCommandRequest>[0], "phase">,
  ): Effect.Effect<JournalCommandProbe, JournalCommandRelayError> =>
    send({ ...input, phase: "inspect" }, true)
  const receiveLocal = (input: {
    readonly command: OutboxCommand
    readonly sourceOwner: FleetOwnerRef
    readonly target: JournalCommandTarget
  }) =>
    boundary(
      Effect.gen(function* () {
        const computer = yield* local.current()
        const source = yield* readJournalEntry({
          database,
          entryId: input.command.sourceEntryId,
        })
        if (
          input.target.computer.computerId !== computer.computerId ||
          input.command.target !== input.target.subject ||
          source === null ||
          !ownerPrincipalRefsEqual(source.admittedBy.owner, input.sourceOwner)
        )
          return yield* refuse(
            "A local command requires this computer as its target and its own durable source entry.",
          )
        const outcomeKind =
          input.target.owner.kind === "context_identity"
            ? journalCommandOutcomeKind
            : collectiveJournalCommandOutcomeKind
        const bindingOwner =
          input.target.owner.kind === "context_identity"
            ? input.target.owner
            : input.sourceOwner.kind === "context_identity"
              ? input.sourceOwner
              : null
        if (
          bindingOwner === null ||
          (yield* identities.getActiveLocalAuthBindingForContext(
            bindingOwner,
          )) === null
        )
          return yield* refuse("The target's local author is unavailable.")
        const receiver = yield* JournalCommandReceiver
        const received = yield* Ref.make<Effect.Success<
          ReturnType<typeof receiver.receive>
        > | null>(null)
        const receiverInput = {
          command: input.command,
          sourceOwner: input.sourceOwner,
          sourceComputer: computer,
          sourceEntry: source,
          transport: null,
          target: input.target,
          request: deliver,
        }
        const admittedBeforeOutcome = isJournalCommandKind(input.command.kind)
        const value = {
          commandId: input.command.commandId,
          commandKind: input.command.kind,
          sourceTaskId: input.command.sourceTaskId,
          sourceEntryId: input.command.sourceEntryId,
          commandDigest: yield* commandDigest(input.command, input.target),
          sourceOwner: input.sourceOwner,
          target: input.target,
        }
        const committed = yield* journal.commit({
          owner: input.target.owner,
          kind: outcomeKind.kind,
          subject: input.command.commandId,
          idempotencyKey: input.command.commandId,
          input: value,
          author: { kind: "runtime", personId: bindingOwner.contextIdentityId },
          ...(admittedBeforeOutcome
            ? {
                prepare: receiver.receive(receiverInput).pipe(
                  Effect.flatMap((result) => Ref.set(received, result)),
                  Effect.andThen(admitted(input.command)),
                ),
              }
            : {}),
          decide: Effect.gen(function* () {
            const decided = admittedBeforeOutcome
              ? yield* Ref.get(received)
              : yield* receiver.receive(receiverInput)
            if (decided === null)
              return yield* refuse(
                "The target has no prepared command decision.",
              )
            return [
              {
                kind: outcomeKind,
                value: yield* outcomeKind.encode({
                  ...value,
                  result: decided.result,
                  trustFrontiers: decided.trustFrontiers ?? [],
                }),
                content: [],
                causes: [],
                changes: [],
              },
            ]
          }),
        })
        const entry = committed.entries[0]
        if (entry === undefined)
          return yield* refuse("The target did not record a command outcome.")
        const outcome = yield* Schema.decodeUnknownEffect(
          JournalCommandOutcomeValueSchema,
        )(entry.value)
        return {
          entryId: entry.entryId,
          outcomeEntry: entry.envelope,
          result: outcome.result,
          outcomeHeld: true,
        }
      }),
    )
  return { receive, deliver, probe, receiveLocal }
})
export class JournalCommandRelay extends Context.Service<
  JournalCommandRelay,
  Effect.Success<typeof makeJournalCommandRelay>
>()("@outer/distro/JournalCommandRelay") {}
export const journalCommandRelayLayer = Layer.effect(
  JournalCommandRelay,
  makeJournalCommandRelay,
)
