import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import {
  RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
  RECORDS_CHANGED_COMPUTERS_SUBJECT,
  RECORDS_CHANGED_MOST_SUBJECTS,
  RECORDS_CHANGED_SPACE_FOLDER_SUBJECT_PREFIX,
  RECORDS_CHANGED_SPACES_SUBJECT,
  RUNTIME_EVENT_RECORDS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, PubSub } from "effect"
import { JournalReader } from "#outer/journal/read"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { LeadConnections } from "#outer/lead/lead-connections"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  publishRecordsChanges,
  type RecordsChange,
  recordsChangedHubOf,
} from "#outer/journal/records-admitted"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"
import { FOLDER_HANDLE_SUBJECT_PREFIX } from "#outer/folders/folder-entry"

const RECORDS_CHANGED_SPACING_MILLIS = 200

type Gathered = {
  readonly subjects: Set<string>
  more: boolean
}

const gather = (
  into: Map<string, Gathered>,
  id: string,
  subject: string | undefined,
) => {
  if (subject === undefined) return
  const held = into.get(id) ?? { subjects: new Set<string>(), more: false }
  into.set(id, held)
  if (held.subjects.has(subject)) return
  if (held.subjects.size >= RECORDS_CHANGED_MOST_SUBJECTS) held.more = true
  else held.subjects.add(subject)
}

export const startRecordsChangedAnnouncements = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const bus = yield* GatewayEventBus
  const reader = yield* JournalReader
  const pairings = yield* OuterComputerPairingRepository
  const hub = yield* recordsChangedHubOf(database)
  const records = yield* PubSub.subscribe(hub)
  const connections = yield* Effect.serviceOption(LeadConnections)
  if (Option.isSome(connections))
    yield* PubSub.take(yield* connections.value.standings).pipe(
      Effect.flatMap((change) =>
        publishRecordsChanges(database, [
          change.owner.kind === "context_identity"
            ? {
                scope: "person",
                id: change.owner.contextIdentityId,
                subject: RECORDS_CHANGED_COMPUTERS_SUBJECT,
              }
            : { scope: "computers" },
        ]),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
  const announce = (changes: ReadonlyArray<RecordsChange>) =>
    Effect.gen(function* () {
      const people = new Map<string, Gathered>()
      const spaces = new Map<string, Gathered>()
      for (const change of changes) {
        if (change.scope === "computers") {
          for (const pair of yield* pairings.listPairedComputers({}))
            gather(people, pair.personId, RECORDS_CHANGED_COMPUTERS_SUBJECT)
          continue
        }
        gather(
          change.scope === "person" ? people : spaces,
          change.id,
          change.subject,
        )
      }
      for (const [spaceId, held] of spaces) {
        const folders =
          held.more ||
          [...held.subjects].some(
            (subject) =>
              subject.startsWith(RECORDS_CHANGED_SPACE_FOLDER_SUBJECT_PREFIX) ||
              subject.startsWith("folder:") ||
              subject.startsWith(FOLDER_HANDLE_SUBJECT_PREFIX),
          )
        for (const person of yield* reader.spaceReaders(spaceId)) {
          gather(
            people,
            person.contextIdentityId,
            RECORDS_CHANGED_SPACES_SUBJECT,
          )
          if (folders)
            gather(
              people,
              person.contextIdentityId,
              RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
            )
        }
      }
      const publish = bus.publishTransient ?? bus.publish
      for (const [personId, held] of people)
        yield* publish(
          createRuntimeEvent({
            personId,
            type: RUNTIME_EVENT_RECORDS_CHANGED,
            source: "records",
            properties: {
              scope: "person",
              subjects: [...held.subjects],
              more: held.more,
            },
          }),
        )
      for (const [spaceId, held] of spaces)
        yield* publishToSpaceReaders({
          reader,
          bus,
          space: { spaceId },
          event: ({ personId }) =>
            createRuntimeEvent({
              personId,
              type: RUNTIME_EVENT_RECORDS_CHANGED,
              source: "records",
              spaceId,
              properties: {
                scope: "space",
                spaceId,
                subjects: [...held.subjects],
                more: held.more,
              },
            }),
        })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "Records this computer admitted were not announced to the app; it reads them on its next read.",
          cause,
        ),
      ),
    )
  let announcedAt = Number.NEGATIVE_INFINITY
  yield* Effect.gen(function* () {
    const first = yield* PubSub.take(records)
    const wait =
      RECORDS_CHANGED_SPACING_MILLIS -
      ((yield* Clock.currentTimeMillis) - announcedAt)
    if (wait > 0)
      yield* Effect.sleep(Math.min(wait, RECORDS_CHANGED_SPACING_MILLIS))
    const rest = yield* PubSub.takeUpTo(
      records,
      yield* PubSub.remaining(records),
    )
    announcedAt = yield* Clock.currentTimeMillis
    yield* announce([...first, ...rest.flat()])
  }).pipe(Effect.forever, Effect.forkScoped)
})
