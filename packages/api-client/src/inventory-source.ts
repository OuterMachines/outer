import { GATEWAY_API_OPERATIONS } from "@outer/gate/contracts/gateway-api-operations"
import { Effect, Schema } from "effect"
import {
  ApiInventorySchema,
  type ApiOperationMetadata,
  API_INVENTORY_SCHEMA_VERSION,
} from "#api-client/contracts"
import { apiClientError } from "#api-client/errors"

const JsonRecord = Schema.Record(Schema.String, Schema.Json)
const MediaSchema = Schema.Record(
  Schema.String,
  Schema.Struct({ schema: Schema.optional(JsonRecord) }),
)
const ParameterSchema = Schema.Struct({
  name: Schema.String,
  in: Schema.Literals(["path", "query", "header", "cookie"]),
  required: Schema.optional(Schema.Boolean),
  schema: JsonRecord,
})
const OperationSchema = Schema.Struct({
  operationId: Schema.String,
  parameters: Schema.optional(Schema.Array(ParameterSchema)),
  requestBody: Schema.optional(
    Schema.Struct({
      required: Schema.optional(Schema.Boolean),
      content: MediaSchema,
    }),
  ),
  responses: Schema.Record(Schema.String, Schema.Json),
})
const DocumentSchema = Schema.Struct({
  paths: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Json),
  ),
  components: Schema.Struct({
    schemas: Schema.Record(Schema.String, JsonRecord),
  }),
})

export function inventoryFromOpenApi(document: Schema.Json) {
  return Effect.gen(function* () {
    const source = yield* Schema.decodeUnknownEffect(DocumentSchema)(document)
    const servedOperations = Object.values(source.paths).flatMap((item) =>
      Object.entries(item).filter(([method]) =>
        [
          "get",
          "post",
          "put",
          "patch",
          "delete",
          "head",
          "options",
          "trace",
        ].includes(method),
      ),
    )
    if (servedOperations.length !== GATEWAY_API_OPERATIONS.length)
      return yield* apiClientError(
        "inventory_mismatch",
        "The Gateway operation census differs from the generated client.",
      )
    const operations = yield* Effect.forEach(
      GATEWAY_API_OPERATIONS,
      (contract) =>
        Effect.gen(function* () {
          const sourceOperation =
            source.paths[contract.path]?.[contract.method.toLowerCase()]
          const operation =
            yield* Schema.decodeUnknownEffect(OperationSchema)(sourceOperation)
          if (operation.operationId !== contract.operationId)
            return yield* apiClientError(
              "inventory_mismatch",
              "The served API operation identity differs from the client inventory.",
            )
          const inherited = source.paths[contract.path]?.parameters
          const parameters =
            inherited === undefined
              ? []
              : yield* Schema.decodeUnknownEffect(
                  Schema.Array(ParameterSchema),
                )(inherited)
          if (
            [...parameters, ...(operation.parameters ?? [])].some(
              (parameter) => parameter.in === "cookie",
            )
          )
            return yield* apiClientError(
              "inventory_mismatch",
              "Cookie parameters are not supported by the principal-bound client.",
            )
          const media = operation.requestBody?.content
          const requestMediaType =
            media === undefined
              ? null
              : Object.hasOwn(media, "application/json")
                ? "application/json"
                : (Object.keys(media).sort()[0] ?? null)
          const result: ApiOperationMetadata = {
            operationId: contract.operationId,
            method: contract.method,
            path: contract.path,
            parameters: [...parameters, ...(operation.parameters ?? [])]
              .filter((parameter) => parameter.in !== "cookie")
              .map((parameter) => ({
                name: parameter.name,
                in: parameter.in === "cookie" ? "header" : parameter.in,
                required: parameter.required ?? false,
                schema: parameter.schema,
              })),
            requestRequired: operation.requestBody?.required ?? false,
            requestMediaType,
            requestSchema:
              requestMediaType === null
                ? null
                : (media?.[requestMediaType]?.schema ?? null),
            responses: operation.responses,
          }
          return result
        }),
    )
    return yield* Schema.decodeUnknownEffect(ApiInventorySchema)({
      schemaVersion: API_INVENTORY_SCHEMA_VERSION,
      operations,
      components: source.components.schemas,
    })
  }).pipe(
    Effect.mapError(() =>
      apiClientError(
        "inventory_mismatch",
        "The API inventory must be regenerated from the canonical Gateway and SDK contracts.",
      ),
    ),
  )
}
