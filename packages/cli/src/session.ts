import { invokeApiOperation, type ApiClientError } from "@outer/api-client"
import { clientConfigFile, selectedProfile } from "@outer/api-client/profiles"
import {
  loadApiConnection,
  loadApiCredential,
} from "@outer/api-client/configuration"
import { Clock, Effect, FileSystem, Option, Schema } from "effect"
import { asCliError, cliError, NOT_SIGNED_IN } from "#cli/output"

export type SessionOptions = {
  readonly profile: string | undefined
  readonly gateway: string | undefined
  readonly report: string | undefined
}

type CliEnvironment = Readonly<Record<string, string | undefined>>

type ReportLine = {
  readonly at: string
  readonly operation: string
  readonly ok: boolean
  readonly status: number | null
  readonly code: string | null
  readonly durationMs: number
}

const EnvelopeSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Json,
})

function dataOf(body: Schema.Json) {
  return Option.match(Schema.decodeUnknownOption(EnvelopeSchema)(body), {
    onNone: () => body,
    onSome: (envelope) => envelope.data,
  })
}

function appendReport(report: string | undefined, line: ReportLine) {
  if (report === undefined) return Effect.void
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(report, `${JSON.stringify(line)}\n`, {
      flag: "a",
      mode: 0o600,
    })
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function recordCall(
  report: string | undefined,
  entry: {
    readonly operation: string
    readonly startedAt: number
    readonly ok: boolean
    readonly status: number | null
    readonly code: string | null
  },
) {
  return Effect.gen(function* () {
    const endedAt = yield* Clock.currentTimeMillis
    yield* appendReport(report, {
      at: new Date(entry.startedAt).toISOString(),
      operation: entry.operation,
      ok: entry.ok,
      status: entry.status,
      code: entry.code,
      durationMs: endedAt - entry.startedAt,
    })
  })
}

export function loadSession(input: {
  readonly options: SessionOptions
  readonly environment: CliEnvironment
}) {
  return Effect.gen(function* () {
    const userId = process.getuid?.()
    const profile = yield* selectedProfile(
      input.options.profile,
      input.environment,
    )
    const file = yield* clientConfigFile({
      explicit: undefined,
      profile,
      environment: input.environment,
    })
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))))
      return yield* cliError("not_signed_in", NOT_SIGNED_IN)
    const connection = yield* loadApiConnection({
      file,
      userId,
      gatewayOverride: input.options.gateway,
    })
    const credential = yield* loadApiCredential(connection, userId)
    const call = (operationId: string, request: Schema.Json = {}) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        return yield* invokeApiOperation({
          operationId,
          input: request,
          connection,
          credential,
        }).pipe(
          Effect.tap((result) =>
            recordCall(input.options.report, {
              operation: operationId,
              startedAt,
              ok: true,
              status: result.status,
              code: null,
            }),
          ),
          Effect.tapError((error: ApiClientError) =>
            recordCall(input.options.report, {
              operation: operationId,
              startedAt,
              ok: false,
              status: error.status ?? null,
              code: error.refusalCode ?? error.code,
            }),
          ),
          Effect.map((result) => dataOf(result.data)),
          Effect.mapError((error) => asCliError(error, connection.gatewayUrl)),
        )
      })
    const token =
      credential.kind === "computer_local_owner_session" ||
      credential.kind === "fleet_device"
        ? credential.token
        : undefined
    return {
      profile,
      connection,
      credential,
      token,
      call,
      report: input.options.report,
    }
  }).pipe(Effect.mapError(asCliError))
}

export type Session = Effect.Success<ReturnType<typeof loadSession>>

export function decodeData<
  S extends Schema.Top & { readonly DecodingServices: never },
>(schema: S, data: Schema.Json) {
  return Schema.decodeUnknownEffect(schema)(data).pipe(
    Effect.mapError(() =>
      cliError("failed", "The Gateway answered in an unexpected shape."),
    ),
  )
}
