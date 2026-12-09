import {
  offeredFor,
  type OfferedPlaces,
} from "@outer/gate/contracts/space-places"
import { Effect, Option } from "effect"
import {
  hostWaitStatement,
  type WaitedHost,
} from "#outer/execution-host/host-wait-kinds"
import type { TaskPlaceAuthorityApi } from "#outer/execution-host/task-place"

const noneOffered: OfferedPlaces = new Map()

export function describeHostWait(input: {
  readonly hosts: ReadonlyArray<WaitedHost>
  readonly localComputerId: string
  readonly places: Option.Option<
    Pick<TaskPlaceAuthorityApi, "declarations" | "computers">
  >
}) {
  return Effect.gen(function* () {
    const known = Option.isNone(input.places)
      ? { offered: noneOffered, computers: [] }
      : yield* Effect.all({
          offered: input.places.value.declarations,
          computers: input.places.value.computers,
        }).pipe(
          Effect.orElseSucceed(() => ({
            offered: noneOffered,
            computers: [],
          })),
        )
    const computers = new Map(
      known.computers.map((computer) => [computer.computerId, computer.name]),
    )
    return hostWaitStatement({
      localComputerId: input.localComputerId,
      hosts: input.hosts.map((host) => {
        const offered = offeredFor(known.offered, {
          placeId: host.placeId,
          host: { computerId: host.computerId },
        })
        return {
          ...host,
          environmentName: offered?.displayName ?? host.placeId,
          computerName:
            computers.get(host.computerId) ??
            offered?.hostName ??
            host.computerId,
        }
      }),
    })
  })
}
