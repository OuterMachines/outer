import type {
  ComputerPluginSetupEntry,
  ComputerStatusChangedPeerNotice,
  ComputerStatusPeerReply,
  ComputerStatusPeerRequest,
  ComputerTaskWebhookStatus,
  ComputerTurnTaken,
  SpaceVmRebuildPeerRequest,
  SpaceVmSetupStatusPeerReply,
  SpaceVmSetupStatusPeerRequest,
} from "@outer/gate/contracts/computer-setup"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Option, type Types } from "effect"
import { outerTaskWebhookSubscriptions } from "#outer/database/webhook-schema"
import { executionInputs } from "#outer/execution-core/schema"
import {
  announceAnotherComputersPlacesChanged,
  announceSpacePlacesChanged,
} from "#outer/execution-host/offered-places-announcement"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { ComputerSetup } from "#outer/fleet/computer-setup"
import { announceComputerSetupChanged } from "#outer/fleet/computer-setup-records"
import {
  type ComputerStatusAnswer,
  forgetUnanswered,
} from "#outer/fleet/computer-status"
import { pullRecordsFirst } from "#outer/fleet/fleet-changes"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { personReadsSpaces } from "#outer/journal/read"
import { networkOptionSetupEntries } from "#outer/network-options/service"
import { announceTaskCommit } from "#outer/task/persistence/task-commits"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import { vmSetupsHere } from "#outer/vm-setup/attached-places"
import { VmSetupService } from "#outer/vm-setup/service"
import { taskWebhookStatusOf } from "#outer/webhooks/task-status"

const ownsThisComputer = (personId: string) =>
  Effect.gen(function* () {
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isNone(attachments)) return false
    const owner = yield* attachments.value.hostOwner
    return owner?.contextIdentityId === personId
  })

const pluginsHere = Effect.gen(function* () {
  const setup = yield* Effect.serviceOption(ComputerSetup)
  const held = Option.isNone(setup) ? [] : yield* setup.value.entries
  const listed = new Set(held.map((entry) => entry.pluginId))
  return [
    ...held,
    ...(yield* networkOptionSetupEntries).filter(
      (entry) => !listed.has(entry.pluginId),
    ),
  ]
    .map((entry): ComputerPluginSetupEntry => {
      const { appliedDigest: _appliedDigest, ...shown } = entry
      return shown
    })
    .toSorted((left, right) =>
      compareCanonicalText(left.pluginId, right.pluginId),
    )
})

const placesHere = Effect.gen(function* () {
  const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
  if (Option.isNone(attachments)) return []
  return yield* attachments.value.provisioning.entries
})

const readableTasks = (
  database: SqliteGatewayDatabaseService,
  personId: string,
  taskIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const readable = new Map<string, string>()
    for (const taskId of new Set(taskIds)) {
      const held = yield* cachedTaskRow(database, taskId)
      if (held === undefined) continue
      if (
        yield* personReadsSpaces(database, {
          contextIdentityId: personId,
          spaceIds: [held.row.spaceId],
        })
      )
        readable.set(taskId, held.row.spaceId)
    }
    return readable
  })

const turnsTakenHere = (
  database: SqliteGatewayDatabaseService,
  personId: string,
  asked: ComputerStatusPeerRequest["turns"],
) =>
  Effect.gen(function* () {
    const readable = yield* readableTasks(
      database,
      personId,
      asked.map((turns) => turns.taskId),
    )
    const taken: Array<ComputerTurnTaken> = []
    for (const turns of asked) {
      if (!readable.has(turns.taskId) || turns.turnIds.length === 0) continue
      const rows = yield* database.db
        .select({
          turnId: executionInputs.ref,
          attemptId: executionInputs.attemptId,
          consumedAt: executionInputs.consumedAt,
        })
        .from(executionInputs)
        .where(
          and(
            eq(executionInputs.taskId, turns.taskId),
            eq(executionInputs.kind, "turn"),
            eq(executionInputs.state, "consumed"),
            inArray(executionInputs.ref, [...turns.turnIds]),
          ),
        )
        .all()
      for (const row of rows)
        taken.push({
          taskId: turns.taskId,
          turnId: row.turnId,
          attemptId: row.attemptId,
          at: row.consumedAt,
        })
    }
    return taken
  })

const webhooksHere = (
  database: SqliteGatewayDatabaseService,
  personId: string,
  taskIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    if (taskIds.length === 0) return []
    const readable = yield* readableTasks(database, personId, taskIds)
    if (readable.size === 0) return []
    const rows = yield* database.db
      .select()
      .from(outerTaskWebhookSubscriptions)
      .where(
        inArray(outerTaskWebhookSubscriptions.taskId, [...readable.keys()]),
      )
      .all()
    return rows.map(
      (row): ComputerTaskWebhookStatus => ({
        taskId: row.taskId,
        trigger: row.triggerKey,
        sourceJson: row.sourceJson,
        status: taskWebhookStatusOf(row),
      }),
    )
  })

const spaceSetupsHere = (
  database: SqliteGatewayDatabaseService,
  personId: string,
  spaceIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const readable = new Set<string>()
    for (const spaceId of new Set(spaceIds))
      if (
        yield* personReadsSpaces(database, {
          contextIdentityId: personId,
          spaceIds: [spaceId],
        })
      )
        readable.add(spaceId)
    return readable.size === 0 ? [] : yield* vmSetupsHere(readable)
  })

export function answerComputerStatus(input: {
  readonly askingPersonId: string
  readonly request: ComputerStatusPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer asks only how things stand for its own person.",
      } satisfies ComputerStatusPeerReply
    const database = yield* SqliteGatewayDatabase
    const owner = yield* ownsThisComputer(input.askingPersonId)
    const reply: Types.Mutable<ComputerStatusAnswer> = {
      kind: "status",
      spaceSetups: owner
        ? yield* spaceSetupsHere(
            database,
            input.askingPersonId,
            input.request.spaceSetups,
          )
        : [],
      turns: yield* turnsTakenHere(
        database,
        input.askingPersonId,
        input.request.turns,
      ),
      webhooks: yield* webhooksHere(
        database,
        input.askingPersonId,
        input.request.webhooks,
      ),
    }
    if (owner && input.request.plugins) reply.plugins = yield* pluginsHere
    if (owner && input.request.places) reply.places = yield* placesHere
    return reply satisfies ComputerStatusPeerReply
  })
}

export function receiveComputerStatusChanged(input: {
  readonly askingPersonId: string
  readonly fromComputerId: string
  readonly notice: ComputerStatusChangedPeerNotice
}) {
  return Effect.gen(function* () {
    if (input.notice.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer tells only its own person's computers.",
      } as const
    const database = yield* SqliteGatewayDatabase
    yield* forgetUnanswered(input.fromComputerId)
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (Option.isSome(availability))
      yield* availability.value.heardBack(input.fromComputerId)
    if (input.notice.plugins)
      yield* announceComputerSetupChanged(input.askingPersonId)
    if (input.notice.places || input.notice.spaces.length > 0)
      yield* announceAnotherComputersPlacesChanged({
        computerId: input.fromComputerId,
        database,
      })
    for (const spaceId of input.notice.spaces)
      if (
        yield* personReadsSpaces(database, {
          contextIdentityId: input.askingPersonId,
          spaceIds: [spaceId],
        })
      )
        yield* announceSpacePlacesChanged(spaceId)
    for (const [taskId, spaceId] of yield* readableTasks(
      database,
      input.askingPersonId,
      input.notice.tasks,
    )) {
      yield* pullRecordsFirst(database, spaceId, [taskId])
      yield* announceTaskCommit(database, taskId)
    }
    return { kind: "noted" } as const
  })
}

export function answerSpaceVmRebuild(input: {
  readonly askingPersonId: string
  readonly request: SpaceVmRebuildPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer passes on only its own person's Rebuild.",
      } as const
    const database = yield* SqliteGatewayDatabase
    if (
      !(yield* personReadsSpaces(database, {
        contextIdentityId: input.askingPersonId,
        spaceIds: [input.request.spaceId],
      }))
    )
      return {
        kind: "refused",
        message: "This computer does not hold that Space for you.",
      } as const
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service))
      return {
        kind: "refused",
        message: "VM setup is not available on this computer.",
      } as const
    return yield* service.value
      .retry({
        spaceId: input.request.spaceId,
        placeId: input.request.placeId,
      })
      .pipe(
        Effect.as({ kind: "accepted" } as const),
        Effect.catch((error) =>
          Effect.succeed({ kind: "refused", message: error.message } as const),
        ),
      )
  })
}

export function answerSpaceVmSetupStatus(input: {
  readonly askingPersonId: string
  readonly request: SpaceVmSetupStatusPeerRequest
}) {
  return Effect.gen(function* () {
    if (input.request.person.contextIdentityId !== input.askingPersonId)
      return {
        kind: "refused",
        message: "A computer shows only its own person's VM setup.",
      } satisfies SpaceVmSetupStatusPeerReply
    const database = yield* SqliteGatewayDatabase
    if (
      !(yield* personReadsSpaces(database, {
        contextIdentityId: input.askingPersonId,
        spaceIds: [input.request.spaceId],
      }))
    )
      return {
        kind: "refused",
        message: "This computer does not hold that Space for you.",
      } satisfies SpaceVmSetupStatusPeerReply
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service))
      return {
        kind: "refused",
        message: "VM setup is not available on this computer.",
      } satisfies SpaceVmSetupStatusPeerReply
    return yield* service.value
      .status({
        spaceId: input.request.spaceId,
        placeId: input.request.placeId,
      })
      .pipe(
        Effect.map(
          (status): SpaceVmSetupStatusPeerReply => ({
            kind: "status",
            status,
          }),
        ),
        Effect.catch((error) =>
          Effect.succeed<SpaceVmSetupStatusPeerReply>({
            kind: "refused",
            message: error.message,
          }),
        ),
      )
  })
}
