import { Data, Effect, Schema } from "effect"
import {
  FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST,
  type FleetVirtualEndpointProductionRoute,
} from "@outer/gate/contracts/fleet-app-route"

const PUBLIC_APP_PATH_PREFIX = "/gateway/v1/apps"
const OPEN_API_METHODS = new Set(["get", "post", "patch"])

const OpenApiOperationSchema = Schema.Struct({
  operationId: Schema.optional(Schema.NonEmptyString),
})
const OpenApiDocumentSchema = Schema.Struct({
  paths: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Unknown),
  ),
})

export type FleetVirtualEndpointServedRoute = {
  readonly id: string
  readonly method: string
  readonly path: string
}

type FleetVirtualEndpointOpenApiOperation = {
  readonly operationId: string
  readonly method: FleetVirtualEndpointProductionRoute["method"]
  readonly pathTemplate: string
}

export class FleetVirtualEndpointRouteCompositionError extends Data.TaggedError(
  "FleetVirtualEndpointRouteCompositionError",
)<{
  readonly code:
    | "invalid_openapi"
    | "undocumented_operation"
    | "unmanifested_openapi_operation"
    | "openapi_route_drift"
    | "route_not_served"
    | "unmanifested_served_route"
    | "unscoped_route"
  readonly detail: string
}> {}

const operationKey = (operation: FleetVirtualEndpointOpenApiOperation) =>
  `${operation.operationId} ${operation.method} ${operation.pathTemplate}`

const byOperationId = (
  left: FleetVirtualEndpointOpenApiOperation,
  right: FleetVirtualEndpointOpenApiOperation,
) => (left.operationId < right.operationId ? -1 : 1)

/** Every public paired-app HTTP operation the OpenAPI document publishes. */
function publicAppOpenApiOperations(openApi: unknown) {
  return Effect.gen(function* () {
    const document = yield* Schema.decodeUnknownEffect(OpenApiDocumentSchema)(
      openApi,
    ).pipe(
      Effect.mapError(
        (error) =>
          new FleetVirtualEndpointRouteCompositionError({
            code: "invalid_openapi",
            detail: String(error),
          }),
      ),
    )
    const operations: Array<FleetVirtualEndpointOpenApiOperation> = []
    for (const [pathTemplate, item] of Object.entries(document.paths)) {
      if (!pathTemplate.startsWith(PUBLIC_APP_PATH_PREFIX)) continue
      for (const [method, operation] of Object.entries(item)) {
        if (!OPEN_API_METHODS.has(method)) continue
        const decoded = yield* Schema.decodeUnknownEffect(
          OpenApiOperationSchema,
        )(operation).pipe(
          Effect.mapError(
            (error) =>
              new FleetVirtualEndpointRouteCompositionError({
                code: "invalid_openapi",
                detail: `${method.toUpperCase()} ${pathTemplate}: ${String(error)}`,
              }),
          ),
        )
        if (decoded.operationId === undefined)
          return yield* new FleetVirtualEndpointRouteCompositionError({
            code: "undocumented_operation",
            detail: `${method.toUpperCase()} ${pathTemplate} lacks an operationId`,
          })
        operations.push({
          operationId: decoded.operationId,
          method: yield* Schema.decodeUnknownEffect(
            Schema.Literals(["GET", "POST", "PATCH"]),
          )(method.toUpperCase()).pipe(Effect.orDie),
          pathTemplate,
        })
      }
    }
    return operations.sort(byOperationId)
  })
}

export function validateFleetVirtualEndpointRouteComposition(input: {
  readonly manifest?: typeof FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST
  readonly openApi: unknown
  readonly served: Iterable<FleetVirtualEndpointServedRoute>
  readonly scoped: Iterable<string>
}) {
  return Effect.gen(function* () {
    const manifest = input.manifest ?? FLEET_VIRTUAL_ENDPOINT_ROUTE_MANIFEST
    const documented = manifest.productionRoutes
      .filter(({ documentedInOpenApi }) => documentedInOpenApi)
      .map(({ operationId, method, pathTemplate }) => ({
        operationId,
        method,
        pathTemplate,
      }))
      .sort(byOperationId)
    const published = yield* publicAppOpenApiOperations(input.openApi)
    const documentedKeys = new Set(documented.map(operationKey))
    const publishedKeys = new Set(published.map(operationKey))
    const unmanifested = published.filter(
      (operation) => !documentedKeys.has(operationKey(operation)),
    )
    if (unmanifested.length > 0)
      return yield* new FleetVirtualEndpointRouteCompositionError({
        code: "unmanifested_openapi_operation",
        detail: unmanifested.map(operationKey).join(", "),
      })
    const unpublished = documented.filter(
      (operation) => !publishedKeys.has(operationKey(operation)),
    )
    if (unpublished.length > 0)
      return yield* new FleetVirtualEndpointRouteCompositionError({
        code: "openapi_route_drift",
        detail: unpublished.map(operationKey).join(", "),
      })
    const servedKey = (route: FleetVirtualEndpointServedRoute) =>
      `${route.id} ${route.method.toUpperCase()} ${route.path}`
    const served = [...input.served]
    const servedKeys = new Set(served.map(servedKey))
    const manifestKeys = new Set(
      manifest.productionRoutes.map(({ operationId, method, pathTemplate }) =>
        servedKey({ id: operationId, method, path: pathTemplate }),
      ),
    )
    const notServed = [...manifestKeys].filter((key) => !servedKeys.has(key))
    if (notServed.length > 0)
      return yield* new FleetVirtualEndpointRouteCompositionError({
        code: "route_not_served",
        detail: notServed.sort().join(", "),
      })
    const servedOutsideManifest = served
      .filter(
        (route) =>
          (route.path === PUBLIC_APP_PATH_PREFIX ||
            route.path.startsWith(`${PUBLIC_APP_PATH_PREFIX}/`)) &&
          !manifestKeys.has(servedKey(route)),
      )
      .map(servedKey)
    if (servedOutsideManifest.length > 0)
      return yield* new FleetVirtualEndpointRouteCompositionError({
        code: "unmanifested_served_route",
        detail: servedOutsideManifest.sort().join(", "),
      })
    const scoped = new Set(input.scoped)
    const unscoped = manifest.productionRoutes
      .map(({ operationId }) => operationId)
      .filter((operationId) => !scoped.has(operationId))
    if (unscoped.length > 0)
      return yield* new FleetVirtualEndpointRouteCompositionError({
        code: "unscoped_route",
        detail: unscoped.sort().join(", "),
      })
    return {
      routeCount: manifest.productionRoutes.length,
      documentedCount: documented.length,
      servedCount: served.length,
    } as const
  })
}
