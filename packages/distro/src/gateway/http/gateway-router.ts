import {
  GATEWAY_API_OPERATIONS,
  type GatewayApiOperationContract,
} from "@outer/gate/contracts/gateway-api-operations"
import {
  GATEWAY_NON_API_ROUTES,
  type GatewayNonApiRoute,
} from "@outer/gate/contracts/gateway-non-api-routes"
import type {
  GatewayRouteHandler,
  GatewayRouteParams,
} from "#outer/gateway/http/routes/context"

type GatewayRouteSegment =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "parameter"; readonly name: string }

export type GatewayRouteTarget =
  | {
      readonly kind: "operation"
      readonly operation: GatewayApiOperationContract
    }
  | { readonly kind: "non_api"; readonly route: GatewayNonApiRoute }

type GatewayCompiledRoute = {
  readonly method: string
  readonly path: string
  readonly segments: ReadonlyArray<GatewayRouteSegment>
  readonly target: GatewayRouteTarget
  readonly handler: GatewayRouteHandler
}

export type GatewayRouteMatch = {
  readonly target: GatewayRouteTarget
  readonly handler: GatewayRouteHandler
  readonly params: GatewayRouteParams
}

export type GatewayRouter = {
  readonly routes: ReadonlyArray<GatewayCompiledRoute>
  readonly issues: ReadonlyArray<string>
  readonly match: (
    method: string,
    pathname: string,
  ) => GatewayRouteMatch | undefined
  readonly allowedMethods: (pathname: string) => ReadonlyArray<string>
}

type GatewayHandlerModule = Readonly<
  Partial<Record<string, GatewayRouteHandler>>
>

const PARAMETER_SEGMENT = /^\{([A-Za-z][A-Za-z0-9]*)\}$/u

function segmentsOf(path: string): ReadonlyArray<GatewayRouteSegment> {
  return path.split("/").map((segment) => {
    const parameter = PARAMETER_SEGMENT.exec(segment)?.[1]
    return parameter === undefined
      ? { kind: "literal", value: segment }
      : { kind: "parameter", name: parameter }
  })
}

function segmentOrder(left: GatewayRouteSegment, right: GatewayRouteSegment) {
  if (left.kind === right.kind) return 0
  return left.kind === "literal" ? -1 : 1
}

function routeOrder(left: GatewayCompiledRoute, right: GatewayCompiledRoute) {
  for (let index = 0; index < left.segments.length; index += 1) {
    const leftSegment = left.segments[index]
    const rightSegment = right.segments[index]
    if (leftSegment === undefined || rightSegment === undefined) break
    const order = segmentOrder(leftSegment, rightSegment)
    if (order !== 0) return order
  }
  return 0
}

function segmentsOverlap(
  left: ReadonlyArray<GatewayRouteSegment>,
  right: ReadonlyArray<GatewayRouteSegment>,
) {
  return (
    left.length === right.length &&
    left.every((segment, index) => {
      const other = right[index]
      return (
        other === undefined ||
        segment.kind === "parameter" ||
        other.kind === "parameter" ||
        segment.value === other.value
      )
    })
  )
}

function segmentsNarrower(
  narrow: ReadonlyArray<GatewayRouteSegment>,
  wide: ReadonlyArray<GatewayRouteSegment>,
) {
  return narrow.every((segment, index) => {
    const other = wide[index]
    return (
      other !== undefined &&
      (other.kind === "parameter" ||
        (segment.kind === "literal" && segment.value === other.value))
    )
  })
}

function targetName(target: GatewayRouteTarget) {
  return target.kind === "operation"
    ? `operation ${target.operation.operationId}`
    : `non-API route ${target.route.id}`
}

function handlerIssues(input: {
  readonly kind: string
  readonly modules: ReadonlyArray<GatewayHandlerModule>
  readonly known: ReadonlySet<string>
}) {
  const issues: Array<string> = []
  const handlers = new Map<string, GatewayRouteHandler>()
  for (const module of input.modules) {
    for (const [id, handler] of Object.entries(module)) {
      if (handler === undefined) continue
      if (handlers.has(id))
        issues.push(`${input.kind} ${id} has more than one handler`)
      if (!input.known.has(id))
        issues.push(`${input.kind} handler ${id} names no ${input.kind}`)
      handlers.set(id, handler)
    }
  }
  return { handlers, issues }
}

function matchSegments(
  route: GatewayCompiledRoute,
  segments: ReadonlyArray<string>,
): GatewayRouteParams | undefined {
  if (route.segments.length !== segments.length) return undefined
  const params: Record<string, string> = {}
  for (let index = 0; index < segments.length; index += 1) {
    const expected = route.segments[index]
    const actual = segments[index]
    if (expected === undefined || actual === undefined) return undefined
    if (expected.kind === "literal") {
      if (expected.value !== actual) return undefined
      continue
    }
    if (actual.length === 0) return undefined
    params[expected.name] = actual
  }
  return params
}

export function makeGatewayRouter(input: {
  readonly operationHandlers: ReadonlyArray<GatewayHandlerModule>
  readonly nonApiHandlers: ReadonlyArray<GatewayHandlerModule>
  readonly operations?: ReadonlyArray<GatewayApiOperationContract>
  readonly nonApiRoutes?: ReadonlyArray<GatewayNonApiRoute>
}): GatewayRouter {
  const operations = input.operations ?? GATEWAY_API_OPERATIONS
  const nonApiRoutes = input.nonApiRoutes ?? GATEWAY_NON_API_ROUTES
  const operationHandlers = handlerIssues({
    kind: "operation",
    modules: input.operationHandlers,
    known: new Set(operations.map((operation) => operation.operationId)),
  })
  const nonApiHandlers = handlerIssues({
    kind: "non-API route",
    modules: input.nonApiHandlers,
    known: new Set(nonApiRoutes.map((route) => route.id)),
  })
  const issues = [...operationHandlers.issues, ...nonApiHandlers.issues]
  const routes: Array<GatewayCompiledRoute> = []
  for (const operation of operations) {
    const handler = operationHandlers.handlers.get(operation.operationId)
    if (handler === undefined) {
      issues.push(`operation ${operation.operationId} has no handler`)
      continue
    }
    routes.push({
      method: operation.method,
      path: operation.path,
      segments: segmentsOf(operation.path),
      target: { kind: "operation", operation },
      handler,
    })
  }
  const nonApiIds = new Set<string>()
  for (const route of nonApiRoutes) {
    if (nonApiIds.has(route.id))
      issues.push(`non-API route ${route.id} is declared twice`)
    nonApiIds.add(route.id)
    if (route.path.startsWith("/gateway/v1/internal/"))
      issues.push(
        `non-API route ${route.id} sits in the person-facing API namespace /gateway/v1/internal/`,
      )
    const handler = nonApiHandlers.handlers.get(route.id)
    if (handler === undefined) {
      issues.push(`non-API route ${route.id} has no handler`)
      continue
    }
    routes.push({
      method: route.method,
      path: route.path,
      segments: segmentsOf(route.path),
      target: { kind: "non_api", route },
      handler,
    })
  }
  for (let left = 0; left < routes.length; left += 1) {
    for (let right = left + 1; right < routes.length; right += 1) {
      const one = routes[left]
      const other = routes[right]
      if (
        one === undefined ||
        other === undefined ||
        one.method !== other.method ||
        !segmentsOverlap(one.segments, other.segments)
      )
        continue
      const oneNarrower = segmentsNarrower(one.segments, other.segments)
      const otherNarrower = segmentsNarrower(other.segments, one.segments)
      if (oneNarrower === otherNarrower)
        issues.push(
          `${targetName(one.target)} and ${targetName(other.target)} both answer ${one.method} ${one.path}`,
        )
    }
  }
  const routesByLength = new Map<string, Array<GatewayCompiledRoute>>()
  for (const route of routes) {
    const key = `${route.method} ${route.segments.length}`
    const bucket = routesByLength.get(key) ?? []
    bucket.push(route)
    routesByLength.set(key, bucket)
  }
  for (const bucket of routesByLength.values()) bucket.sort(routeOrder)
  const methods = [...new Set(routes.map((route) => route.method))].sort()
  const match = (
    method: string,
    pathname: string,
  ): GatewayRouteMatch | undefined => {
    const segments = pathname.split("/")
    const bucket = routesByLength.get(
      `${method.toUpperCase()} ${segments.length}`,
    )
    if (bucket === undefined) return undefined
    for (const route of bucket) {
      const params = matchSegments(route, segments)
      if (params !== undefined)
        return { target: route.target, handler: route.handler, params }
    }
    return undefined
  }
  return {
    routes,
    issues,
    match,
    allowedMethods: (pathname) =>
      methods.filter((method) => match(method, pathname) !== undefined),
  }
}
