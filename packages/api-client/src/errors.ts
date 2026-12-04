import { Schema } from "effect"

const ApiClientFailureCodeSchema = Schema.Literals([
  "invalid_arguments",
  "invalid_configuration",
  "credential_unavailable",
  "authentication_refused",
  "gateway_mismatch",
  "operation_unavailable",
  "inventory_mismatch",
  "invalid_input",
  "invalid_output",
  "correlation_mismatch",
  "transport_unavailable",
  "deadline_exceeded",
  "response_too_large",
  "operation_refused",
])

export class ApiClientError extends Schema.TaggedError<ApiClientError>()(
  "ApiClientError",
  {
    code: ApiClientFailureCodeSchema,
    message: Schema.String,
    operationId: Schema.optional(Schema.String),
    correlationId: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Int),
    refusalCode: Schema.optional(Schema.String),
    refusalMessage: Schema.optional(Schema.String),
  },
) {}

export function apiClientError(
  code: Schema.Schema.Type<typeof ApiClientFailureCodeSchema>,
  message: string,
) {
  return new ApiClientError({ code, message })
}

export function apiClientExitCode(error: ApiClientError): number {
  switch (error.code) {
    case "invalid_arguments":
    case "invalid_configuration":
    case "invalid_input":
      return 2
    case "credential_unavailable":
    case "authentication_refused":
      return 3
    case "operation_unavailable":
      return 4
    case "gateway_mismatch":
    case "inventory_mismatch":
    case "invalid_output":
    case "correlation_mismatch":
      return 5
    case "operation_refused":
      return 6
    default:
      return 7
  }
}
