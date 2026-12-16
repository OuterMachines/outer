import { cachedJournalEntries } from "#outer/journal/journal-read-cache"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FleetEd25519Verifier,
  FleetFactJsonValueSchema,
  fleetOwnerFactScope,
  type FleetFactJsonValue,
  type FleetFactRef,
  type FleetFactScope,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type {
  JournalActor,
  JournalEntryBody,
} from "@outer/gate/contracts/journal"
import {
  LEAD_MAX_RECORD_BYTES,
  LEAD_RECORD_SCHEMA,
  leadCanonical,
  leadOwnerId,
  type LeadRecordBody,
} from "@outer/gate/contracts/lead"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  makeCanonicalJsonEncoder,
} from "@outer/utils/canonical-json"
import { and, desc, eq, inArray, isNotNull, max } from "drizzle-orm"
import {
  Clock,
  Data,
  Effect,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect"
import { AS_WRITTEN_FIELD } from "#outer/journal/as-written"
import { readSpaceIdentity } from "#outer/spaces/space-identity"
import {
  afterSqliteTransactionRollback,
  SqliteTransactionRetryOutside,
  sqliteTransactionOpenOn,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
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
  decodeJournalEntryHeader,
  journalCommandId,
  journalInputDigest,
  journalInputKeyed,
  journalKeyedInputDigest,
  journalRecordKind,
  journalScopeIdentityId,
  journalSpaceScope,
  type JournalEntry,
  type JournalSeatedFamily,
} from "#outer/journal/entry"
import {
  journalKindAdmitsDisclosure,
  JournalKinds,
} from "#outer/journal/registry"
import {
  readRestrictionDisclosure,
  readTaskReadRestriction,
} from "#outer/task/core/read-restriction-record"
import { decodeStoredRecord } from "#outer/journal/stored-record"
import {
  LeadClients,
  LeadSigner,
  type LeadPlaced,
} from "#outer/lead/lead-client"
import {
  registerRecordOrderFolds,
  forgetStreamHeadsWhenApplied,
  insertRecordRow,
} from "#outer/journal/record-rows"
import {
  outerRecords,
  RECORD_PENDING_POSITION,
  recordTakesEffect,
} from "#outer/lead/records-schema"
import { TaskHolders } from "#outer/lead/task-holders"
import { taskKindHolderOnly } from "#outer/journal/task-stream-writers"
import {
  redactBoundaryRecord,
  redactCredentialKeys,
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
} from "#outer/journal/journal-service"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const BORN_KINDS: ReadonlySet<string> = new Set([
  "task.admitted",
  "task.graph-revised",
])

const RECORD_ROOM_FOR_FRAME = 8_192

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

class ClaimMoved extends Data.TaggedError("ClaimMoved")<{
  readonly version: string | null
  readonly message: string
}> {}

const decodeRootId = Schema.decodeUnknownOption(
  Schema.Struct({ rootId: Schema.String }),
)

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
      .select({
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.commandId, input.commandId),
          eq(outerRecords.scopeKind, input.scope.kind),
          eq(outerRecords.scopeIdentityId, journalScopeIdentityId(input.scope)),
          eq(outerRecords.recordRef, input.subject),
          inArray(outerRecords.recordFamily, [...input.groups]),
          recordTakesEffect,
        ),
      )
      .orderBy(outerRecords.position)
      .all()
    const entries: Array<JournalEntry> = []
    for (const row of rows) {
      const record = yield* decodeStoredRecord(row.recordJson)
      const entry = yield* resolveJournalEntry(
        { record, revision: row.revision },
        input.database,
      )
      if (entry.command.commandId === input.commandId) entries.push(entry)
    }
    return entries
  })
}

type LogHead = {
  readonly sequence: number
  readonly recordId: string | null
  readonly writtenAt: string | null
}

export const journalLayer = Layer.effect(
  Journal,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const registry = yield* JournalKinds
    registerRecordOrderFolds(database, registry.find)
    const verifier = yield* FleetEd25519Verifier
    const crypto = yield* Crypto.Crypto
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const holders = yield* TaskHolders
    const here = clients.computer.pipe(
      Effect.mapError((cause) =>
        commitFailure(
          "author_unavailable",
          "This computer's identity could not be read.",
          cause,
        ),
      ),
    )

    const logHeads = new Map<string, LogHead>()
    const streamHeads = new Map<string, number>()
    const headsForgottenOnRollback = afterSqliteTransactionRollback(
      Effect.sync(() => {
        logHeads.clear()
        streamHeads.clear()
      }),
      database,
      "journal-heads",
    )
    const logHeadKey = (owner: string, computer: string) =>
      `${owner}\u0000${computer}`
    const streamHeadKey = (scope: FleetFactScope, subject: string) =>
      `${scope.kind}\u0000${journalScopeIdentityId(scope)}\u0000${subject}`
    yield* forgetStreamHeadsWhenApplied(database, (scope, subject) => {
      streamHeads.delete(streamHeadKey(scope, subject))
    })
    const ownLogHead = (owner: string, computer: string) => {
      const known = logHeads.get(logHeadKey(owner, computer))
      return known === undefined
        ? storedLogHead(owner, computer).pipe(
            Effect.tap((found) =>
              Effect.sync(() => {
                logHeads.set(logHeadKey(owner, computer), found)
              }),
            ),
          )
        : Effect.succeed(known)
    }
    const objectStreamHead = (scope: FleetFactScope, subject: string) => {
      const known = streamHeads.get(streamHeadKey(scope, subject))
      return known === undefined
        ? storedStreamHead(scope, subject).pipe(
            Effect.tap((found) =>
              Effect.sync(() => {
                streamHeads.set(streamHeadKey(scope, subject), found)
              }),
            ),
          )
        : Effect.succeed(known)
    }
    const storedLogHead = (owner: string, computer: string) =>
      database.db
        .select({
          sequence: outerRecords.logSequence,
          recordId: outerRecords.recordId,
          writtenAt: outerRecords.writtenAt,
        })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.owner, owner),
            eq(outerRecords.authorComputerId, computer),
          ),
        )
        .orderBy(desc(outerRecords.logSequence))
        .limit(1)
        .get()
        .pipe(
          Effect.map(
            (row): LogHead =>
              row ?? { sequence: 0, recordId: null, writtenAt: null },
          ),
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "This computer's own log could not be read.",
              cause,
            ),
          ),
        )

    const storedStreamHead = (scope: FleetFactScope, subject: string) =>
      database.db
        .select({ top: max(outerRecords.streamPosition) })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.scopeKind, scope.kind),
            eq(outerRecords.scopeIdentityId, journalScopeIdentityId(scope)),
            eq(outerRecords.recordRef, subject),
            isNotNull(outerRecords.stream),
          ),
        )
        .get()
        .pipe(
          Effect.map((row) => row?.top ?? 0),
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "The object's stream could not be read.",
              cause,
            ),
          ),
        )

    const ownerCites = (
      owner: string,
      kind: string,
      causes: ReadonlyArray<FleetFactRef>,
    ) =>
      Effect.gen(function* () {
        const ids = [...new Set(causes.map((cause) => cause.factId))]
        if (ids.length === 0) return []
        const rows = yield* database.db
          .select({
            recordId: outerRecords.recordId,
            owner: outerRecords.owner,
          })
          .from(outerRecords)
          .where(inArray(outerRecords.recordId, ids))
          .all()
          .pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "persistence_failure",
                "The Journal entry's causes could not be read.",
                cause,
              ),
            ),
          )
        const held = new Set(
          rows.filter((row) => row.owner === owner).map((row) => row.recordId),
        )
        const missing = ids.filter((id) => !held.has(id))
        if (missing.length > 0)
          return yield* Effect.fail(
            commitFailure(
              "admission_refused",
              `A ${kind} entry names causes that are not records of ${owner}'s feed held on this computer: ${missing.join(", ")}.`,
            ),
          )
        return ids.toSorted()
      })

    const prepare = (input: {
      readonly owner: FleetOwnerRef
      readonly scope: FleetFactScope
      readonly stream: JournalSeatedFamily | null
      readonly task: string | null
      readonly claim: string | null
      readonly proposal: JournalProposal
      readonly subject: string
      readonly body: Omit<JournalEntryBody, "subject" | "stream" | "value">
      readonly at: string
      readonly head: { current: LogHead }
      readonly streamHead: { current: number }
    }) =>
      Effect.gen(function* () {
        const computer = yield* here
        const ownerId = leadOwnerId(input.owner)
        const head = input.head.current
        const at =
          head.writtenAt !== null &&
          Date.parse(head.writtenAt) > Date.parse(input.at)
            ? head.writtenAt
            : input.at
        const cites = yield* ownerCites(
          ownerId,
          `${input.proposal.kind.kind}.v${input.proposal.kind.version}`,
          input.proposal.causes,
        )
        const recordBody = (value: JournalEntryBody): LeadRecordBody => ({
          schema: LEAD_RECORD_SCHEMA,
          author: computer,
          owner: input.owner,
          log: { sequence: head.sequence + 1, previous: head.recordId },
          space:
            input.scope.kind === "space" ? input.scope.space.spaceId : null,
          task: input.task,
          kind: journalRecordKind(
            input.proposal.kind.group,
            input.proposal.kind.recordSchemaVersion,
          ),
          cites,
          claim: input.claim,
          content: [
            ...new Set([
              ...value.content,
              ...(value.valueRef === undefined ? [] : [value.valueRef]),
              ...(value.command.inputKey === undefined
                ? []
                : [value.command.inputKey]),
            ]),
          ].toSorted(),
          writtenAt: at,
          value,
        })
        const inline: JournalEntryBody = {
          ...input.body,
          subject: input.subject,
          ...(input.stream === null
            ? {}
            : {
                stream: {
                  family: input.stream,
                  position: input.streamHead.current + 1,
                },
              }),
          value: input.proposal.value,
        }
        const fits = (body: LeadRecordBody) => {
          const canonical = leadCanonical(body)
          return (
            Result.isSuccess(canonical) &&
            Buffer.byteLength(canonical.success, "utf8") <=
              LEAD_MAX_RECORD_BYTES - RECORD_ROOM_FOR_FRAME
          )
        }
        const separated = Effect.gen(function* () {
          const nonce = Hex.encode(
            yield* crypto
              .randomBytes(32)
              .pipe(
                Effect.mapError((cause) =>
                  commitFailure(
                    "persistence_failure",
                    "The Journal entry's value key could not be made.",
                    cause,
                  ),
                ),
              ),
          )
          const value = yield* journalValueAsStored(input.proposal.value).pipe(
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
              digest: yield* journalValueDigest({
                scope: input.scope,
                subject: input.subject,
                nonce,
                value,
              }),
            },
            { scope: input.scope, subject: input.subject },
          )
          const body = recordBody({
            ...inline,
            value: null,
            valueRef: object.digest,
          })
          if (!fits(body))
            return yield* Effect.fail(
              commitFailure(
                "admission_refused",
                "Journal metadata exceeds the record size limit even with its value stored separately.",
              ),
            )
          return { body, valueObject: object }
        })
        const plain = recordBody(inline)
        const { body, valueObject } = fits(plain)
          ? { body: plain, valueObject: undefined }
          : yield* separated
        const record = yield* signer
          .record(body)
          .pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "author_unavailable",
                "This computer could not sign the Journal entry.",
                cause,
              ),
            ),
          )
        yield* storeJournalContent({
          database,
          scope: input.scope,
          subject: input.subject,
          objects: [
            ...input.proposal.content,
            ...(valueObject === undefined ? [] : [valueObject]),
          ],
          ...(valueObject === undefined
            ? {}
            : { valueRef: valueObject.digest }),
        }).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "The Journal entry's content could not be stored.",
              cause,
            ),
          ),
        )
        const streamPosition =
          input.stream === null ? null : input.streamHead.current + 1
        input.head.current = {
          sequence: body.log.sequence,
          recordId: record.id,
          writtenAt: at,
        }
        if (input.stream !== null) input.streamHead.current += 1
        return {
          record,
          body,
          valueObject,
          at,
          streamPosition,
          owner: input.owner,
          scope: input.scope,
          subject: input.subject,
          stream: input.stream,
          claim: input.claim,
          proposal: input.proposal,
          commandId: input.body.command.commandId,
          head: input.head.current,
          streamHead: input.streamHead.current,
        }
      })

    const settle = (
      prepared: Effect.Success<ReturnType<typeof prepare>>,
      placed: LeadPlaced,
      joined: boolean,
    ) =>
      Effect.gen(function* () {
        const computer = yield* here
        const ownerId = leadOwnerId(prepared.owner)
        if (placed.outcome === "refused")
          return yield* Effect.fail(
            commitFailure("admission_refused", placed.message),
          )
        const setAside = placed.outcome === "set_aside" ? placed : null
        const revision =
          placed.outcome === "confirmed" || placed.outcome === "set_aside"
            ? placed.revision
            : null
        const { record, body, valueObject } = prepared
        const rootId = Option.getOrUndefined(
          decodeRootId(prepared.proposal.value),
        )?.rootId
        yield* insertRecordRow(database, {
          recordId: record.id,
          owner: ownerId,
          scopeKind: prepared.scope.kind,
          scopeIdentityId: journalScopeIdentityId(prepared.scope),
          recordFamily: prepared.proposal.kind.group,
          recordSchemaVersion: prepared.proposal.kind.recordSchemaVersion,
          recordRef: prepared.subject,
          authorComputerId: computer,
          logSequence: body.log.sequence,
          revision,
          position: revision ?? RECORD_PENDING_POSITION + body.log.sequence,
          state:
            setAside !== null
              ? "set_aside"
              : revision === null
                ? "pending"
                : "confirmed",
          setAsideReason: setAside?.reason ?? null,
          stream: prepared.stream,
          streamPosition: prepared.streamPosition,
          claim: prepared.claim,
          commandId: prepared.commandId,
          rootId: rootId ?? null,
          valueRef: valueObject?.digest ?? null,
          writtenAt: prepared.at,
          recordJson: JSON.stringify(record),
        }).pipe(
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "The Journal entry could not be stored.",
              cause,
            ),
          ),
        )
        yield* headsForgottenOnRollback
        logHeads.set(logHeadKey(ownerId, computer), prepared.head)
        if (prepared.stream !== null)
          streamHeads.set(
            streamHeadKey(prepared.scope, prepared.subject),
            prepared.streamHead,
          )
        if (setAside !== null) {
          const claimMoved =
            setAside.reason === "claim_not_current"
              ? new ClaimMoved({
                  message: setAside.message,
                  version: prepared.claim,
                })
              : null
          if (claimMoved !== null && joined)
            return yield* Effect.fail(claimMoved)
          return { entry: null, claimMoved }
        }
        const entry = yield* decodeJournalEntryHeader({
          record,
          revision,
        })
        const admitted = yield* registry
          .admitLocal({
            kind: prepared.proposal.kind,
            entry,
            valueContent: valueObject,
            database,
            localComputerId: computer,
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
        return { entry: admitted, claimMoved: null }
      })

    const commit: JournalApi["commit"] = (command) =>
      Effect.gen(function* () {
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
              "A Task or folder stream command's subject is its object, in that object's Space.",
            ),
          )
        const spaceId = stream?.spaceId ?? command.spaceId
        const scope =
          spaceId === undefined
            ? fleetOwnerFactScope(command.owner)
            : journalSpaceScope(spaceId)
        if (spaceId !== undefined) {
          const space = yield* readSpaceIdentity(database, spaceId).pipe(
            Effect.mapError((cause) =>
              commitFailure(
                "persistence_failure",
                "The Space's owner could not be read.",
                cause,
              ),
            ),
          )
          if (
            space !== undefined &&
            ((space.ownerKind === "collective") !==
              (command.owner.kind === "collective") ||
              space.ownerId !== leadOwnerId(command.owner))
          )
            return yield* Effect.fail(
              commitFailure(
                "admission_refused",
                `A record about Space ${spaceId} goes on its owner's feed, not on the feed of ${leadOwnerId(command.owner)}.`,
              ),
            )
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
        const earlier = yield* recorded()
        if (earlier.length > 0) return yield* replay(earlier)
        if (command.prepare !== undefined) yield* command.prepare
        const personAuthor = (input: JournalAuthorInput): JournalActor =>
          !("personId" in input)
            ? input
            : input.kind === "person"
              ? { kind: "person", person: personRef(input.personId) }
              : { kind: "runtime", for: personRef(input.personId) }
        const holderOnly =
          stream?.family === "task" && taskKindHolderOnly(command.kind)
        const birth =
          stream?.family === "task" &&
          holderOnly &&
          BORN_KINDS.has(command.kind)
            ? yield* holders.birthOf(stream.objectId)
            : undefined
        const claimed =
          birth !== undefined
            ? Effect.succeed<string | null>(birth)
            : stream?.family === "task" && holderOnly
              ? holders
                  .claim({ owner: command.owner, taskId: stream.objectId })
                  .pipe(
                    Effect.mapError((cause) =>
                      commitFailure(
                        cause.code === "held_elsewhere"
                          ? "seat_not_held"
                          : "persistence_failure",
                        cause.message,
                        cause,
                      ),
                    ),
                  )
              : Effect.succeed<string | null>(null)
        const joined = yield* sqliteTransactionOpenOn(database)
        const written = (claim: string | null) =>
          withSqliteTransaction(
            Effect.gen(function* () {
              if (
                claim !== null &&
                stream !== undefined &&
                joined &&
                birth === undefined
              )
                yield* holders.inUse({
                  owner: command.owner,
                  taskId: stream.objectId,
                })
              const racing = yield* recorded()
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
              const otherWriter =
                stream?.family === "task"
                  ? proposals.find(
                      ({ kind }) =>
                        taskKindHolderOnly(kind.kind) !== holderOnly,
                    )
                  : undefined
              if (otherWriter !== undefined)
                return yield* Effect.fail(
                  commitFailure(
                    "admission_refused",
                    `The ${command.kind} command on Task ${command.subject} would also write ${otherWriter.kind.kind}.v${otherWriter.kind.version}, which ${holderOnly ? "is addressed to the Task and carries no claim" : "only the Task's holder writes"}.`,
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
              const at = new Date(yield* Clock.currentTimeMillis).toISOString()
              const author = personAuthor(command.author)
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
              const head = {
                current: yield* ownLogHead(
                  leadOwnerId(command.owner),
                  yield* here,
                ),
              }
              const streamHead = {
                current:
                  stream === undefined
                    ? 0
                    : yield* objectStreamHead(scope, command.subject),
              }
              const prepared: Array<
                Effect.Success<ReturnType<typeof prepare>>
              > = []
              for (const {
                proposal,
                disclosure,
                keyed: inputKeyed,
              } of planned) {
                const keyed = inputKeyed ? inputKey : undefined
                prepared.push(
                  yield* prepare({
                    owner: command.owner,
                    scope,
                    stream: stream?.family ?? null,
                    task: stream?.family === "task" ? stream.objectId : null,
                    claim,
                    proposal,
                    subject: command.subject,
                    at,
                    head,
                    streamHead,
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
                      changes: proposal.changes,
                      content: [
                        ...proposal.content.map((object) => object.digest),
                        ...(proposal.storedContent ?? []),
                      ],
                      disclosure,
                    },
                  }),
                )
              }
              const placed =
                prepared.length === 0
                  ? []
                  : yield* clients
                      .of(command.owner)
                      .place(prepared.map((one) => one.record))
                      .pipe(
                        Effect.mapError((cause) =>
                          commitFailure(
                            "persistence_failure",
                            "This computer's lead could not take the Journal entries.",
                            cause,
                          ),
                        ),
                      )
              const entries: Array<JournalEntry> = []
              let claimMoved: ClaimMoved | null = null
              for (const [index, one] of prepared.entries()) {
                const settled = yield* settle(
                  one,
                  placed[index] ?? {
                    outcome: "refused",
                    message: "The lead gave no answer for this record.",
                  },
                  joined,
                )
                if (settled.entry !== null) entries.push(settled.entry)
                if (settled.claimMoved !== null) claimMoved = settled.claimMoved
              }
              if (claimMoved !== null)
                return { status: "committed" as const, entries, claimMoved }
              if (command.outbox !== undefined) yield* command.outbox(entries)
              return {
                status: "committed" as const,
                entries,
                claimMoved: null,
              }
            }),
            database,
          )
        const claimMoved = (cause: unknown): cause is ClaimMoved =>
          cause instanceof ClaimMoved
        const forgetMoved = (moved: ClaimMoved) =>
          stream === undefined || moved.version === null
            ? Effect.void
            : holders.forget({
                owner: command.owner,
                taskId: stream.objectId,
                version: moved.version,
              })
        const claimedAndWritten = claimed.pipe(Effect.flatMap(written))
        const tried =
          stream?.family === "task" && holderOnly && !joined
            ? holders.holding({
                owner: command.owner,
                taskId: stream.objectId,
              })(claimedAndWritten)
            : claimedAndWritten
        const attempt = tried.pipe(
          Effect.flatMap((result) =>
            !("claimMoved" in result) ||
            result.claimMoved === null ||
            stream === undefined
              ? Effect.succeed(result)
              : forgetMoved(result.claimMoved).pipe(
                  Effect.andThen(tried),
                  Effect.flatMap((again) =>
                    "claimMoved" in again && again.claimMoved !== null
                      ? Effect.fail(
                          commitFailure(
                            "seat_not_held",
                            again.claimMoved.message,
                          ),
                        )
                      : Effect.succeed(again),
                  ),
                ),
          ),
          Effect.map((result) => ({
            status: result.status,
            entries: result.entries,
          })),
        )
        return yield* attempt.pipe(
          Effect.catchIf(claimMoved, (moved) =>
            stream === undefined
              ? Effect.fail(commitFailure("seat_not_held", moved.message))
              : forgetMoved(moved).pipe(
                  Effect.andThen(
                    joined
                      ? Effect.fail(
                          commitFailure(
                            "seat_not_held",
                            moved.message,
                            new SqliteTransactionRetryOutside({
                              message: moved.message,
                              first: holders
                                .claim({
                                  owner: command.owner,
                                  taskId: stream.objectId,
                                })
                                .pipe(Effect.asVoid),
                            }),
                          ),
                        )
                      : attempt,
                  ),
                  Effect.catchIf(claimMoved, (again) =>
                    Effect.fail(commitFailure("seat_not_held", again.message)),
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

    const content: JournalApi["content"] = contentObject

    const shownJson = (value: FleetFactJsonValue) =>
      redactBoundaryRecord({ value }).pipe(
        Effect.flatMap((redacted) =>
          Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(redacted.value),
        ),
      )

    const madeContent = <E>(made: Effect.Effect<FleetFactJsonValue, E>) =>
      made.pipe(
        Effect.mapError((cause) =>
          commitFailure(
            "persistence_failure",
            "A Journal content object could not be made.",
            cause,
          ),
        ),
        Effect.flatMap(contentObject),
      )

    const shownContent: JournalApi["shownContent"] = (value) =>
      madeContent(shownJson(value))

    const shownAsWritten: JournalApi["shownAsWritten"] = (value) =>
      madeContent(
        Effect.gen(function* () {
          const shown = yield* shownJson(value)
          const written = yield* redactCredentialKeys({ value }).pipe(
            Effect.flatMap((kept) =>
              Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(kept.value),
            ),
          )
          return Predicate.isObject(shown) &&
            !Array.isArray(shown) &&
            canonicalJson(shown) !== canonicalJson(written)
            ? { ...shown, [AS_WRITTEN_FIELD]: written }
            : shown
        }),
      )

    return Journal.of({
      commit,
      content,
      shownContent,
      shownAsWritten,
      resumeHeld: () =>
        here.pipe(
          Effect.flatMap((computer) => registry.resumeHeld(database, computer)),
          Effect.provideService(FleetEd25519Verifier, verifier),
          Effect.mapError((cause) =>
            commitFailure(
              "persistence_failure",
              "Held Journal entries could not be resumed.",
              cause,
            ),
          ),
        ),
    })
  }),
)
