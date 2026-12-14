import type { ServedPortPeerRequest } from "@outer/gate/contracts/served-port-peer"
import type {
  ServedPortRef,
  ServedPortView,
} from "@outer/gate/contracts/served-port"
import { Effect, Option } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { TaskPlaces } from "#outer/execution-host/task-places"
import { NetworkOptions } from "#outer/network-options/service"
import { servedPortKey } from "#outer/network-options/served-ports"
import { TaskQueryService } from "#outer/task/queries/service"
export const closed = (web: boolean, reason: string): ServedPortView => ({
  state: "closed",
  web,
  listens: "",
  url: null,
  address: null,
  reason,
})

export const closedReason = (ref: ServedPortRef) =>
  `Port ${String(ref.port)} is closed: the Task closed it, or its place session in ${ref.placeId} ended.`

export const answerServedPort = (
  personId: string,
  request: ServedPortPeerRequest,
) =>
  Effect.gen(function* () {
    const ref = request.ref
    const task = yield* (yield* TaskQueryService)
      .getTask(ref.taskId)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (
      Option.isNone(task) ||
      task.value.identity.personId !== personId ||
      request.person.contextIdentityId !== personId
    )
      return closed(false, "No port of this Task is open for you.")
    if (task.value.settlement?.lifecycle === "terminal")
      return closed(false, closedReason(ref))
    const places = yield* Effect.serviceOption(TaskPlaces)
    const state = Option.isNone(places)
      ? null
      : yield* places.value.servedPort(ref)
    const here = yield* (yield* LocalComputerIdentity)
      .named()
      .pipe(
        Effect.orElseSucceed(() => ({ computerId: "", name: "This computer" })),
      )
    if (state === null)
      return closed(
        false,
        `${closedReason(ref)} It was served by ${here.name}.`,
      )
    const networkOptions = yield* Effect.serviceOption(NetworkOptions)
    const reach = Option.isNone(networkOptions)
      ? ({
          kind: "none",
          reason: `${here.name} serves no network addresses for a Task's ports.`,
        } as const)
      : yield* networkOptions.value.servedPorts.reachElsewhere({
          key: servedPortKey({ ...ref, placeId: state.placeId ?? ref.placeId }),
          personId,
          via: request.via,
        })
    return (
      reach.kind === "none"
        ? {
            state: "open",
            web: state.web,
            listens: "",
            url: null,
            address: null,
            reason: `${here.name} serves this port, but it cannot be opened from here: ${reach.reason}`,
          }
        : {
            state: "open",
            web: state.web,
            listens:
              reach.kind === "url"
                ? new URL(reach.url).host
                : `${reach.host}:${String(reach.port)}`,
            url: reach.kind === "url" ? reach.url : null,
            address:
              reach.kind === "address"
                ? { host: reach.host, port: reach.port }
                : null,
            reason: null,
          }
    ) satisfies ServedPortView
  })
