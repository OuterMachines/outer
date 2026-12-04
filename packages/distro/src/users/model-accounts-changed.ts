import { Effect } from "effect"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import {
  HostSourceEvents,
  MODEL_CONNECTED_SOURCE,
} from "#outer/ingress/host-sources"
import { queueOrRefreshUserRuntime } from "#outer/runtime/refresh-queue"
import { invalidateModelProviderRuntimeCache } from "#outer/runtime/services/model-provider-runtime"
import { OuterRuntimeProviderAvailabilityRepository } from "#outer/spaces/provider-state-repository"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import { spaceStartupConditionsChanged } from "#outer/spaces/space-startup"
import { OuterUsersRepository } from "#outer/users/repository"

const MODEL_ACCOUNT_AREAS = ["capabilities"] as const

export function modelAccountVersions(personId: string) {
  return Effect.gen(function* () {
    const accounts =
      yield* (yield* OuterUsersRepository).listProviderAuthAccounts(personId)
    return accounts.map(
      (account) =>
        `${account.connectionId}:${account.providerId}:${account.reconnectRequired}:${account.label ?? ""}:${account.updatedAt}`,
    )
  })
}

export function refreshModelAccountRuntime(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    yield* invalidateModelProviderRuntimeCache({ personId: input.personId })
    yield* (yield* OuterRuntimeProviderAvailabilityRepository).clearProviderAvailabilityForPerson(
      { personId: input.personId },
    )
    yield* queueOrRefreshUserRuntime(input)
  })
}

const unmoved = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
  after.length === before.length &&
  after.every((version) => before.includes(version))

export function modelAccountsMoved(input: {
  readonly personId: string
  readonly reason: string
}) {
  return Effect.gen(function* () {
    yield* refreshModelAccountRuntime(input)
    yield* publishSpaceProjectionChange({
      personId: input.personId,
      source: "plugin-accounts",
      scope: "user",
      projection: "account",
      areas: MODEL_ACCOUNT_AREAS,
      reason: input.reason,
    })
    yield* wakeWaitingAttempts(["model"])
    yield* spaceStartupConditionsChanged(input.personId)
  })
}

export function modelAccountsChanged(input: {
  readonly personId: string
  readonly before: ReadonlyArray<string>
  readonly reason: string
}) {
  return Effect.gen(function* () {
    const users = yield* OuterUsersRepository
    if (unmoved(input.before, yield* modelAccountVersions(input.personId)))
      return
    const held = new Set(input.before.map((version) => version.split(":")[0]))
    const hostEvents = yield* HostSourceEvents
    for (const account of yield* users.listProviderAuthAccounts(
      input.personId,
    )) {
      if (held.has(account.connectionId)) continue
      const happening = `${account.connectionId}:${account.updatedAt}`
      yield* hostEvents
        .publish({
          source: MODEL_CONNECTED_SOURCE,
          personId: input.personId,
          happening,
          subject: account.providerId,
          payload: Effect.succeed({
            connection: happening,
            providerId: account.providerId,
            first: held.size === 0,
          }),
        })
        .pipe(Effect.orDie)
    }
    yield* modelAccountsMoved(input)
  })
}
