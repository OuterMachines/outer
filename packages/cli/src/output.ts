import { ApiClientError } from "@outer/api-client"
import { Context, Data, Effect, Ref, Schema, Stdio, Stream } from "effect"

export class OuterCliError extends Data.TaggedError("OuterCliError")<{
  readonly code:
    | "invalid_arguments"
    | "not_signed_in"
    | "no_gateway"
    | "refused"
    | "task_failed"
    | "failed"
  readonly message: string
}> {}

export const EXIT_CODES = {
  invalid_arguments: 2,
  not_signed_in: 3,
  no_gateway: 4,
  refused: 1,
  task_failed: 1,
  failed: 1,
} as const satisfies Record<OuterCliError["code"], number>

export function cliError(code: OuterCliError["code"], message: string) {
  return new OuterCliError({ code, message })
}

export const NOT_SIGNED_IN = "Not signed in. Run outer login."
export const NO_GATEWAY =
  "No Outer Gateway is running. Open Outer, or run outer."

const THIS_COMPUTER_HOSTS = ["localhost", "127.0.0.1", "[::1]"]

export function gatewayUnreachable(gatewayUrl: string | undefined) {
  return gatewayUrl === undefined ||
    THIS_COMPUTER_HOSTS.includes(new URL(gatewayUrl).hostname)
    ? NO_GATEWAY
    : `The Outer Gateway at ${gatewayUrl} could not be reached.`
}

function fromApiClientError(error: ApiClientError, gatewayUrl?: string) {
  switch (error.code) {
    case "credential_unavailable":
    case "authentication_refused":
      return cliError("not_signed_in", NOT_SIGNED_IN)
    case "transport_unavailable":
    case "gateway_mismatch":
      return cliError("no_gateway", gatewayUnreachable(gatewayUrl))
    case "invalid_arguments":
    case "invalid_configuration":
    case "invalid_input":
      return cliError("invalid_arguments", error.message)
    case "operation_refused":
      return cliError(
        "refused",
        error.refusalMessage ??
          (error.refusalCode === undefined
            ? `The Gateway refused ${error.operationId ?? "the request"}.`
            : `The Gateway refused it: ${error.refusalCode}.`),
      )
    default:
      return cliError("failed", error.message)
  }
}

export function asCliError(error: Error, gatewayUrl?: string) {
  if (error instanceof OuterCliError) return error
  if (error instanceof ApiClientError)
    return fromApiClientError(error, gatewayUrl)
  return cliError("failed", error.message || "The command failed.")
}

export class CliExitCode extends Context.Service<
  CliExitCode,
  Ref.Ref<number>
>()("@outer/cli/CliExitCode") {}

export const setExitCode = (code: number) =>
  Effect.gen(function* () {
    const exit = yield* CliExitCode
    yield* Ref.set(exit, code)
  })

const line = (text: string) => (text.endsWith("\n") ? text : `${text}\n`)

export const writeOut = (text: string) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    yield* Stream.make(line(text)).pipe(Stream.run(stdio.stdout()))
  }).pipe(Effect.orElseSucceed(() => undefined))

export const writeErr = (text: string) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    yield* Stream.make(line(text)).pipe(Stream.run(stdio.stderr()))
  }).pipe(Effect.orElseSucceed(() => undefined))

export const writeJson = (value: Schema.Json) => writeOut(JSON.stringify(value))

export const interactive = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  return yield* stdio.stdinIsTerminal
})

export function colorEnabled(
  environment: Readonly<Record<string, string | undefined>>,
) {
  return Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const terminal = yield* stdio.stdoutIsTerminal
    return terminal && environment.NO_COLOR === undefined
  })
}

export function dim(text: string, enabled: boolean) {
  return enabled ? `\u001b[2m${text}\u001b[22m` : text
}

export function bold(text: string, enabled: boolean) {
  return enabled ? `\u001b[1m${text}\u001b[22m` : text
}
