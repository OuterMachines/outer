import type {
  GatewayEventBusApi,
  RuntimeEventEnvelope,
} from "@outer/gate/contracts/event-bus"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { cachedTaskRow } from "#outer/task/persistence/task-row-cache"
import type { JournalReaderApi } from "#outer/journal/read"

type SpaceAudienceEvent = (audience: {
  readonly personId: string
  readonly spaceId: string
}) => RuntimeEventEnvelope

const publishToPeople = (input: {
  readonly bus: GatewayEventBusApi
  readonly personIds: ReadonlyArray<string>
  readonly spaceIds: ReadonlyArray<string>
  readonly event: SpaceAudienceEvent
}) =>
  Effect.gen(function* () {
    const publish = input.bus.publishTransient ?? input.bus.publish
    for (const personId of new Set(input.personIds))
      for (const spaceId of new Set(input.spaceIds)) {
        const event = yield* Effect.try(() =>
          input.event({ personId, spaceId }),
        )
        yield* publish(event)
      }
  })

export const publishToSpaceReaders = (input: {
  readonly reader: Pick<JournalReaderApi, "spaceReaders">
  readonly bus: GatewayEventBusApi
  readonly space: { readonly spaceId: string }
  readonly event: SpaceAudienceEvent
}) =>
  Effect.gen(function* () {
    const readers = yield* input.reader.spaceReaders(input.space.spaceId)
    yield* publishToPeople({
      bus: input.bus,
      personIds: readers.map((person) => person.contextIdentityId),
      spaceIds: [input.space.spaceId],
      event: input.event,
    })
  })

export const publishToTaskSpaceReaders = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly reader: Pick<JournalReaderApi, "spaceReaders">
  readonly bus: GatewayEventBusApi
  readonly taskId: string
  readonly event: SpaceAudienceEvent
}) =>
  Effect.gen(function* () {
    const held = yield* cachedTaskRow(input.database, input.taskId)
    if (held === undefined) return
    yield* publishToSpaceReaders({
      ...input,
      space: { spaceId: held.row.spaceId },
    })
  })

export const publishToSpaceViewer = (input: {
  readonly bus: GatewayEventBusApi
  readonly viewerContextIdentityId: string
  readonly spaceIds: ReadonlyArray<string>
  readonly event: SpaceAudienceEvent
}) =>
  publishToPeople({
    bus: input.bus,
    personIds: [input.viewerContextIdentityId],
    spaceIds: input.spaceIds,
    event: input.event,
  })
