import { Effect, Schema } from "effect"
import {
  type GatewayJsonValue,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import {
  GatewayApiConsequenceClassSchema,
  GatewayApiHttpMethodSchema,
} from "@outer/gate/contracts/gateway-api-disposition"
import {
  GATEWAY_API_OPERATION_FAMILY_IDS,
  GATEWAY_API_OPERATION_IDS,
  GATEWAY_API_OPERATION_INVENTORY,
  GATEWAY_API_OPERATION_SOURCE_REVISION,
} from "@outer/gate/contracts/gateway-api-operation-inventory"
import { GATEWAY_API_COMPONENT_SCHEMAS } from "@outer/gate/contracts/gateway-api-component-schemas"
import {
  GATEWAY_API_BODY_RESPONSE_COMPONENTS,
  GATEWAY_API_ENVELOPE_RESPONSE_COMPONENTS,
  GATEWAY_API_STREAMED_EVENT_SCHEMAS,
} from "@outer/gate/contracts/gateway-api-operation-schemas"

export {
  GATEWAY_API_STREAMED_EVENT_SCHEMAS,
  GATEWAY_API_COMPONENT_SCHEMAS,
  GATEWAY_API_OPERATION_FAMILY_IDS,
  GATEWAY_API_OPERATION_IDS,
  GATEWAY_API_OPERATION_INVENTORY,
  GATEWAY_API_OPERATION_SOURCE_REVISION,
}

export const GatewayApiOperationIdSchema = Schema.Literals(
  GATEWAY_API_OPERATION_IDS,
)
export type GatewayApiOperationId = Schema.Schema.Type<
  typeof GatewayApiOperationIdSchema
>

export const GatewayApiOperationFamilyIdSchema = Schema.Literals(
  GATEWAY_API_OPERATION_FAMILY_IDS,
)
export type GatewayApiOperationFamilyId = Schema.Schema.Type<
  typeof GatewayApiOperationFamilyIdSchema
>

export const GatewayApiSchemaIdentitySchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("component"),
    component: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("none") }),
])
export type GatewayApiSchemaIdentity = Schema.Schema.Type<
  typeof GatewayApiSchemaIdentitySchema
>

export const GatewayApiOperationContractSchema = Schema.Struct({
  operationId: GatewayApiOperationIdSchema,
  method: GatewayApiHttpMethodSchema,
  path: Schema.String,
  pathParameters: Schema.Array(Schema.String),
  family: GatewayApiOperationFamilyIdSchema,
  consequenceClass: GatewayApiConsequenceClassSchema,
  receipt: Schema.Literals(["none", "domain"]),
  request: GatewayApiSchemaIdentitySchema,
  response: GatewayApiSchemaIdentitySchema,
})
export type GatewayApiOperationContract = Schema.Schema.Type<
  typeof GatewayApiOperationContractSchema
>

export const GATEWAY_API_OPERATIONS: ReadonlyArray<GatewayApiOperationContract> =
  GATEWAY_API_OPERATION_INVENTORY

const operationsById = new Map<
  GatewayApiOperationId,
  GatewayApiOperationContract
>(GATEWAY_API_OPERATIONS.map((operation) => [operation.operationId, operation]))

export function isGatewayApiOperationId(
  value: string,
): value is GatewayApiOperationId {
  return Schema.is(GatewayApiOperationIdSchema)(value)
}

export function gatewayApiOperation(
  operationId: GatewayApiOperationId,
): GatewayApiOperationContract {
  const operation = operationsById.get(operationId)
  if (operation === undefined) {
    throw new Error(`Unknown gateway API operation ${operationId}`)
  }
  return operation
}

export function findGatewayApiOperationByRoute(input: {
  readonly method: string
  readonly path: string
}): GatewayApiOperationContract | undefined {
  const method = input.method.toUpperCase()
  return GATEWAY_API_OPERATIONS.find(
    (operation) => operation.method === method && operation.path === input.path,
  )
}

type GatewayApiRouteTemplate = {
  readonly segments: ReadonlyArray<string | null>
  readonly operation: GatewayApiOperationContract
}

let routeTemplatesByMethod:
  | ReadonlyMap<string, ReadonlyArray<GatewayApiRouteTemplate>>
  | undefined

function literalSegments(template: GatewayApiRouteTemplate): number {
  return template.segments.filter((segment) => segment !== null).length
}

function routeTemplates(method: string) {
  routeTemplatesByMethod ??= new Map(
    [
      ...new Set(GATEWAY_API_OPERATIONS.map((operation) => operation.method)),
    ].map((routeMethod) => [
      routeMethod,
      GATEWAY_API_OPERATIONS.filter(
        (operation) => operation.method === routeMethod,
      )
        .map(
          (operation): GatewayApiRouteTemplate => ({
            operation,
            segments: operation.path
              .split("/")
              .map((segment) =>
                /^\{[^}]+\}$/u.test(segment) ? null : segment,
              ),
          }),
        )
        .sort((left, right) => literalSegments(right) - literalSegments(left)),
    ]),
  )
  return routeTemplatesByMethod.get(method.toUpperCase()) ?? []
}

export function findGatewayApiOperationByRequest(input: {
  readonly method: string
  readonly pathname: string
}): GatewayApiOperationContract | undefined {
  const segments = input.pathname.split("/")
  return routeTemplates(input.method).find(
    (template) =>
      template.segments.length === segments.length &&
      template.segments.every((segment, index) =>
        segment === null
          ? (segments[index]?.length ?? 0) > 0
          : segment === segments[index],
      ),
  )?.operation
}

export class GatewayApiPathParameterError extends Schema.TaggedError<GatewayApiPathParameterError>()(
  "GatewayApiPathParameterError",
  { operationId: Schema.String, parameter: Schema.String },
) {}

export function renderGatewayApiOperationPath(
  operation: GatewayApiOperationContract,
  parameters: Readonly<Record<string, string>> = {},
): string {
  let path: string = operation.path
  for (const parameter of operation.pathParameters) {
    const value = parameters[parameter]?.trim()
    if (!value) {
      throw new GatewayApiPathParameterError({
        operationId: operation.operationId,
        parameter,
      })
    }
    path = path.replace(`{${parameter}}`, encodeURIComponent(value))
  }
  return path
}

export type GatewayApiBoundComponentName =
  keyof typeof GATEWAY_API_COMPONENT_SCHEMAS
export type GatewayApiBoundComponentSchema =
  (typeof GATEWAY_API_COMPONENT_SCHEMAS)[GatewayApiBoundComponentName]

export function isGatewayApiBoundComponentName(
  name: string,
): name is GatewayApiBoundComponentName {
  return Object.hasOwn(GATEWAY_API_COMPONENT_SCHEMAS, name)
}

export function gatewayApiComponentSchema(
  identity: GatewayApiSchemaIdentity,
): GatewayApiBoundComponentSchema | undefined {
  return identity.kind === "component" &&
    isGatewayApiBoundComponentName(identity.component)
    ? GATEWAY_API_COMPONENT_SCHEMAS[identity.component]
    : undefined
}

export type GatewayApiResponseBinding =
  | { readonly kind: "none" }
  | { readonly kind: "unbound"; readonly component: string }
  | {
      readonly kind: "body"
      readonly component: string
      readonly schema: GatewayApiBoundComponentSchema
    }
  | {
      readonly kind: "envelope"
      readonly component: string
      readonly schema: GatewayApiBoundComponentSchema
    }
  | {
      readonly kind: "data"
      readonly component: string
      readonly schema: GatewayApiBoundComponentSchema
    }

export function gatewayApiResponseBinding(
  operation: GatewayApiOperationContract,
): GatewayApiResponseBinding {
  const identity = operation.response
  if (identity.kind === "none") return { kind: "none" }
  const schema = gatewayApiComponentSchema(identity)
  if (schema === undefined) {
    return { kind: "unbound", component: identity.component }
  }
  if (GATEWAY_API_BODY_RESPONSE_COMPONENTS.has(identity.component)) {
    return { kind: "body", component: identity.component, schema }
  }
  return GATEWAY_API_ENVELOPE_RESPONSE_COMPONENTS.has(identity.component)
    ? { kind: "envelope", component: identity.component, schema }
    : { kind: "data", component: identity.component, schema }
}

const streamedEventSchemas = new Map<string, Schema.Top>(
  Object.entries(GATEWAY_API_STREAMED_EVENT_SCHEMAS),
)

export function gatewayApiStreamedEventSchema(
  operation: GatewayApiOperationContract,
): Schema.Top | undefined {
  return streamedEventSchemas.get(operation.operationId)
}

export class GatewayApiResponseContractError extends Schema.TaggedError<GatewayApiResponseContractError>()(
  "GatewayApiResponseContractError",
  {
    operationId: Schema.String,
    component: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

export const GatewayApiSuccessEnvelopeSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.optional(GatewayJsonValueSchema),
})

const decodeSuccessEnvelope = Schema.decodeUnknownEffect(
  GatewayApiSuccessEnvelopeSchema,
)

export function decodeGatewayApiResponseData(
  operation: GatewayApiOperationContract,
  body: GatewayJsonValue,
): Effect.Effect<GatewayJsonValue, GatewayApiResponseContractError> {
  const binding = gatewayApiResponseBinding(operation)
  const component = binding.kind === "none" ? null : binding.component
  const outsideContract = () =>
    new GatewayApiResponseContractError({
      operationId: operation.operationId,
      component,
      message: `Operation ${operation.operationId} answered outside its ${
        component ?? "empty"
      } response contract.`,
    })
  if (binding.kind === "none") return Effect.succeed(body)
  const envelope = decodeSuccessEnvelope(body).pipe(
    Effect.mapError(outsideContract),
  )
  switch (binding.kind) {
    case "unbound":
      return Effect.fail(outsideContract())
    case "body":
      return Schema.decodeUnknownEffect(binding.schema)(body).pipe(
        Effect.mapError(outsideContract),
        Effect.as(body),
      )
    case "envelope":
      return Schema.decodeUnknownEffect(binding.schema)(body).pipe(
        Effect.mapError(outsideContract),
        Effect.andThen(envelope),
        Effect.map((decoded) => decoded.data ?? null),
      )
    case "data":
      return Effect.flatMap(envelope, (decoded) => {
        const data = decoded.data ?? null
        return Schema.decodeUnknownEffect(binding.schema)(data).pipe(
          Effect.mapError(outsideContract),
          Effect.as(data),
        )
      })
  }
  return binding satisfies never
}
