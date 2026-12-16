import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { LeadConnections } from "#outer/lead/lead-connections"
import {
  LEAD_WRITE_SCHEMA,
  leadDigest,
  leadOwnerId,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { LEAD_MAX_CHUNK_BYTES } from "@outer/gate/contracts/lead-verbs"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  max,
  or,
  sql,
} from "drizzle-orm"
import { Cause, Clock, Effect, Option, PubSub, Schema } from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { executionAttempts } from "#outer/execution-core/schema"
import { announceHistoryStale } from "#outer/history/history-stale"
import { forgetJournalSubjectReads } from "#outer/journal/journal-read-cache"
import { forgetKeptTreeFrontiers } from "#outer/journal/tree-frontier"
import {
  LeadClients,
  LeadSigner,
  type OwnerLeadClient,
} from "#outer/lead/lead-client"
import { announceLeadLinked } from "#outer/lead/lead-intake-signals"
import { LeadReplica } from "#outer/lead/lead-replica"
import { outerLeadBackfill, outerLeadFeed } from "#outer/lead/lead-schema"
import { pullTaskOnDemand } from "#outer/lead/lead-sync-signals"
import {
  outerJournalHolds,
  outerRecords,
  recordIsPending,
  REFUSED_BY_ITS_KIND,
  REFUSED_BY_ITS_STREAM,
} from "#outer/lead/records-schema"
import {
  taskCheckpointChecks as checks,
  taskCheckpointStates,
} from "#outer/lead/task-checkpoint-schema"
import {
  checkpointAt,
  checkpointDifferences,
  TaskCheckpointManifest,
} from "#outer/lead/task-checkpoint"
import {
  CheckpointObject,
  checkpointKey,
  discoverCheckpointReports,
  queueCheckpoint,
  releaseStaleJournalHolds,
  resumeUnresolvedCheckpoints,
  TASK_CHECKPOINT_FOLD_VERSION,
} from "#outer/lead/task-checkpoint-store"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { forgetLastMessages } from "#outer/spaces/services/space-last-message"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { refoldTaskFromRecordsInEffect } from "#outer/task/persistence/task-stream"

const EVERY = 1_000
const STALE_HOLD_MS = 15_000
const HEAL_BACKOFF_MS = [0, 15_000, 30_000, 60_000, 180_000, 300_000] as const
const MAX_HEAL_ATTEMPTS = HEAL_BACKOFF_MS.length
const LOCAL_REFUSAL_REASONS = [
  REFUSED_BY_ITS_STREAM,
  REFUSED_BY_ITS_KIND,
  "domain_refused",
] as const

type Request = typeof checks.$inferSelect
type Difference = ReturnType<typeof checkpointDifferences>[number]
type HealProgress = {
  attempts: number
  lastLocalDigest: string | null
  followUpQueued: boolean
  nextRetryAt: number
}

const resumedOwnersByStore = new WeakMap<object, Set<string>>()
const healProgressByStore = new WeakMap<object, Map<string, HealProgress>>()

const healKey = (r: Request) =>
  `${r.owner}:${r.revision}:${r.chain}:${r.computer}`

const healProgressMap = (database: SqliteGatewayDatabaseService) => {
  const held = healProgressByStore.get(database.db)
  if (held !== undefined) return held
  const made = new Map<string, HealProgress>()
  healProgressByStore.set(database.db, made)
  return made
}

const whereRequest = (r: Request) =>
  and(
    eq(checks.owner, r.owner),
    eq(checks.revision, r.revision),
    eq(checks.chain, r.chain),
    eq(checks.computer, r.computer),
  )

const putManifest = (
  client: OwnerLeadClient,
  address: string,
  bytes: Uint8Array,
) =>
  Effect.gen(function* () {
    let offset = 0
    while (offset < bytes.length) {
      const answer = yield* client.put({
        address,
        size: bytes.length,
        offset,
        bytes: bytes.subarray(offset, offset + LEAD_MAX_CHUNK_BYTES),
      })
      if (answer.outcome === "held" && answer.complete) return true
      const held =
        answer.outcome === "held" || answer.reason === "offset_mismatch"
          ? answer.held
          : undefined
      if (held === undefined || held <= offset || held >= bytes.length)
        return false
      offset = held
    }
    return false
  })

const getManifest = (client: OwnerLeadClient, address: string) =>
  Effect.gen(function* () {
    let offset = 0
    const parts: Array<string> = []
    const decoder = new TextDecoder()
    for (;;) {
      const part = yield* client.get({
        address,
        offset,
        length: LEAD_MAX_CHUNK_BYTES,
      })
      if (
        part.outcome !== "content" ||
        part.offset !== offset ||
        part.bytes.length === 0
      )
        return undefined
      offset += part.bytes.length
      parts.push(decoder.decode(part.bytes, { stream: offset < part.size }))
      if (offset === part.size) break
      if (offset > part.size) return undefined
    }
    const json = parts.join("")
    if (leadDigest(json) !== address) return undefined
    return Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(TaskCheckpointManifest))(
        json,
      ),
    )
  })

const publishOwnCheckpoint = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: LeadOwner
  readonly ownerId: string
  readonly here: string
  readonly client: OwnerLeadClient
  readonly revision: number
  readonly chain: string
  readonly json: string
  readonly digest: string
}) =>
  Effect.gen(function* () {
    const key = checkpointKey(input.here, input.revision)
    const report = yield* input.client.read({ keys: [key] })
    if (report.outcome !== "read") return false
    const object = report.objects.find((o) => o.key === key)
    const existing = Option.getOrUndefined(
      Schema.decodeUnknownOption(CheckpointObject)(object?.value),
    )
    if (
      existing?.chain !== input.chain ||
      existing.revision !== input.revision ||
      existing.digest !== input.digest ||
      existing.foldVersion !== TASK_CHECKPOINT_FOLD_VERSION
    ) {
      if (
        !(yield* putManifest(
          input.client,
          input.digest,
          new TextEncoder().encode(input.json),
        ))
      )
        return false
      const value = {
        schema: "task-checkpoint.v1" as const,
        revision: input.revision,
        chain: input.chain,
        digest: input.digest,
        foldVersion: TASK_CHECKPOINT_FOLD_VERSION,
      }
      const write = yield* (yield* LeadSigner).write({
        schema: LEAD_WRITE_SCHEMA,
        owner: input.owner,
        author: input.here,
        key,
        expected: object?.version ?? null,
        value,
        content: [input.digest],
        writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
      const answer = yield* input.client.write({ write })
      if (answer.outcome !== "written") return false
    }
    yield* input.database.db
      .insert(checks)
      .values({
        owner: input.ownerId,
        revision: input.revision,
        chain: input.chain,
        computer: input.here,
        digest: input.digest,
        state: "published",
        tasksJson: null,
        lastChecked: yield* Clock.currentTimeMillis,
      })
      .onConflictDoUpdate({
        target: [checks.owner, checks.revision, checks.chain, checks.computer],
        set: {
          digest: input.digest,
          state: "published",
          tasksJson: null,
          lastChecked: yield* Clock.currentTimeMillis,
        },
      })
    return true
  })

const isTaskQuiescent = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  here: string,
  taskId: string,
) =>
  Effect.gen(function* () {
    const pending = yield* database.db
      .select({ id: outerRecords.recordId })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.owner, ownerId),
          eq(outerRecords.recordRef, taskId),
          recordIsPending,
        ),
      )
      .limit(1)
      .get()
    if (pending !== undefined) return false
    const liveAttempt = yield* database.db
      .select({ id: executionAttempts.attemptId })
      .from(executionAttempts)
      .where(
        and(
          eq(executionAttempts.taskId, taskId),
          isNull(executionAttempts.outcome),
          eq(executionAttempts.computerId, here),
        ),
      )
      .limit(1)
      .get()
    return liveAttempt === undefined
  })

const releaseDivergedReceipts = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  taskId: string,
) =>
  withSqliteTransaction(
    Effect.gen(function* () {
      const candidates = yield* database.db
        .select({ recordId: outerRecords.recordId })
        .from(outerRecords)
        .innerJoin(
          outerLeadFeed,
          and(
            eq(outerLeadFeed.owner, outerRecords.owner),
            eq(outerLeadFeed.itemId, outerRecords.recordId),
            eq(outerLeadFeed.kind, "record"),
          ),
        )
        .leftJoin(
          outerJournalHolds,
          eq(outerJournalHolds.heldRecordId, outerRecords.recordId),
        )
        .where(
          and(
            eq(outerRecords.owner, ownerId),
            eq(outerRecords.recordRef, taskId),
            or(
              and(
                eq(outerRecords.state, "set_aside"),
                inArray(outerRecords.setAsideReason, [
                  ...LOCAL_REFUSAL_REASONS,
                ]),
              ),
              sql`${outerJournalHolds.heldRecordId} IS NOT NULL`,
            ),
          ),
        )
        .all()
      if (candidates.length === 0) return 0
      const ids = candidates.map((row) => row.recordId)
      yield* database.db
        .delete(outerJournalHolds)
        .where(inArray(outerJournalHolds.heldRecordId, ids))
        .run()
      yield* database.db
        .delete(taskCheckpointStates)
        .where(inArray(taskCheckpointStates.recordId, ids))
        .run()
      yield* database.db
        .delete(outerRecords)
        .where(inArray(outerRecords.recordId, ids))
        .run()
      return ids.length
    }),
    database,
  )

const healDifferences = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  here: string,
  differences: ReadonlyArray<Difference>,
) =>
  Effect.gen(function* () {
    let refolded = 0
    let deferred = 0
    let intakeWoken = false
    for (const diff of differences) {
      if (!(yield* isTaskQuiescent(database, ownerId, here, diff.task))) {
        deferred += 1
        continue
      }
      if (diff.fields.includes("presence") || diff.fields.includes("holder")) {
        const pulled = yield* pullTaskOnDemand(database, ownerId, diff.task)
        if (pulled.inserted) {
          intakeWoken = true
          yield* announceLeadLinked(database, ownerId)
        }
      }
      if (diff.fields.includes("journal")) {
        const released = yield* releaseDivergedReceipts(
          database,
          ownerId,
          diff.task,
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "Releasing locally diverged Task receipts failed during checkpoint healing.",
                  {
                    owner: ownerId,
                    task: diff.task,
                    cause: Cause.pretty(cause),
                  },
                ).pipe(Effect.as(0)),
          ),
        )
        if (released > 0) {
          intakeWoken = true
          yield* forgetJournalSubjectReads(database, diff.task)
          yield* announceLeadLinked(database, ownerId)
          continue
        }
      }
      const ok = yield* withSqliteTransaction(
        Effect.gen(function* () {
          yield* refoldTaskFromRecordsInEffect({
            database,
            taskId: diff.task,
            spaceId: diff.space,
          })
          yield* announceHistoryStale(database, {
            taskIds: [diff.task],
            content: [],
          })
          yield* announceTaskCommit(database, diff.task)
        }),
        database,
      ).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "Refolding a Task failed during checkpoint healing.",
                {
                  owner: ownerId,
                  task: diff.task,
                  space: diff.space,
                  fields: diff.fields,
                  cause: Cause.pretty(cause),
                },
              ).pipe(Effect.as(false)),
        ),
      )
      if (ok) {
        refolded += 1
        yield* forgetJournalSubjectReads(database, diff.task)
        yield* forgetKeptTreeFrontiers(database)
        yield* forgetLastMessages(database)
      }
    }
    return { refolded, deferred, intakeWoken }
  })

const queueFollowUpHeadCheckpoint = (
  database: SqliteGatewayDatabaseService,
  ownerId: string,
  here: string,
  afterRevision: number,
) =>
  Effect.gen(function* () {
    const head = yield* database.db
      .select({ revision: outerLeadFeed.revision, chain: outerLeadFeed.chain })
      .from(outerLeadFeed)
      .where(eq(outerLeadFeed.owner, ownerId))
      .orderBy(desc(outerLeadFeed.revision))
      .limit(1)
      .get()
    if (head === undefined || head.revision <= afterRevision) return false
    yield* queueCheckpoint(database, ownerId, head, here, null)
    return true
  })

const examine = (
  database: SqliteGatewayDatabaseService,
  owner: LeadOwner,
  here: string,
  client: OwnerLeadClient,
  r: Request,
) =>
  Effect.gen(function* () {
    const key = checkpointKey(r.computer, r.revision)
    const report = yield* client.read({ keys: [key] })
    if (report.outcome !== "read") return
    const object = report.objects.find((o) => o.key === key)
    const decoded = Schema.decodeUnknownOption(CheckpointObject)(object?.value)
    const peer = Option.getOrUndefined(decoded)
    const freshPeerDigest =
      peer?.chain === r.chain && peer.revision === r.revision
        ? peer.digest
        : null
    const expected = freshPeerDigest ?? r.digest
    if (r.computer !== here && expected === null) return
    if (r.computer !== here)
      yield* queueCheckpoint(database, r.owner, r, here, null)
    const manifest = yield* checkpointAt(database, r.owner, r.revision, r.chain)
    if (manifest === undefined) {
      const released = yield* releaseStaleJournalHolds(
        database,
        r.owner,
        new Date(
          (yield* Clock.currentTimeMillis) - STALE_HOLD_MS,
        ).toISOString(),
      )
      if (released > 0)
        yield* Effect.logInfo(
          "Released stale Journal holds blocking Task checkpoint verification.",
          {
            code: "task_checkpoint_stale_holds_released",
            owner: r.owner,
            revision: r.revision,
            released,
          },
        )
      return
    }
    const json = canonicalJson(manifest)
    const digest = leadDigest(json)
    const progress = healProgressMap(database)
    const progressKey = healKey(r)
    if (
      r.computer === here &&
      (expected === null || expected !== digest || r.state === "healing")
    ) {
      const published = yield* publishOwnCheckpoint({
        database,
        owner,
        ownerId: r.owner,
        here,
        client,
        revision: r.revision,
        chain: r.chain,
        json,
        digest,
      })
      if (!published) return
      progress.delete(progressKey)
      yield* Effect.logInfo(
        "This computer checked the Task state at a feed checkpoint.",
        {
          code: "task_checkpoint_published",
          owner: r.owner,
          revision: r.revision,
          chain: r.chain,
          computer: r.computer,
          digest,
        },
      )
      return
    }
    if (expected !== digest && expected !== null) {
      const actual = yield* getManifest(client, expected)
      if (actual === undefined) {
        if (r.state !== "healing" || r.digest !== expected)
          yield* database.db
            .update(checks)
            .set({ digest: expected, state: "healing", tasksJson: null })
            .where(whereRequest(r))
        return
      }
      const differences = checkpointDifferences(manifest, actual)
      const tasks = [...new Set(differences.map(({ task }) => task))]
      const now = yield* Clock.currentTimeMillis
      const state = progress.get(progressKey) ?? {
        attempts: 0,
        lastLocalDigest: null,
        followUpQueued: false,
        nextRetryAt: 0,
      }
      const versionSkew = peer?.foldVersion !== TASK_CHECKPOINT_FOLD_VERSION
      let currentDigest = digest
      let healedLocally = false
      let pendingWork = false
      if (state.lastLocalDigest !== digest) {
        const result = yield* healDifferences(
          database,
          r.owner,
          here,
          differences,
        )
        pendingWork = result.deferred > 0 || result.intakeWoken
        const afterManifest = yield* checkpointAt(
          database,
          r.owner,
          r.revision,
          r.chain,
        )
        if (afterManifest !== undefined) {
          const afterJson = canonicalJson(afterManifest)
          const afterDigest = leadDigest(afterJson)
          if (afterDigest !== digest) {
            healedLocally = true
            currentDigest = afterDigest
            yield* publishOwnCheckpoint({
              database,
              owner,
              ownerId: r.owner,
              here,
              client,
              revision: r.revision,
              chain: r.chain,
              json: afterJson,
              digest: afterDigest,
            })
            yield* Effect.logInfo(
              "This computer healed diverged Task state at a feed checkpoint.",
              {
                code: "task_checkpoint_healed",
                owner: r.owner,
                revision: r.revision,
                chain: r.chain,
                computer: r.computer,
                tasks,
                beforeDigest: digest,
                afterDigest,
                matchedPeer: afterDigest === expected,
              },
            )
          }
        }
        state.lastLocalDigest = pendingWork ? null : currentDigest
      }
      if (currentDigest === expected) {
        progress.delete(progressKey)
        yield* database.db
          .update(checks)
          .set({
            digest: expected,
            state: "verified",
            tasksJson: null,
          })
          .where(whereRequest(r))
        yield* Effect.logInfo(
          "This computer checked the Task state at a feed checkpoint.",
          {
            code: "task_checkpoint_verified",
            owner: r.owner,
            revision: r.revision,
            chain: r.chain,
            computer: r.computer,
            digest: currentDigest,
          },
        )
        return
      }
      if (!healedLocally && !pendingWork && !state.followUpQueued) {
        state.followUpQueued = yield* queueFollowUpHeadCheckpoint(
          database,
          r.owner,
          here,
          r.revision,
        )
      }
      if (!healedLocally) state.attempts += 1
      else state.attempts = 0
      const backoffIndex = Math.min(state.attempts, HEAL_BACKOFF_MS.length - 1)
      state.nextRetryAt = now + (HEAL_BACKOFF_MS[backoffIndex] ?? 300_000)
      progress.set(progressKey, state)
      const exhausted =
        !versionSkew && !pendingWork && state.attempts >= MAX_HEAL_ATTEMPTS
      const nextState = exhausted ? "mismatch" : "healing"
      yield* database.db
        .update(checks)
        .set({
          digest: expected,
          state: nextState,
          tasksJson: JSON.stringify(tasks),
        })
        .where(whereRequest(r))
      if (exhausted) {
        yield* Effect.logWarning(
          "Computers still disagree on the Task state at a feed checkpoint after self-healing.",
          {
            code: "task_checkpoint_mismatch",
            owner: r.owner,
            revision: r.revision,
            chain: r.chain,
            computer: r.computer,
            tasks,
            differences,
            peerFoldVersion: peer?.foldVersion ?? null,
            localFoldVersion: TASK_CHECKPOINT_FOLD_VERSION,
          },
        )
      } else if (state.attempts === 1) {
        yield* Effect.logInfo(
          "Task checkpoint differs from another computer; self-healing is waiting for convergence.",
          {
            code: "task_checkpoint_healing",
            owner: r.owner,
            revision: r.revision,
            chain: r.chain,
            computer: r.computer,
            tasks,
            versionSkew,
            pendingWork,
            peerFoldVersion: peer?.foldVersion ?? null,
            localFoldVersion: TASK_CHECKPOINT_FOLD_VERSION,
          },
        )
      }
      return
    }
    progress.delete(progressKey)
    yield* database.db
      .update(checks)
      .set({
        digest,
        state: r.computer === here ? "published" : "verified",
        tasksJson: null,
      })
      .where(whereRequest(r))
    yield* Effect.logInfo(
      "This computer checked the Task state at a feed checkpoint.",
      {
        code:
          r.computer === here
            ? "task_checkpoint_published"
            : "task_checkpoint_verified",
        owner: r.owner,
        revision: r.revision,
        chain: r.chain,
        computer: r.computer,
        digest,
      },
    )
  })

const checkOwner = (
  owner: LeadOwner,
  lead: string | null,
  rolledBackOwners: Set<string>,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const clients = yield* LeadClients
    const here = yield* clients.computer
    const id = leadOwnerId(owner)
    const resumed = resumedOwnersByStore.get(database.db) ?? new Set<string>()
    if (!resumed.has(id)) {
      resumed.add(id)
      resumedOwnersByStore.set(database.db, resumed)
      yield* resumeUnresolvedCheckpoints(database, id)
    }
    const backfill = yield* database.db
      .select()
      .from(outerLeadBackfill)
      .where(eq(outerLeadBackfill.owner, id))
      .get()
    if (backfill?.state === "running") return
    if (rolledBackOwners.has(id)) {
      rolledBackOwners.delete(id)
      yield* queueFollowUpHeadCheckpoint(database, id, here, 0)
    }
    const from = backfill?.cutRevision ?? 0
    const last = yield* database.db
      .select({ revision: max(checks.revision) })
      .from(checks)
      .where(
        and(
          eq(checks.owner, id),
          eq(checks.computer, here),
          sql`${checks.revision} % ${EVERY} = 0`,
          sql`exists (select 1 from ${outerLeadFeed} where ${outerLeadFeed.owner}=${checks.owner} and ${outerLeadFeed.revision}=${checks.revision} and ${outerLeadFeed.chain}=${checks.chain})`,
        ),
      )
      .get()
    const next = Math.max(
      EVERY,
      Math.ceil(from / EVERY) * EVERY,
      (last?.revision ?? 0) + EVERY,
    )
    const cut = yield* database.db
      .select({ revision: outerLeadFeed.revision, chain: outerLeadFeed.chain })
      .from(outerLeadFeed)
      .where(and(eq(outerLeadFeed.owner, id), eq(outerLeadFeed.revision, next)))
      .get()
    if (cut !== undefined) yield* queueCheckpoint(database, id, cut, here, null)
    yield* discoverCheckpointReports(database, id, from)
    const candidates = yield* database.db
      .select({ request: checks })
      .from(checks)
      .innerJoin(
        outerLeadFeed,
        and(
          eq(outerLeadFeed.owner, checks.owner),
          eq(outerLeadFeed.revision, checks.revision),
          eq(outerLeadFeed.chain, checks.chain),
        ),
      )
      .where(
        and(
          eq(checks.owner, id),
          or(
            eq(checks.state, "waiting"),
            eq(checks.state, "healing"),
            and(eq(checks.state, "mismatch"), isNull(checks.tasksJson)),
          ),
          gte(checks.revision, from),
        ),
      )
      .orderBy(
        sql`case when ${checks.computer} = ${lead ?? ""} then 0 when ${checks.computer} = ${here} then 1 else 2 end`,
        asc(checks.lastChecked),
        asc(checks.revision),
      )
      .limit(16)
      .all()
    const now = yield* Clock.currentTimeMillis
    const progress = healProgressMap(database)
    const due = candidates
      .filter(({ request }) => {
        if (request.state !== "healing") return true
        const held = progress.get(healKey(request))
        return held === undefined || now >= held.nextRetryAt
      })
      .slice(0, 4)
    for (const { request } of due) {
      yield* database.db
        .update(checks)
        .set({ lastChecked: yield* Clock.currentTimeMillis })
        .where(whereRequest(request))
      yield* examine(database, owner, here, clients.of(owner), request)
    }
  })

export const startTaskCheckpoints = Effect.forkScoped(
  Effect.gen(function* () {
    const rolledBackOwners = new Set<string>()
    const replica = yield* LeadReplica
    const rollbacks = yield* replica.rolledBack
    yield* Effect.forkScoped(
      Effect.forever(
        PubSub.take(rollbacks).pipe(
          Effect.tap((ownerId) =>
            Effect.sync(() => {
              rolledBackOwners.add(ownerId)
            }),
          ),
        ),
      ),
    )
    yield* Effect.gen(function* () {
      for (const { owner, state, lead } of yield* (yield* LeadConnections)
        .standingsNow) {
        if (state === "leading" || state === "following")
          yield* checkOwner(owner, lead, rolledBackOwners).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("Task checkpoint comparison will retry.", {
                    owner: leadOwnerId(owner),
                    cause: Cause.pretty(cause),
                  }),
            ),
          )
      }
    }).pipe(Effect.andThen(Effect.sleep("10 seconds")), Effect.forever)
  }).pipe(afterGatewayStarted),
)
