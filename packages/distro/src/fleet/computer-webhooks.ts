import {
  type ComputerWebhookExposure,
  InfrastructureHostProvider,
} from "@outer/fleet-computer-provider"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"

const observedExposures = new WeakMap<
  object,
  Map<string, ComputerWebhookExposure>
>()

export function rememberObservedWebhooks(
  database: SqliteGatewayDatabaseService,
  computerId: string,
  exposure: ComputerWebhookExposure,
) {
  const held = observedExposures.get(database.db) ?? new Map()
  held.set(computerId, exposure)
  observedExposures.set(database.db, held)
}

export function observedWebhooks(
  database: SqliteGatewayDatabaseService,
  computerId: string,
) {
  return observedExposures.get(database.db)?.get(computerId)
}

export const computerWebhookHosts = (personId: string) =>
  Effect.gen(function* () {
    const provider = yield* Effect.serviceOption(InfrastructureHostProvider)
    if (Option.isNone(provider)) return []
    return yield* provider.value
      .listHosts({ labels: { "outer-person": personId } })
      .pipe(Effect.orElseSucceed(() => []))
  })

export const configureComputerWebhooks = (input: {
  readonly personId: string
  readonly computerId: string
  readonly enabled: boolean
  readonly requestId: string
}) =>
  Effect.gen(function* () {
    const provider = yield* Effect.serviceOption(InfrastructureHostProvider)
    if (
      Option.isNone(provider) ||
      provider.value.configureWebhooks === undefined
    )
      return undefined
    const hosts = yield* provider.value.listHosts({
      labels: { "outer-person": input.personId },
    })
    const host = hosts.find(
      (candidate) => candidate.labels["outer-computer"] === input.computerId,
    )
    if (host === undefined) return undefined
    const updated = yield* provider.value.configureWebhooks({
      hostId: host.hostId,
      enabled: input.enabled,
      requestId: input.requestId,
    })
    if (updated.webhooks !== undefined) {
      const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
      if (Option.isSome(database))
        rememberObservedWebhooks(
          database.value,
          input.computerId,
          updated.webhooks,
        )
    }
    return updated
  })
