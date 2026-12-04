import { Effect, Option } from "effect"
import type { PlaceProvisioningApi } from "#outer/execution-host/place-provisioning"
import type { WaitedHost } from "#outer/execution-host/host-wait-kinds"
import { standingPlaceWait } from "#outer/vm-setup/attached-places"
import { setupWaitFor } from "#outer/vm-setup/service"

type ExplainedPlaceWait = {
  readonly hosts: ReadonlyArray<WaitedHost>
  readonly cannotRun: string | null
}

const explainHost = (input: {
  readonly host: WaitedHost
  readonly spaceId: string
  readonly attemptId: string
  readonly localComputerId: string
  readonly provisioning: Option.Option<Pick<PlaceProvisioningApi, "entryOf">>
}) =>
  Effect.gen(function* () {
    const { host } = input
    if (host.state === "setup") {
      const wait = yield* setupWaitFor({
        spaceId: input.spaceId,
        placeId: host.placeId,
        attemptId: input.attemptId,
      })
      if (wait.kind === "failed")
        return { host: { ...host, note: wait.failure }, failure: wait.failure }
      const note =
        wait.kind === "waits" && wait.reason !== null
          ? wait.reason
          : host.computerId === input.localComputerId
            ? yield* standingPlaceWait({
                spaceId: input.spaceId,
                placeId: host.placeId,
              })
            : null
      return {
        host: note === null ? host : { ...host, note },
        failure: null,
      }
    }
    if (
      host.state !== "offline" ||
      host.computerId !== input.localComputerId ||
      Option.isNone(input.provisioning)
    )
      return { host, failure: null }
    const entry = yield* input.provisioning.value.entryOf(host.placeId)
    if (entry === undefined || entry.state === "ready")
      return { host, failure: null }
    const message =
      entry.message ?? `${host.placeId} could not be set up on this computer.`
    return entry.state === "failed"
      ? { host: { ...host, note: message }, failure: message }
      : {
          host: entry.message === undefined ? host : { ...host, note: message },
          failure: null,
        }
  })

export const explainPlaceWait = (input: {
  readonly hosts: ReadonlyArray<WaitedHost>
  readonly spaceId: string
  readonly attemptId: string
  readonly localComputerId: string
  readonly provisioning: Option.Option<Pick<PlaceProvisioningApi, "entryOf">>
}) =>
  Effect.forEach(input.hosts, (host) => explainHost({ ...input, host })).pipe(
    Effect.map(
      (explained): ExplainedPlaceWait => ({
        hosts: explained.map((each) => each.host),
        cannotRun:
          explained.length > 0 &&
          explained.every((each) => each.failure !== null)
            ? [...new Set(explained.map((each) => each.failure))].join(" ")
            : null,
      }),
    ),
  )
