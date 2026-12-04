import {
  GatewayRecordSchema,
  type GatewayRecord,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type SpaceOperationContext,
  SpaceProjectionService,
  type SpaceProjectionServiceApi,
} from "@outer/gate"
import {
  decodeSpaceEnvironmentEffect,
  decodeSpaceEnvironmentInspectionResult,
  SPACE_ENVIRONMENT_SCHEMA_VERSION,
  type SpaceEnvironment,
  type SpaceEnvironmentCallableAvailability,
  type SpaceEnvironmentEvidencePolicy,
  type SpaceEnvironmentRouteDiagnostic,
} from "@outer/gate/contracts/space-environment"
import { Effect, Option, Schema } from "effect"
import { notFound, ok, unauthorized } from "#outer/gateway/http/responses"
import {
  type GatewayOperationHandlers,
  type GatewayRouteInput,
  routeParameter,
} from "#outer/gateway/http/routes/context"
import { standingSpaceNamed } from "#outer/gateway/http/routes/workspace/spaces"
import { authenticatedSpaceOperationContext } from "#outer/gateway/http/routes/space-operation-context"

const defaultEvidencePolicy: SpaceEnvironmentEvidencePolicy = {
  indexable: true,
  durableReceipts: true,
  visibility: "space",
}

type SpaceEnvironmentServiceRouteMode =
  | "answer"
  | "inspect"
  | "act"
  | "ask_user"
  | "wait"
  | "no_tool"

function record(value: GatewayUnknownValue): GatewayRecord {
  return Option.getOrElse(
    Schema.decodeUnknownOption(GatewayRecordSchema)(value),
    () => ({}),
  )
}

function recordArray(value: GatewayUnknownValue): ReadonlyArray<GatewayRecord> {
  return Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Array(GatewayRecordSchema))(value),
    () => [],
  )
}

function stringValue(value: GatewayUnknownValue): string | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(Schema.Trim.check(Schema.isMinLength(1)))(value),
  )
}

function nonEmptyArray(values: ReadonlyArray<string>, fallback: string) {
  const unique = [
    ...new Set(values.map((value) => value.trim()).filter(Boolean)),
  ]
  return unique.length > 0 ? unique : [fallback]
}

function optionalStringRecordField(value: GatewayRecord, field: string) {
  return stringValue(value[field]) ?? undefined
}

function boolField(value: GatewayRecord, field: string) {
  return value[field] === true
}

function routeModeForService(
  service: GatewayRecord,
): SpaceEnvironmentServiceRouteMode {
  const routeMode = stringValue(service.routeMode)
  if (
    routeMode === "answer" ||
    routeMode === "inspect" ||
    routeMode === "act" ||
    routeMode === "ask_user" ||
    routeMode === "wait" ||
    routeMode === "no_tool"
  ) {
    return routeMode
  }
  return "act"
}

function projectedService(input: {
  readonly spaceSlug: string
  readonly service: GatewayRecord
  readonly index: number
}) {
  const serviceId =
    stringValue(input.service.serviceId) ??
    stringValue(input.service.id) ??
    `service-${input.index}`
  const displayName =
    stringValue(input.service.displayName) ??
    stringValue(input.service.name) ??
    serviceId
  return {
    serviceId,
    kind: stringValue(input.service.workspaceProviderId)
      ? ("space_service" as const)
      : ("callable" as const),
    displayName,
    description: optionalStringRecordField(input.service, "description"),
    routeMode: routeModeForService(input.service),
    authority: [],
    tags: nonEmptyArray(["service", input.spaceSlug], "service"),
    metadata: {
      source: "space_composition",
      enabled: boolField(input.service, "enabled"),
      installed: boolField(input.service, "installed"),
    },
  }
}

function explicitEnvironment(composition: GatewayRecord): GatewayUnknownValue {
  return (
    composition.environment ??
    composition.spaceEnvironment ??
    record(composition.metadata).environment ??
    null
  )
}

function projectedEnvironment(input: {
  readonly spaceSlug: string
  readonly space: GatewayRecord
  readonly composition: GatewayRecord
}) {
  const displayName =
    stringValue(input.space.displayName) ??
    stringValue(input.composition.displayName) ??
    input.spaceSlug
  const description =
    stringValue(input.space.description) ??
    stringValue(input.composition.description)
  const services = recordArray(input.composition.contributions).map(
    (service, index) =>
      projectedService({
        spaceSlug: input.spaceSlug,
        service,
        index,
      }),
  )
  const environment = {
    schemaVersion: SPACE_ENVIRONMENT_SCHEMA_VERSION,
    spaceId: input.spaceSlug,
    displayName,
    description: description ?? undefined,
    policies: {
      defaultEvidencePolicy,
      allowedAuthorities: [],
      routeTags: nonEmptyArray([input.spaceSlug, "environment"], "environment"),
    },
    services,
    metadata: {
      source: "gateway_space_environment_projection",
      projectionTicket: "",
    },
  } satisfies SpaceEnvironment
  return environment
}

function callablesFor(
  environment: SpaceEnvironment,
  source: SpaceEnvironmentCallableAvailability["source"],
): ReadonlyArray<SpaceEnvironmentCallableAvailability> {
  return environment.services.map((service) => ({
    kind: "service" as const,
    id: service.serviceId,
    displayName: service.displayName,
    available: true,
    source,
    routeMode: service.routeMode,
    authority: service.authority,
    tags: service.tags,
  }))
}

function compositionDiagnostics(
  composition: GatewayRecord,
): ReadonlyArray<SpaceEnvironmentRouteDiagnostic> {
  return recordArray(composition.diagnostics).map((diagnostic) => {
    const severity = stringValue(diagnostic.severity)
    return {
      code: "composition_diagnostic" as const,
      severity:
        severity === "info" || severity === "warning" || severity === "error"
          ? severity
          : ("warning" as const),
      message:
        stringValue(diagnostic.message) ?? "Space composition diagnostic.",
    }
  })
}

function projectSpaceEnvironment(input: {
  readonly operationContext: SpaceOperationContext
  readonly spaces: SpaceProjectionServiceApi
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const spaceResult = yield* input.spaces.get(
      input.operationContext,
      input.spaceSlug,
    )
    const space = record(spaceResult).space
    if (!Schema.is(GatewayRecordSchema)(space)) return null
    const compositionResult = record(
      yield* input.spaces.composition(input.operationContext, input.spaceSlug),
    )
    const explicit = explicitEnvironment(compositionResult)
    if (explicit) {
      const environment = yield* decodeSpaceEnvironmentEffect(explicit)
      return {
        environment,
        source: "environment" as const,
        diagnostics: compositionDiagnostics(compositionResult),
      }
    }
    const environment = yield* decodeSpaceEnvironmentEffect(
      projectedEnvironment({
        spaceSlug: input.spaceSlug,
        space: record(space),
        composition: compositionResult,
      }),
    )
    return {
      environment,
      source: "projection" as const,
      diagnostics: compositionDiagnostics(compositionResult),
    }
  })
}

function inspectEnvironment(
  operationContext: SpaceOperationContext,
  spaceSlug: string,
) {
  return Effect.gen(function* () {
    const spaces = yield* SpaceProjectionService
    const projected = yield* projectSpaceEnvironment({
      operationContext,
      spaces,
      spaceSlug,
    })
    if (!projected) return null
    return decodeSpaceEnvironmentInspectionResult({
      spaceSlug,
      environment: projected.environment,
      callables: callablesFor(projected.environment, projected.source),
      diagnostics: projected.diagnostics,
    })
  })
}

function spaceEnvironmentView(view: "inspect" | "callables" | "diagnostics") {
  return (input: GatewayRouteInput) => {
    const { options, request } = input
    return Effect.gen(function* () {
      const operationContext = yield* authenticatedSpaceOperationContext(input)
      if (!operationContext) {
        return unauthorized(
          request,
          options,
          "A stable authenticated Space principal is required.",
        )
      }
      const spaceSlug = routeParameter(input, "spaceSlug")
      const inspection = yield* inspectEnvironment(operationContext, spaceSlug)
      if (!inspection) {
        return notFound(request, options, `Space "${spaceSlug}" was not found.`)
      }
      if (view === "callables") {
        return ok(request, options, {
          spaceSlug,
          callables: inspection.callables,
        })
      }
      if (view === "diagnostics") {
        return ok(request, options, {
          spaceSlug,
          diagnostics: inspection.diagnostics,
        })
      }
      return ok(request, options, inspection)
    })
  }
}

export const spaceEnvironmentOperations = {
  "spaces.environment.get": standingSpaceNamed(spaceEnvironmentView("inspect")),
  "spaces.environment.callables": standingSpaceNamed(
    spaceEnvironmentView("callables"),
  ),
  "spaces.environment.diagnostics": standingSpaceNamed(
    spaceEnvironmentView("diagnostics"),
  ),
} satisfies GatewayOperationHandlers
