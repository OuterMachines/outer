import {
  gatewayApiComponentSchema,
  renderGatewayApiOperationPath,
  type GatewayApiOperationContract,
} from "@outer/gate/contracts/gateway-api-operations"
import { Effect, JsonSchema, Schema, SchemaRepresentation } from "effect"
import {
  ApiInputSchema,
  type ApiOperationMetadata,
  type ApiInput,
} from "#api-client/contracts"
import { ApiClientError, apiClientError } from "#api-client/errors"
import { apiInventory } from "#api-client/inventory"

const RESERVED_HEADERS = new Set([
  "authorization",
  "cookie",
  "host",
  "origin",
  "x-request-id",
  "content-length",
  "transfer-encoding",
])

function validateParameters(
  metadata: ApiOperationMetadata,
  location: "path" | "query" | "header",
  values: Readonly<Record<string, Schema.Json>>,
) {
  return Effect.gen(function* () {
    const parameters = metadata.parameters.filter(
      (parameter) => parameter.in === location,
    )
    const schema = yield* Effect.try({
      try: () =>
        SchemaRepresentation.fromJsonSchemaDocument(
          JsonSchema.fromSchemaOpenApi3_1({
            type: "object",
            properties: Object.fromEntries(
              parameters.map((parameter) => [parameter.name, parameter.schema]),
            ),
            required: parameters
              .filter((parameter) => parameter.required)
              .map((parameter) => parameter.name),
            additionalProperties: false,
            components: { schemas: apiInventory.components },
          }),
          { patterns: "apply" },
        ),
      catch: () =>
        apiClientError(
          "inventory_mismatch",
          "An operation parameter cannot be validated by this client.",
        ),
    })
    yield* Schema.decodeUnknownEffect(
      Schema.make<Schema.Codec<unknown>>(schema.ast),
      { onExcessProperty: "error" },
    )(values)
  })
}

export function validateApiInput(
  operation: {
    readonly contract: GatewayApiOperationContract
    readonly metadata: ApiOperationMetadata
  },
  value: Schema.Json,
) {
  return Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(ApiInputSchema, {
      onExcessProperty: "error",
    })(value)
    if (
      Object.values(input.path ?? {}).some((raw) => {
        const trimmed = raw.trim()
        return (
          raw !== trimmed ||
          trimmed.length === 0 ||
          trimmed === "." ||
          trimmed === ".."
        )
      })
    )
      return yield* apiClientError(
        "invalid_input",
        "Path parameters must name a non-empty resource and cannot be dot segments.",
      )
    if (
      Object.values(input.query ?? {}).some((value) =>
        (Array.isArray(value) ? value : [value]).some(
          (item) => item !== null && typeof item === "object",
        ),
      )
    )
      return yield* apiClientError(
        "invalid_input",
        "Query parameters must be scalar JSON values or arrays of scalars.",
      )
    yield* validateParameters(operation.metadata, "path", input.path ?? {})
    yield* validateParameters(operation.metadata, "query", input.query ?? {})
    yield* validateParameters(operation.metadata, "header", input.headers ?? {})
    if (
      Object.keys(input.headers ?? {}).some((header) =>
        RESERVED_HEADERS.has(header.toLowerCase()),
      )
    )
      return yield* apiClientError(
        "invalid_input",
        "Input cannot replace credential, origin, or correlation headers.",
      )
    const hasBody = Object.hasOwn(input, "body")
    if (operation.metadata.requestRequired && !hasBody)
      return yield* apiClientError(
        "invalid_input",
        "This operation requires a JSON body.",
      )
    if (hasBody) {
      if (operation.metadata.requestMediaType !== "application/json")
        return yield* apiClientError(
          "operation_unavailable",
          "This operation requires a non-JSON request body.",
        )
      const schema = gatewayApiComponentSchema(operation.contract.request)
      if (schema === undefined)
        return yield* apiClientError(
          "inventory_mismatch",
          "The request schema has no canonical Gate binding.",
        )
      yield* Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
        input.body,
      )
    }
    const pathname = yield* Effect.try({
      try: () => renderGatewayApiOperationPath(operation.contract, input.path),
      catch: () =>
        apiClientError(
          "invalid_input",
          "A required path parameter is missing.",
        ),
    })
    if (new URL(pathname, "http://localhost").pathname !== pathname)
      return yield* apiClientError(
        "invalid_input",
        "Path parameters cannot traverse outside the target route.",
      )
    return { input, pathname }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ApiClientError
        ? error
        : apiClientError(
            "invalid_input",
            "Input does not satisfy the operation's canonical request contract.",
          ),
    ),
  )
}

export function apiOperationUrl(
  origin: string,
  pathname: string,
  input: ApiInput,
) {
  const url = new URL(pathname, origin)
  for (const [name, value] of Object.entries(input.query ?? {})) {
    for (const item of Array.isArray(value) ? value : [value])
      url.searchParams.append(name, item === null ? "" : String(item))
  }
  return url.toString()
}
