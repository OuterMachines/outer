import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { personRef } from "@outer/gate/contracts/context-identity"
import { HandleReleaseOnSchema } from "@outer/gate/contracts/handles"
import { LEAD_WRITE_SCHEMA } from "@outer/gate/contracts/lead"
import type { TaskView } from "@outer/gate/contracts/task"
import { Clock, Effect, Schema } from "effect"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"

type Owner = Pick<TaskView, "identity" | "taskId">
const keyOf = (task: Owner) => `task/${task.taskId}/place-handles`
const text = Schema.NonEmptyString
const PlaceBinding = Schema.Struct({
  serverId: text,
  handleId: text,
  placeId: PlaceIdSchema,
  computerId: ComputerIdSchema,
  vm: Schema.NullOr(text),
  argument: text,
  list: Schema.NullOr(text),
  wake: Schema.NullOr(text),
  mode: Schema.NullOr(text),
  releaseOn: HandleReleaseOnSchema,
  ended: Schema.Boolean,
})
type PlaceBinding = typeof PlaceBinding.Type
const directorySchema = "outer.task-place-handles.v1"
const decodeDirectory = Schema.decodeUnknownEffect(
  Schema.Struct({
    schema: Schema.Literal(directorySchema),
    taskId: text,
    spaceId: text,
    bindings: Schema.Array(PlaceBinding),
  }),
)

const sameId = (left: PlaceBinding, right: PlaceBinding) =>
  left.serverId === right.serverId && left.handleId === right.handleId

const recentClosures = 128

export const placeHandleRoutes = Effect.gen(function* () {
  const clients = yield* LeadClients
  const signer = yield* LeadSigner
  const read = (task: Owner) =>
    Effect.gen(function* () {
      const key = keyOf(task)
      const owner = personRef(task.identity.personId)
      const client = clients.of(owner)
      const result = yield* client.read({ keys: [key] })
      const entry =
        result.outcome === "read"
          ? result.objects.find((item) => item.key === key)
          : undefined
      if (!entry)
        return yield* Effect.fail(
          new Error("The lead could not confirm this Task's Place sessions."),
        )
      const base = { key, owner, client, expected: entry.version }
      if (entry.value === null && entry.version === null)
        return { ...base, bindings: [] }
      const directory = yield* decodeDirectory(entry.value)
      if (
        directory.taskId !== task.taskId ||
        directory.spaceId !== task.identity.spaceId
      )
        return yield* Effect.fail(
          new Error("The Place sessions belong to another Task."),
        )
      return { ...base, bindings: directory.bindings }
    })
  const record = (task: Owner, next: PlaceBinding) =>
    Effect.gen(function* () {
      const author = yield* clients.computer
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const { key, owner, client, expected, bindings } = yield* read(task)
        const known = bindings.find((item) => sameId(next, item))
        if (known) {
          if (
            known.computerId !== next.computerId ||
            known.placeId !== next.placeId ||
            known.vm !== next.vm ||
            known.argument !== next.argument
          )
            return false
          if (known.ended || !next.ended) return known.ended === next.ended
        }
        const live = bindings.filter(
          (item) => !item.ended && !sameId(next, item),
        )
        const closed = bindings
          .filter((item) => item.ended)
          .slice(-(recentClosures - (next.ended ? 1 : 0)))
        const write = yield* signer.write({
          schema: LEAD_WRITE_SCHEMA,
          author,
          owner,
          key,
          expected,
          content: [],
          value: {
            schema: directorySchema,
            taskId: task.taskId,
            spaceId: task.identity.spaceId,
            bindings: [...live, ...closed, next],
          },
          writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        if ((yield* client.write({ write })).outcome === "written") return true
      }
      return yield* Effect.fail(
        new Error("The lead could not confirm the updated Place sessions."),
      )
    })
  return {
    read: (task: Owner) =>
      read(task).pipe(Effect.map((result) => result.bindings)),
    record,
  }
})
