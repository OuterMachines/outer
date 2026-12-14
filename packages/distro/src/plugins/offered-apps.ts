import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ProductPluginLifecycleProjection } from "@outer/gate/contracts/product-plugin-lifecycle"
import { Effect, Option } from "effect"

export type OfferedApp = ProductPluginLifecycleProjection & {
  readonly accountKinds: ReadonlyArray<{
    readonly id: string
    readonly label: string
  }>
  readonly setUpBy: OfferedAppSetUp | undefined
}

export type OfferedAppSetUp = {
  readonly connects: boolean
  readonly links: boolean
  readonly account: string | undefined
}

type OfferedApps = (
  personId: string,
  space?: string,
) => Effect.Effect<ReadonlyArray<OfferedApp>, Error>

const offered = new WeakMap<object, OfferedApps>()

export function offerApps(read: OfferedApps) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    offered.set(db, read)
  })
}

export function offeredApps() {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    return Option.fromNullishOr(offered.get(db))
  })
}
