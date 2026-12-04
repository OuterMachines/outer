import { ApiClientError } from "@outer/api-client"
import { executeApiCli } from "@outer/api-client/cli"
import { Effect, Option, Schema } from "effect"
import type { OperationSchemas } from "#environment-driver/contracts"

const RefusedSchema = Schema.Struct({
  ok: Schema.Literal(false),
  error: Schema.Struct({
    code: ApiClientError.fields.code,
    message: Schema.String,
    status: Schema.optional(Schema.Int),
    operationId: Schema.optional(Schema.String),
    correlationId: Schema.optional(Schema.String),
    refusalCode: Schema.optional(Schema.String),
    refusalMessage: Schema.optional(Schema.String),
  }),
})

function invocationArguments(
  value: (typeof OperationSchemas)["api.invoke"]["Type"],
) {
  const argv = [
    "invoke",
    value.operationId,
    "--input",
    JSON.stringify(value.input ?? {}),
  ]
  if (value.timeoutMs !== undefined)
    argv.push("--timeout-ms", String(value.timeoutMs))
  if (value.correlationId !== undefined)
    argv.push("--correlation-id", value.correlationId)
  if (value.contractRevision !== undefined)
    argv.push("--contract-revision", String(value.contractRevision))
  return argv
}

export function invokeAsPerson(input: {
  readonly clientConfigHome: string
  readonly profile: string
  readonly value: (typeof OperationSchemas)["api.invoke"]["Type"]
}) {
  return Effect.gen(function* () {
    const result = yield* executeApiCli({
      argv: invocationArguments(input.value),
      environment: {
        XDG_CONFIG_HOME: input.clientConfigHome,
        OUTER_PROFILE: input.profile,
      },
      userId: process.getuid?.(),
    })
    if (result.exitCode === 0) return result.output
    const refused = Schema.decodeUnknownOption(RefusedSchema)(result.output)
    if (Option.isNone(refused))
      return yield* new ApiClientError({
        code: "transport_unavailable",
        message: "The CLI could not complete the operation.",
        operationId: input.value.operationId,
      })
    return yield* new ApiClientError({ ...refused.value.error })
  })
}
