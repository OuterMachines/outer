import { sqliteStateStoreLayer } from "@outer/gate-adapters/sqlite"
import type { RuntimeSecretStoreService } from "@outer/services/secret-store"
import { Effect, Layer, Schema } from "effect"
import { outerProductSchemaDeclaration } from "#outer/database/product-schema"
import {
  outerRepositoryLayer,
  outerRepositoryLayerWithSecretStore,
} from "#outer/database/repositories"
import { outerSubstrateLeaseLayer } from "#outer/database/substrate-lease"
import {
  composedGatewayModule,
  gatewayServiceStack,
} from "#outer/gateway/service-stack"
import { OUTER_DATABASE_MODULE_ID } from "#outer/gateway/constants"
import { initializeOuterRuntimeRoots } from "#outer/runtime/initialize-runtime-roots"

const OuterDatabaseOptionsSchema = Schema.Struct({
  path: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  substrateRoot: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
})

type OuterDatabaseOptions = Schema.Schema.Type<
  typeof OuterDatabaseOptionsSchema
>

type DatabaseLeaseOptions = {
  databasePath?: string
  location?: { substrateRoot: string }
}

export function outerDatabase(
  rawOptions: OuterDatabaseOptions = {},
  boundaries: {
    readonly secretStoreLayer?: Layer.Layer<RuntimeSecretStoreService>
  } = {},
) {
  const options = Schema.decodeUnknownSync(OuterDatabaseOptionsSchema)(
    rawOptions,
    { onExcessProperty: "error" },
  )
  const leaseOptions: DatabaseLeaseOptions = {}
  if (options.path !== undefined) leaseOptions.databasePath = options.path
  if (options.substrateRoot !== undefined) {
    leaseOptions.location = { substrateRoot: options.substrateRoot }
  }
  const named = {
    id: OUTER_DATABASE_MODULE_ID,
    displayName: "Outer SQLite Database",
    description: "Default local SQLite persistence module for Outer.",
  }
  return composedGatewayModule(
    {
      ...named,
      repositories: boundaries.secretStoreLayer
        ? outerRepositoryLayerWithSecretStore(boundaries.secretStoreLayer)
        : outerRepositoryLayer,
      runtime: {
        database: {
          ...named,
          driver: "sqlite",
          schema: {
            owner: "@outer/distro",
            dialect: "sqlite",
          },
          // The substrate lease is an ownership fence: it prevents stale Gateway
          // processes from writing after takeover or relocation.
          layer: sqliteStateStoreLayer(
            options.path === undefined ? {} : { path: options.path },
          ).pipe(Layer.provideMerge(outerSubstrateLeaseLayer(leaseOptions))),
          schemaDeclaration: outerProductSchemaDeclaration,
          seeds: [
            {
              id: "default-outer-installables",
              run: Effect.void,
            },
          ],
        },
      },
      lifecycle: {
        project: () => initializeOuterRuntimeRoots(),
      },
    },
    gatewayServiceStack(),
  )
}
