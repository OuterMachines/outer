import { Schema } from "effect"

export const GATEWAY_REQUEST_UNDECODABLE_CODE = "request_undecodable"
export const GATEWAY_INTERNAL_ERROR_CODE = "internal_error"
export const GATEWAY_RUNTIME_NOT_READY_CODE = "runtime_not_ready"

const GatewayErrorCodeSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,95}$/u),
)

const GatewayRequestUndecodableDataSchema = Schema.Struct({
  code: Schema.Literal(GATEWAY_REQUEST_UNDECODABLE_CODE),
  message: Schema.String,
  issues: Schema.Array(Schema.String),
})

export const GatewayRequestUndecodableBodySchema = Schema.Struct({
  _tag: Schema.Literal("OuterBadRequestError"),
  name: Schema.Literal("OuterBadRequestError"),
  code: Schema.Literal(GATEWAY_REQUEST_UNDECODABLE_CODE),
  data: GatewayRequestUndecodableDataSchema,
})
export type GatewayRequestUndecodableBody =
  typeof GatewayRequestUndecodableBodySchema.Type

const GatewayInternalErrorDataSchema = Schema.Struct({
  code: Schema.Literal(GATEWAY_INTERNAL_ERROR_CODE),
  message: Schema.String,
  requestId: Schema.String,
})

export const GatewayInternalErrorBodySchema = Schema.Struct({
  _tag: Schema.Literal("OuterInternalServerError"),
  name: Schema.Literal("OuterInternalServerError"),
  code: Schema.Literal(GATEWAY_INTERNAL_ERROR_CODE),
  data: GatewayInternalErrorDataSchema,
}).annotate({
  identifier: "OuterInternalServerError",
  description:
    "The Gateway failed the request. The Gateway's log holds the cause under the request id; the body repeats no stored data.",
})
export type GatewayInternalErrorBody =
  typeof GatewayInternalErrorBodySchema.Type

export const GatewayRefusalBodySchema = Schema.Struct({
  _tag: Schema.String,
  name: Schema.String,
  code: GatewayErrorCodeSchema,
  data: Schema.Struct({
    code: GatewayErrorCodeSchema,
    message: Schema.String,
  }),
})
export type GatewayRefusalBody = typeof GatewayRefusalBodySchema.Type

function gatewayErrorBody<const Tag extends string>(tag: Tag) {
  return Schema.Struct({
    _tag: Schema.Literal(tag),
    name: Schema.String,
    code: Schema.optional(GatewayErrorCodeSchema),
    data: Schema.Unknown,
  })
}

const GatewayRefusedResultSchema = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    deliveryState: Schema.optional(Schema.Literal("not_started")),
    retryable: Schema.optional(Schema.Boolean),
  }),
})

const GatewayCodedRefusalSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
})

export const GATEWAY_ERROR_BODY_SCHEMAS = {
  OuterBadRequestError: gatewayErrorBody("OuterBadRequestError"),
  OuterUnauthorizedError: gatewayErrorBody("OuterUnauthorizedError"),
  OuterForbiddenError: gatewayErrorBody("OuterForbiddenError"),
  OuterNotFoundError: gatewayErrorBody("OuterNotFoundError"),
  OuterConflictError: gatewayErrorBody("OuterConflictError"),
  OuterGoneError: gatewayErrorBody("OuterGoneError"),
  OuterServiceUnavailableError: gatewayErrorBody(
    "OuterServiceUnavailableError",
  ),
  OuterInternalServerError: GatewayInternalErrorBodySchema,
  OuterRefusedResult: GatewayRefusedResultSchema,
  OuterCodedRefusal: GatewayCodedRefusalSchema,
} as const
