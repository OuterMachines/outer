import {
  TaskInspectionEntrySchema,
  TaskInspectionHistorySchema,
} from "@outer/gate/contracts/task-inspection"
import { Effect, Schema } from "effect"
import type { InspectionInputSchema } from "#environment-driver/contracts"

export function readJournalInventory<E, R>(
  taskId: string,
  inspect: (
    input: typeof InspectionInputSchema.Type,
  ) => Effect.Effect<Schema.Json, E, R>,
) {
  return Effect.gen(function* () {
    const history = yield* inspect({
      taskId,
      view: "history",
      limit: 100,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(TaskInspectionHistorySchema)),
    )
    const entries = yield* Effect.forEach(
      history.items,
      (entry) =>
        entry.heldVersion !== undefined
          ? Effect.succeed({
              entry,
              value: null,
              valueRef: null,
              valueAvailable: false,
              content: [],
              truncated: false,
            })
          : inspect({ taskId, view: "entry", entryId: entry.entryId }).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(TaskInspectionEntrySchema),
              ),
              Effect.map((value) => ({
                entry: value.entry,
                value: value.value,
                valueRef: value.valueRef,
                valueAvailable: value.valueAvailable,
                content: value.content,
                truncated: value.truncated,
              })),
            ),
      { concurrency: 1 },
    )
    return {
      taskId,
      observedAt: history.observedAt,
      bounded:
        history.nextCursor !== null || entries.some((entry) => entry.truncated),
      entries,
    }
  })
}

type Inventory = Effect.Success<ReturnType<typeof readJournalInventory>>

export function compareJournalInventories(
  source: Inventory,
  receiver: Inventory,
  exact: boolean,
  collectible: ReadonlySet<string>,
) {
  const equal = Schema.toEquivalence(Schema.Json)
  const byId = new Map(
    receiver.entries.map((entry) => [entry.entry.entryId, entry]),
  )
  const sourceIds = new Set(source.entries.map((entry) => entry.entry.entryId))
  const isHeld = (entry: Inventory["entries"][number] | undefined) =>
    entry?.entry.heldVersion !== undefined
  const heldOn = (entry: Inventory["entries"][number]) => {
    const peer = byId.get(entry.entry.entryId)
    if (peer === undefined) return null
    if (isHeld(entry) && isHeld(peer)) return "both" as const
    if (isHeld(entry)) return "source" as const
    if (isHeld(peer)) return "receiver" as const
    return null
  }
  const received = source.entries
    .filter((entry) => byId.has(entry.entry.entryId))
    .map((entry) => entry.entry)
  const missing = source.entries
    .filter((entry) => !byId.has(entry.entry.entryId))
    .map((entry) => entry.entry)
  const held = source.entries.flatMap((entry) => {
    const side = heldOn(entry)
    if (side === null) return []
    const holder =
      side === "receiver" ? byId.get(entry.entry.entryId)?.entry : entry.entry
    return holder === undefined ? [] : [{ ...holder, heldOn: side }]
  })
  const different = source.entries
    .filter((entry) => {
      const peer = byId.get(entry.entry.entryId)
      return (
        peer !== undefined &&
        heldOn(entry) === null &&
        (!peer.valueAvailable || !equal(entry.value, peer.value))
      )
    })
    .map((entry) => entry.entry)
  const sourceUnavailable = source.entries
    .filter((entry) => !entry.valueAvailable && !isHeld(entry))
    .map((entry) => entry.entry)
  const content = source.entries
    .filter((entry) => heldOn(entry) === null)
    .flatMap((entry) =>
      entry.content.map((item) => {
        const peer = byId
          .get(entry.entry.entryId)
          ?.content.find((candidate) => candidate.digest === item.digest)
        return {
          entryId: entry.entry.entryId,
          kind: entry.entry.kind,
          digest: item.digest,
          sourceAvailable: item.available,
          ...(exact &&
          entry.entry.kind === "task.revised" &&
          entry.content[1]?.digest === item.digest &&
          peer !== undefined &&
          (!item.available || !peer.available) &&
          collectible.has(item.digest)
            ? { collected: true }
            : {}),
          received:
            (!exact || item.available) &&
            peer?.available === true &&
            equal(item.value, peer.value),
        }
      }),
    )
  const pendingContent = content.filter(
    (item) => !item.received && !item.collected,
  )
  const sameOrder =
    source.entries.length === receiver.entries.length &&
    source.entries.every(
      (item, index) =>
        item.entry.entryId === receiver.entries[index]?.entry.entryId,
    )
  const additional = receiver.entries
    .filter((entry) => !sourceIds.has(entry.entry.entryId))
    .map((entry) => entry.entry)
  return {
    status:
      source.entries.length > 0 &&
      !source.bounded &&
      !receiver.bounded &&
      missing.length === 0 &&
      different.length === 0 &&
      sourceUnavailable.length === 0 &&
      (!exact || (held.length === 0 && sameOrder)) &&
      pendingContent.length === 0
        ? "complete"
        : "incomplete",
    entries: {
      received,
      missing,
      different,
      held,
      sourceUnavailable,
      additional,
      ...(exact ? { sameOrder } : {}),
    },
    content: {
      received: content.filter((item) => item.received),
      missing: pendingContent,
      ...(exact ? { collected: content.filter((item) => item.collected) } : {}),
    },
    source,
    receiver,
    scope: "public_task_journal_and_retained_content",
  }
}
