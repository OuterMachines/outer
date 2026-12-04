import { FLEET_SEAT_LATE_DECISION_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-seat"
import type { FleetFactScope } from "@outer/gate/contracts/fleet-fact"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { outerFleetFacts } from "#outer/database/fleet-fact-schema"
import {
  conversationModelCallKind,
  conversationTurnKind,
  mergesAcrossTakeOver,
  recordedAgainKey,
} from "#outer/conversation/conversation-kinds"
import { ConversationTurnSchema } from "#outer/conversation/conversation-values"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import {
  resolveCurrentTaskFleetSeatDecision,
  currentRecovery,
  setAsideBy,
} from "#outer/fleet/task-seat-authority"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { exportJournalContent } from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal"
import { isSeatedKind, JournalKinds } from "#outer/journal/registry"
import {
  interpretSeatedStream,
  readJournalEntry,
  readSeatedStream,
} from "#outer/journal/seated-stream"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  TASK_LATE_DECISION,
  TASK_WINDOW_ENTRIES_COMMAND,
  TaskLateDecisionSchema,
  taskLateDecisionKind,
  TaskTakenOverSchema,
  taskTakenOverKind,
} from "#outer/task/persistence/task-stream"

const decodeMergedTurn = Schema.decodeUnknownOption(ConversationTurnSchema)

const currentSeat = (taskId: string, scope: FleetFactScope) =>
  Effect.gen(function* () {
    return yield* resolveCurrentTaskFleetSeatDecision(
      yield* FleetFactRepository,
      {
        taskId,
        scope,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        inspectLifecycle: true,
      },
    )
  })

export function recordLateTaskDecisions(input: {
  readonly taskId: string
  readonly scope: FleetFactScope
}) {
  return Effect.gen(function* () {
    if (input.scope.kind !== "space") return 0
    const database = yield* SqliteGatewayDatabase
    const kinds = yield* JournalKinds
    const journal = yield* Journal
    const local = yield* (yield* LocalComputerIdentity).current()
    const task = yield* (yield* TaskQueryService).getTask(input.taskId)
    if (Option.isNone(task)) return 0
    const current = yield* currentSeat(input.taskId, input.scope)
    const recovered = setAsideBy(current, local.computerId)
    if (recovered === undefined) return 0
    const { superseded } = interpretSeatedStream(
      yield* readSeatedStream({
        database,
        scope: input.scope,
        groups: [
          ...new Set(
            kinds.kinds.filter(isSeatedKind).map((kind) => kind.group),
          ),
        ],
        subject: input.taskId,
        readable: (group, version) => kinds.find(group, version) !== undefined,
      }),
    )
    const late = superseded.filter(
      (entry) =>
        entry.admittedBy.computer.computerId === local.computerId &&
        entry.seat !== null,
    )
    if (late.length === 0) return 0
    const merged = late.filter(mergesAcrossTakeOver)
    const carried = merged.flatMap((entry) => entry.content)
    const exported = yield* exportJournalContent({ database, digests: carried })
    const content = carried.flatMap((digest) =>
      exported.filter((object) => object.digest === digest).slice(0, 1),
    )
    const recordedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const value = yield* taskLateDecisionKind.encode({
      taskId: input.taskId,
      recoveryId: recovered.transition.recoveryId,
      decisions: late
        .filter((entry) => !mergesAcrossTakeOver(entry))
        .map((entry) => {
          const uncertain = entry.kind === "task.attempted"
          return {
            schemaVersion: FLEET_SEAT_LATE_DECISION_SCHEMA_VERSION,
            decisionFact: {
              factId: entry.entryId,
              payloadDigest: entry.envelope.payloadDigest,
            },
            disposition: uncertain
              ? "external_effect_uncertain"
              : "stale_seat_decision_rejected",
            currentRecoveryGeneration: current.seat.recoveryGeneration,
            currentEpoch: current.seat.epoch,
            externalEffectDigest: uncertain
              ? entry.envelope.payloadDigest
              : null,
            recordedAt,
          } as const
        }),
      merged: merged.map((entry) => ({
        entryId: entry.entryId,
        group: entry.group,
        recordSchemaVersion: entry.envelope.payload.recordSchemaVersion,
        author: entry.author,
        value: entry.value,
        content: entry.content,
      })),
    })
    yield* journal.commit({
      owner: yield* (yield* SpaceRepository).loadSpaceOwner(
        input.scope.space.spaceId,
      ),
      spaceId: input.scope.space.spaceId,
      kind: TASK_LATE_DECISION,
      subject: input.taskId,
      idempotencyKey: `${TASK_LATE_DECISION}:${recovered.transition.recoveryId}`,
      input: value,
      author: { kind: "runtime", personId: task.value.identity.personId },
      decide: Effect.succeed([
        {
          kind: taskLateDecisionKind,
          value,
          changes: [],
          causes: [],
          content,
        },
      ]),
    })
    return late.length
  })
}

export function lateDecisionsRecorded(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly spaceId: string
  readonly taskId: string
  readonly recoveryId: string
}) {
  return input.database.db
    .select({ factId: outerFleetFacts.factId })
    .from(outerFleetFacts)
    .where(
      and(
        eq(outerFleetFacts.scopeKind, "space"),
        eq(outerFleetFacts.scopeIdentityId, input.spaceId),
        eq(outerFleetFacts.recordRef, input.taskId),
        inArray(outerFleetFacts.recordSchemaVersion, [
          ...taskLateDecisionKind.recordSchemaVersions,
        ]),
        sql`json_extract(${outerFleetFacts.envelopeJson}, '$.payload.payload.value.value.recoveryId') = ${input.recoveryId}`,
      ),
    )
    .get()
    .pipe(Effect.map((row) => row !== undefined))
}

export function takeOversCuttingOff(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const rows = yield* input.database.db
      .select({ factId: outerFleetFacts.factId })
      .from(outerFleetFacts)
      .where(
        and(
          isNull(outerFleetFacts.rootId),
          inArray(outerFleetFacts.recordSchemaVersion, [
            ...taskTakenOverKind.recordSchemaVersions,
          ]),
          eq(outerFleetFacts.authorComputerId, input.computerId),
        ),
      )
      .all()
    const found: Array<{
      readonly taskId: string
      readonly from: string
      readonly placeId: string
      readonly attemptIds: ReadonlyArray<string>
    }> = []
    for (const row of rows) {
      const entry = yield* readJournalEntry({
        database: input.database,
        entryId: row.factId,
      })
      if (entry === null) continue
      const takenOver = yield* Schema.decodeUnknownEffect(TaskTakenOverSchema)(
        entry.value,
      )
      if (takenOver.to === input.computerId && takenOver.cutOff.length > 0)
        found.push({
          taskId: entry.subject,
          from: takenOver.from,
          placeId: takenOver.placeId,
          attemptIds: takenOver.cutOff,
        })
    }
    return found
  })
}

function mergeWindowEntries(lateEntryId: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const kinds = yield* JournalKinds
    const journal = yield* Journal
    const local = yield* (yield* LocalComputerIdentity).current()
    const late = yield* readJournalEntry({ database, entryId: lateEntryId })
    if (late === null || late.scope.kind !== "space") return
    const spaceId = late.scope.space.spaceId
    const recorded = yield* Schema.decodeUnknownEffect(TaskLateDecisionSchema)(
      late.value,
    )
    const recovered = currentRecovery(
      yield* currentSeat(late.subject, journalSpaceScope(spaceId)),
    )
    if (
      recovered?.transition.recoveryId !== recorded.recoveryId ||
      recovered.transition.targetComputer.computerId !== local.computerId
    )
      return
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(spaceId)
    const carried = yield* exportJournalContent({
      database,
      digests: late.content,
    })
    const commitAgain = (entry: (typeof recorded.merged)[number]) =>
      Effect.gen(function* () {
        const kind = kinds.find(entry.group, entry.recordSchemaVersion)
        if (kind === undefined) return
        yield* journal.commit({
          owner,
          stream: { family: "task", objectId: late.subject, spaceId },
          kind: kind.kind,
          subject: late.subject,
          idempotencyKey: recordedAgainKey(entry.entryId),
          input: { merged: entry.entryId },
          author: entry.author,
          decide: Effect.succeed([
            {
              kind,
              value: entry.value,
              changes: [],
              causes: [],
              content: entry.content.flatMap((digest) =>
                carried.filter((object) => object.digest === digest),
              ),
            },
          ]),
        })
      })
    const turnIdOf = (entry: (typeof recorded.merged)[number]) =>
      Option.map(decodeMergedTurn(entry.value), (turn) => turn.turnId)
    const isModelCall = (entry: (typeof recorded.merged)[number]) =>
      kinds.find(entry.group, entry.recordSchemaVersion)?.kind ===
      conversationModelCallKind.kind
    const unanswered = recorded.merged.flatMap((entry, at) =>
      kinds.find(entry.group, entry.recordSchemaVersion)?.kind ===
        conversationTurnKind.kind &&
      !recorded.merged.slice(at + 1).some(isModelCall)
        ? Option.toArray(turnIdOf(entry)).map((turnId) => ({ turnId, entry }))
        : [],
    )
    for (const entry of recorded.merged) {
      if (!unanswered.some((turn) => turn.entry === entry))
        yield* commitAgain(entry)
    }
    yield* (yield* AttemptSchedulerService).acceptLateEntries({
      taskId: late.subject,
      unanswered: unanswered.map((turn) => turn.turnId),
      record: (turnId) =>
        Effect.forEach(
          unanswered.filter((turn) => turn.turnId === turnId),
          (turn) => commitAgain(turn.entry),
          { discard: true },
        ),
    })
  })
}

export function deliverWindowEntries() {
  return dispatchOutbox({
    kind: TASK_WINDOW_ENTRIES_COMMAND,
    deliver: (command) => mergeWindowEntries(command.sourceEntryId),
    recordOutcome: () => Effect.void,
  })
}
