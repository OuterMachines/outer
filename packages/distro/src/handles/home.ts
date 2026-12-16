import { personRef } from "@outer/gate/contracts/context-identity"
import { LEAD_WRITE_SCHEMA } from "@outer/gate/contracts/lead"
import type { TaskView } from "@outer/gate/contracts/task"
import { Clock, Effect, Schema } from "effect"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"

type RoutingTask = Pick<TaskView, "identity" | "origin" | "taskId">
const homeKey = (taskId: string) => "task/" + taskId + "/gateway-handles"
const Home = Schema.Struct({
  schema: Schema.Literal("outer.gateway-handle-host.v1"),
  taskId: Schema.NonEmptyString,
  spaceId: Schema.NonEmptyString,
  hostComputerId: Schema.NonEmptyString,
})

export function handleHome(task: RoutingTask) {
  return Effect.gen(function* () {
    const metadata = task.origin.metadata
    if (
      typeof metadata?.childGatewayComputerId === "string" &&
      typeof metadata.childGatewayHandleDigest === "string"
    )
      return metadata.childGatewayComputerId
    const client = (yield* LeadClients).of(personRef(task.identity.personId))
    const read = yield* client.read({ keys: [homeKey(task.taskId)] })
    if (read.outcome !== "read")
      return yield* Effect.fail(
        new Error("Could not confirm the original Gateway for these handles."),
      )
    const record = read.objects.find(
      (item) => item.key === homeKey(task.taskId),
    )
    if (!record)
      return yield* Effect.fail(
        new Error("The lead omitted the Gateway handle host."),
      )
    if (record.version === null && record.value === null) return undefined
    const home = yield* Schema.decodeUnknownEffect(Home)(record.value)
    if (home.spaceId !== task.identity.spaceId || home.taskId !== task.taskId)
      return yield* Effect.fail(
        new Error("The Gateway handle binding is for a different Task."),
      )
    return home.hostComputerId
  }).pipe(
    Effect.mapError(
      () =>
        new Error(
          "Reconnect to the lead to confirm this Task’s Gateway handles.",
        ),
    ),
  )
}

export function bindHandleHome(task: RoutingTask) {
  return Effect.gen(function* () {
    const clients = yield* LeadClients
    const here = yield* clients.computer
    const home = yield* handleHome(task)
    if (home !== undefined) return home
    const owner = personRef(task.identity.personId)
    const signer = yield* LeadSigner
    const write = yield* signer.write({
      schema: LEAD_WRITE_SCHEMA,
      author: here,
      owner,
      key: homeKey(task.taskId),
      expected: null,
      content: [],
      value: {
        schema: "outer.gateway-handle-host.v1",
        taskId: task.taskId,
        spaceId: task.identity.spaceId,
        hostComputerId: here,
      },
      writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    const response = yield* clients.of(owner).write({ write })
    if (response.outcome === "written") return here
    const recorded = yield* handleHome(task)
    if (!recorded)
      return yield* Effect.fail(
        new Error("The lead did not accept the Gateway handle host."),
      )
    return recorded
  }).pipe(
    Effect.mapError(
      () =>
        new Error(
          "The Task's original Gateway could not be confirmed. Reconnect and try again.",
        ),
    ),
  )
}
