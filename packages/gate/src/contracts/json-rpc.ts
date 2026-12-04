import { Schema } from "effect"

export const JsonRpcVersionSchema = Schema.Literal("2.0")

export const JsonRpcIdSchema = Schema.Union([
  Schema.String,
  Schema.Number.check(Schema.isInt()),
])
export type JsonRpcId = Schema.Schema.Type<typeof JsonRpcIdSchema>

export const JsonRpcResponseIdSchema = Schema.NullOr(JsonRpcIdSchema)
export type JsonRpcResponseId = Schema.Schema.Type<
  typeof JsonRpcResponseIdSchema
>

export const JsonRpcRequestSchema = Schema.Struct({
  jsonrpc: JsonRpcVersionSchema,
  id: JsonRpcIdSchema,
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
})
export type JsonRpcRequest = Schema.Schema.Type<typeof JsonRpcRequestSchema>

export const JsonRpcNotificationSchema = Schema.Struct({
  jsonrpc: JsonRpcVersionSchema,
  method: Schema.String,
  params: Schema.optional(Schema.Unknown),
})
export type JsonRpcNotification = Schema.Schema.Type<
  typeof JsonRpcNotificationSchema
>

export const JsonRpcSuccessResponseSchema = Schema.Struct({
  jsonrpc: JsonRpcVersionSchema,
  id: JsonRpcResponseIdSchema,
  result: Schema.Unknown,
})
export type JsonRpcSuccessResponse = Schema.Schema.Type<
  typeof JsonRpcSuccessResponseSchema
>

export const JsonRpcErrorObjectSchema = Schema.Struct({
  code: Schema.Number.check(Schema.isInt()),
  message: Schema.String,
  data: Schema.optional(Schema.Unknown),
})
export type JsonRpcErrorObject = Schema.Schema.Type<
  typeof JsonRpcErrorObjectSchema
>

export const JsonRpcErrorResponseSchema = Schema.Struct({
  jsonrpc: JsonRpcVersionSchema,
  id: JsonRpcResponseIdSchema,
  error: JsonRpcErrorObjectSchema,
})
export type JsonRpcErrorResponse = Schema.Schema.Type<
  typeof JsonRpcErrorResponseSchema
>

export const JsonRpcResponseSchema = Schema.Union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
])
export type JsonRpcResponse = Schema.Schema.Type<typeof JsonRpcResponseSchema>

export const JsonRpcMessageSchema = Schema.Union([
  JsonRpcRequestSchema,
  JsonRpcNotificationSchema,
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
])
export type JsonRpcMessage = Schema.Schema.Type<typeof JsonRpcMessageSchema>

export const JsonRpcErrorCode = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const
