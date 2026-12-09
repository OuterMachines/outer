import { computerReadiness } from "#outer/fleet/computer-readiness"
import { ComputerAway } from "#outer/lead/computer-away"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  LEAD_WRITE_SCHEMA,
  leadOwnerId,
  leadComputerStatusKey,
  LeadJsonSchema,
} from "@outer/gate/contracts/lead"
import type {
  ComputerTaskWebhookStatus,
  ComputerTurnTaken,
} from "@outer/gate/contracts/computer-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, between, eq, gte, isNull, lt, notBetween, or } from "drizzle-orm"
import { Cause, Clock, Effect, Option, PubSub, Queue, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import {
  executionAttempts,
  executionInputs,
} from "#outer/execution-core/schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  announceAnotherComputersPlacesChanged,
  announceSpacePlacesChanged,
} from "#outer/execution-host/offered-places-announcement"
import { placeRunningHere } from "#outer/execution-host/place-running"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import {
  type ComputerReport,
  decodeReport,
  readComputerReport,
  installComputerReportWake,
  placeReportPart,
  reportPrefix,
  ReportValueSchema,
  sourceDigest,
  taskReportPart,
} from "#outer/fleet/computer-reports"
import { announceComputerSetupChanged } from "#outer/fleet/computer-setup-records"
import { pluginsHere, placesHere } from "#outer/fleet/computer-status-answer"
import {
  measureStorageForReport,
  measuredStorageForReport,
} from "#outer/fleet/computer-storage"
import { OwnOuterUpdater } from "#outer/fleet/own-outer-updater"
import { gatewayUpdateProbation } from "#outer/gateway/update-probation"
import { personReadsSpaces } from "#outer/journal/read"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { leadFeedMoved } from "#outer/lead/lead-feed-moved"
import { outerLeadObjects } from "#outer/lead/lead-schema"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { vmSetupsHere } from "#outer/vm-setup/attached-places"
import { VmSetupService } from "#outer/vm-setup/service"
import { taskWebhookStatusOf } from "#outer/webhooks/task-status"

const reportRange = (personId: string, computer: string) => {
  const prefix = reportPrefix(computer)
  return and(
    eq(outerLeadObjects.owner, leadOwnerId(personRef(personId))),
    gte(outerLeadObjects.key, prefix),
    lt(outerLeadObjects.key, prefix + "~"),
  )
}
const currentWork = (here: string, spaces: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const work = new Map<
      string,
      { turns: ComputerTurnTaken[]; webhooks: ComputerTaskWebhookStatus[] }
    >()
    const forTask = (id: string) => {
      const held = work.get(id) ?? { turns: [], webhooks: [] }
      work.set(id, held)
      return held
    }
    const turns = yield* database.db
      .select({
        taskId: executionInputs.taskId,
        turnId: executionInputs.ref,
        attemptId: executionInputs.attemptId,
        at: executionInputs.consumedAt,
        spaceId: taskRows.spaceId,
      })
      .from(executionAttempts)
      .innerJoin(
        executionInputs,
        eq(executionInputs.attemptId, executionAttempts.attemptId),
      )
      .innerJoin(taskRows, eq(taskRows.taskId, executionInputs.taskId))
      .where(
        and(
          isNull(executionAttempts.outcome),
          eq(executionAttempts.computerId, here),
          eq(executionInputs.kind, "turn"),
          eq(executionInputs.state, "consumed"),
        ),
      )
      .orderBy(executionInputs.ref)
      .all()
    for (const { spaceId, ...turn } of turns)
      if (spaces.has(spaceId)) forTask(turn.taskId).turns.push(turn)
    const hooks = yield* database.db
      .select({ row: outerTaskWebhookSubscriptions, spaceId: taskRows.spaceId })
      .from(outerTaskWebhookSubscriptions)
      .innerJoin(
        taskRows,
        eq(taskRows.taskId, outerTaskWebhookSubscriptions.taskId),
      )
      .orderBy(outerTaskWebhookSubscriptions.triggerKey)
      .all()
    for (const { row, spaceId } of hooks)
      if (spaces.has(spaceId))
        forTask(row.taskId).webhooks.push({
          taskId: row.taskId,
          trigger: row.triggerKey,
          sourceDigest: sourceDigest(row.sourceJson),
          status: taskWebhookStatusOf(row),
        })
    return work
  })

const clear = (report: ComputerReport): ComputerReport | undefined => {
  switch (report.kind) {
    case "work":
      return { ...report, turns: [], webhooks: [] }
    case "vm":
      return { ...report, status: null }
    case "running":
      return { ...report, running: null }
    default:
      return undefined
  }
}

const publishFor = (personId: string, group: "work" | "setup") =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const clients = yield* LeadClients
    const signer = yield* LeadSigner
    const here = yield* clients.computer
    const owner = personRef(personId)
    const client = clients.of(owner)
    const workPrefix = reportPrefix(here) + "work-"
    const workRange = group === "work" ? between : notBetween
    const held = new Map(
      (yield* database.db
        .select()
        .from(outerLeadObjects)
        .where(
          and(
            reportRange(personId, here),
            workRange(outerLeadObjects.key, workPrefix, workPrefix + "~"),
          ),
        )
        .all()).map((row) => [
        row.key,
        {
          version: row.version,
          value: Option.getOrUndefined(decodeReport(row.valueJson)),
        },
      ]),
    )
    const publish = (part: string, report: ComputerReport) =>
      Effect.gen(function* () {
        const key = reportPrefix(here) + part
        const old = held.get(key)
        held.delete(key)
        const now = yield* Clock.currentTimeMillis
        if (
          old?.value?.report.kind === "vm" &&
          report.kind === "vm" &&
          report.status?.state === old.value.report.status?.state &&
          now - Date.parse(old.value.at) < 60_000
        )
          return
        const at = new Date(now).toISOString()
        const encoded = yield* Schema.encodeEffect(ReportValueSchema)({
          schema: "computer-report.v1",
          at,
          report,
        })
        if (
          old?.value !== undefined &&
          canonicalJson(old.value.report) === canonicalJson(encoded.report)
        )
          return
        const value = yield* Schema.decodeUnknownEffect(LeadJsonSchema)(encoded)
        const write = yield* signer.write({
          schema: LEAD_WRITE_SCHEMA,
          owner,
          author: here,
          key,
          expected: old?.version ?? null,
          value,
          content: [],
          writtenAt: at,
        })
        const result = yield* client.write({ write })
        if (result.outcome !== "written" && result.reason !== "version_moved")
          yield* Effect.logDebug("The lead could not take a computer report.", {
            key,
            reason: result.reason,
          })
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("A computer report could not be published.", {
            part,
            error: String(error),
          }),
        ),
      )
    const spaces = new Set<string>()
    for (const { id } of yield* database.db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .all()) {
      if (
        yield* personReadsSpaces(database, {
          contextIdentityId: personId,
          spaceIds: [id],
        })
      )
        spaces.add(id)
    }
    if (group === "work") {
      for (const [taskId, work] of yield* currentWork(here, spaces))
        yield* publish(taskReportPart(taskId), {
          kind: "work",
          taskId,
          ...work,
        })
    } else {
      const attachments = yield* SpacePlaceAttachments
      const owns =
        (yield* attachments.hostOwner)?.contextIdentityId === personId
      yield* publish("release", {
        kind: "release",
        release: (yield* (yield* OwnOuterUpdater).release) ?? null,
      })
      const storage = owns ? yield* measuredStorageForReport : null
      if (storage !== undefined)
        yield* publish("storage", { kind: "storage", report: storage })
      const spaceSetups = owns ? yield* vmSetupsHere(spaces) : []
      yield* publish("setup", {
        kind: "setup",
        plugins: owns ? yield* pluginsHere : [],
        places: owns ? yield* placesHere : [],
        spaceSetups,
      })
      const vm = yield* Effect.serviceOption(VmSetupService)
      for (const { spaceId, placeId } of spaceSetups) {
        if (Option.isNone(vm)) continue
        const status = yield* vm.value
          .status({ spaceId, placeId })
          .pipe(Effect.orElseSucceed(() => null))
        yield* publish(placeReportPart("vm", spaceId, placeId), {
          kind: "vm",
          spaceId,
          status,
        })
      }
      const name =
        (yield* attachments.computers).find(
          (computer) => computer.computerId === here,
        )?.name ?? "This computer"
      for (const spaceId of spaces) {
        for (const { placeId, computer } of (yield* attachments.forSpace(
          spaceId,
        )).places?.attached ?? []) {
          if (computer.computerId !== here) continue
          const running = yield* placeRunningHere({
            spaceId,
            placeId,
            computer: { computerId: here, name },
          })
          yield* publish(placeReportPart("running", spaceId, placeId), {
            kind: "running",
            spaceId,
            running,
          })
        }
      }
    }
    for (const [key, old] of held) {
      const empty =
        old.value === undefined ? undefined : clear(old.value.report)
      if (empty !== undefined)
        yield* publish(key.slice(reportPrefix(here).length), empty)
    }
  })

const activePairs = Effect.gen(function* () {
  const pairs =
    yield* (yield* OuterComputerPairingRepository).listActivePairedComputers()
  return pairs.filter(
    (pair) => pair.status === "active" && pair.revokedAt === null,
  )
})
const failed = (cause: Cause.Cause<unknown>) =>
  Effect.logWarning("Computer reports will be checked again.", {
    cause: Cause.pretty(cause),
  })

export const startComputerReports = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const away = yield* ComputerAway
  const updater = yield* OwnOuterUpdater
  const probation = yield* gatewayUpdateProbation
  const wake = yield* Queue.sliding<void>(1)
  const workWake = yield* Queue.sliding<void>(1)
  yield* installComputerReportWake(database.db, {
    setup: () => Queue.offer(wake, undefined).pipe(Effect.asVoid),
    work: () => Queue.offer(workWake, undefined).pipe(Effect.asVoid),
  })
  const moved = yield* PubSub.subscribe(yield* leadFeedMoved(database))
  const versions = new Map<string, string>()
  const observe = Effect.gen(function* () {
    const current = new Set<string>()
    for (const pair of yield* activePairs) {
      const {
        personId,
        peer: { computerId, displayName },
      } = pair
      const presenceKey = JSON.stringify([personId, computerId, "presence"])
      current.add(presenceKey)
      const seen = yield* away.judged(computerId, personId)
      const readiness = yield* computerReadiness({
        computerId,
        personId,
        name: displayName,
      })
      const presence = JSON.stringify([
        seen.heard,
        seen.ready,
        Option.getOrUndefined(readiness),
      ])
      if (versions.get(presenceKey) !== presence) {
        yield* announceComputerSetupChanged(personId)
        yield* announceAnotherComputersPlacesChanged({ database, computerId })
        yield* publishRecordsChanges(database, [{ scope: "computers" }])
        versions.set(presenceKey, presence)
      }
      const statusKey = leadComputerStatusKey(computerId)
      const rows = yield* database.db
        .select({
          key: outerLeadObjects.key,
          version: outerLeadObjects.version,
        })
        .from(outerLeadObjects)
        .where(
          or(
            reportRange(personId, computerId),
            and(
              eq(outerLeadObjects.owner, leadOwnerId(personRef(personId))),
              eq(outerLeadObjects.key, statusKey),
            ),
          ),
        )
        .all()
      for (const row of rows) {
        const key = JSON.stringify([personId, row.key])
        current.add(key)
        const changed = versions.get(key) !== row.version
        if (row.key === statusKey) {
          if (changed)
            yield* publishRecordsChanges(database, [{ scope: "computers" }])
          versions.set(key, row.version)
          continue
        }
        const part = row.key.slice(reportPrefix(computerId).length)
        if (!changed && part !== "release") continue
        const value = yield* readComputerReport(personId, computerId, part)
        if (value === undefined) continue
        const report = value.report
        if (
          part === "release" &&
          report.kind === "release" &&
          report.release !== null &&
          !probation
        )
          yield* updater.heardNewer({
            kind: "release",
            version: report.release.version,
            why: `${displayName} runs Outer ${report.release.version}.`,
          })
        if (!changed) continue
        if (report.kind === "setup") {
          yield* announceComputerSetupChanged(personId)
          yield* announceAnotherComputersPlacesChanged({ database, computerId })
        }
        if (report.kind === "vm" || report.kind === "running")
          yield* announceSpacePlacesChanged(report.spaceId)
        if (report.kind === "work")
          yield* announceTaskCommit(database, report.taskId)
        if (report.kind === "release" || report.kind === "storage")
          yield* publishRecordsChanges(database, [{ scope: "computers" }])
        versions.set(key, row.version)
      }
    }
    for (const key of versions.keys())
      if (!current.has(key)) versions.delete(key)
  })
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        yield* observe.pipe(Effect.catchCause(failed))
        yield* PubSub.take(moved).pipe(Effect.timeoutOption("5 seconds"))
        yield* Effect.sleep("250 millis")
      }),
    ).pipe(afterGatewayStarted),
  )
  for (const group of ["work", "setup"] as const) {
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          yield* Effect.gen(function* () {
            const owners = new Set(
              (yield* activePairs).map((pair) => pair.personId),
            )
            for (const person of owners)
              yield* publishFor(person, group).pipe(Effect.catchCause(failed))
          }).pipe(Effect.catchCause(failed))
          yield* Queue.take(group === "work" ? workWake : wake).pipe(
            Effect.timeoutOption("10 seconds"),
          )
          if (group === "setup") yield* Effect.sleep("2 seconds")
        }),
      ).pipe(afterGatewayStarted),
    )
  }
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const owner = yield* (yield* SpacePlaceAttachments).hostOwner
          if (
            owner !== null &&
            owner !== undefined &&
            (yield* activePairs).some(
              (pair) => pair.personId === owner.contextIdentityId,
            )
          )
            yield* measureStorageForReport
        }).pipe(Effect.catchCause(failed))
        yield* Effect.sleep("30 seconds")
      }),
    ).pipe(afterGatewayStarted),
  )
})
