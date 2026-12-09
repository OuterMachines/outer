import { FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS } from "@outer/gate/contracts/fleet-app-route"
import { Effect, Schema, Stdio, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { API_CHANGE_DEADLINE_MS, invokeApiOperation } from "#api-client/client"
import {
  loadApiConnection,
  loadApiCredential,
  loadApiBrokerTransport,
  loadResidentApiContext,
} from "#api-client/configuration"
import {
  API_CLIENT_MAX_INPUT_BYTES,
  API_CLIENT_PROTOCOL_VERSION,
} from "#api-client/contracts"
import {
  ApiClientError,
  apiClientError,
  apiClientExitCode,
} from "#api-client/errors"
import {
  apiInventory,
  apiInventoryDigest,
  apiOperation,
  describeApiOperation,
} from "#api-client/inventory"
import { clientConfigFile } from "#api-client/profiles"
import { selectJson } from "#api-client/selection"
import { ApiBrokerTransport, apiRequestDeadline } from "#api-client/transport"
import * as BunServices from "@outer/utils/bun-services"

const CommandSchema = Schema.Literals(["list", "describe", "invoke", "help"])
const OPTIONS = new Set([
  "--connection",
  "--gateway",
  "--input",
  "--correlation-id",
  "--timeout-ms",
  "--contract-revision",
  "--select",
  "--from",
])

export function parseApiArguments(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const command = yield* Schema.decodeUnknownEffect(CommandSchema)(
      argv[0] === "--help" ? "help" : argv[0],
    )
    const needsOperation = command === "describe" || command === "invoke"
    const operationId = needsOperation ? argv[1] : undefined
    if (needsOperation && (!operationId || operationId.startsWith("--")))
      return yield* apiClientError(
        "invalid_arguments",
        "Describe and invoke require one stable operation identifier.",
      )
    const options = new Map<string, string>()
    for (let index = needsOperation ? 2 : 1; index < argv.length; index += 2) {
      const name = argv[index]
      const value = argv[index + 1]
      if (
        !name ||
        !OPTIONS.has(name) ||
        options.has(name) ||
        !value ||
        value.startsWith("--")
      )
        return yield* apiClientError(
          "invalid_arguments",
          "An option is unknown, duplicated, or missing its value.",
        )
      options.set(name, value)
    }
    if (command !== "invoke" && options.size > 0)
      return yield* apiClientError(
        "invalid_arguments",
        "Only invoke accepts connection, input, and request options.",
      )
    const timeoutText = options.get("--timeout-ms")
    const timeoutMs =
      timeoutText === undefined ? undefined : Number(timeoutText)
    if (
      timeoutText !== undefined &&
      (timeoutMs === undefined ||
        !/^[0-9]+$/.test(timeoutText) ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > API_CHANGE_DEADLINE_MS)
    )
      return yield* apiClientError(
        "invalid_arguments",
        `The command deadline must be between 1 and ${API_CHANGE_DEADLINE_MS} milliseconds.`,
      )
    const revisionText = options.get("--contract-revision")
    if (revisionText !== undefined && !/^[0-9]{1,15}$/.test(revisionText))
      return yield* apiClientError(
        "invalid_arguments",
        "The contract revision must be a whole number.",
      )
    const contractRevision =
      revisionText === undefined ? undefined : Number(revisionText)
    const select = options.get("--select")
    const fromText = options.get("--from")
    if (select !== undefined && select !== "" && !select.startsWith("/"))
      return yield* apiClientError(
        "invalid_arguments",
        "The selection must be a JSON pointer.",
      )
    if (
      fromText !== undefined &&
      (select === undefined || !/^[0-9]{1,9}$/.test(fromText))
    )
      return yield* apiClientError(
        "invalid_arguments",
        "--from pages the first * of --select and must be a whole number.",
      )
    const from = fromText === undefined ? undefined : Number(fromText)
    return {
      command,
      operationId,
      options,
      timeoutMs,
      contractRevision,
      select,
      from,
    }
  }).pipe(
    Effect.mapError((failure) =>
      failure instanceof ApiClientError
        ? failure
        : apiClientError(
            "invalid_arguments",
            "Use outer api list, describe <operation-id>, or invoke <operation-id>; see outer api help.",
          ),
    ),
  )
}

function readInput(value: string) {
  return Effect.scoped(
    Effect.gen(function* () {
      let text = value
      if (value === "-") {
        const stdio = yield* Stdio.Stdio
        const chunks: Array<Uint8Array> = []
        let size = 0
        yield* stdio.stdin.pipe(
          Stream.runForEach((chunk) =>
            Effect.gen(function* () {
              size += chunk.byteLength
              if (size > API_CLIENT_MAX_INPUT_BYTES)
                return yield* apiClientError(
                  "invalid_input",
                  "JSON input exceeds the one-megabyte limit.",
                )
              chunks.push(chunk)
              return yield* Effect.void
            }),
          ),
        )
        const bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) {
          bytes.set(chunk, offset)
          offset += chunk.byteLength
        }
        text = new TextDecoder().decode(bytes)
      }
      if (
        new TextEncoder().encode(text).byteLength > API_CLIENT_MAX_INPUT_BYTES
      )
        return yield* apiClientError(
          "invalid_input",
          "JSON input exceeds the one-megabyte limit.",
        )
      return yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Json),
      )(text)
    }),
  ).pipe(
    Effect.mapError(() =>
      apiClientError(
        "invalid_input",
        "Input must be one bounded JSON object from --input JSON or --input -.",
      ),
    ),
  )
}

function connectionFile(input: {
  readonly explicit: string | undefined
  readonly environment: Readonly<Record<string, string | undefined>>
}) {
  return clientConfigFile(input)
}

const MANAGED_CREDENTIAL_KINDS: ReadonlySet<string> = new Set([
  "managed_workload_handle",
  "managed_workload",
])

const managedWorkloadRefusedOperations: ReadonlySet<string> = new Set(
  FLEET_VIRTUAL_ENDPOINT_ROUTE_CLASSIFICATIONS.filter(
    (classification) =>
      !classification.principalModes.some(
        (mode) => mode === "gateway_managed_app",
      ),
  ).map((classification) => classification.operationId),
)

function listsForManagedWorkload(input: {
  readonly parsed: Effect.Success<ReturnType<typeof parseApiArguments>>
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly userId: number | undefined
}) {
  return Effect.gen(function* () {
    if (input.environment.OUTER_API_PROCESS_CONTEXT) return true
    const connection = yield* loadApiConnection({
      file: yield* connectionFile({
        explicit: input.parsed.options.get("--connection"),
        environment: input.environment,
      }),
      userId: input.userId,
    })
    const credential = yield* loadApiCredential(connection, input.userId)
    return MANAGED_CREDENTIAL_KINDS.has(credential.kind)
  }).pipe(Effect.orElseSucceed(() => false))
}

export function executeApiCli(input: {
  readonly argv: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly userId: number | undefined
}) {
  return Effect.gen(function* () {
    const parsed = yield* parseApiArguments(input.argv)
    if (parsed.command === "help")
      return {
        schemaVersion: API_CLIENT_PROTOCOL_VERSION,
        ok: true,
        commands: [
          "outer api list",
          "outer api describe <operation-id>",
          "outer api invoke <operation-id> --input <JSON|-> [--select /pointer] [--from N]",
        ],
        options: [...OPTIONS],
        connectionPrecedence: [
          "--connection",
          "OUTER_PROFILE",
          "OUTER_CLIENT_CONFIG",
          "$XDG_CONFIG_HOME/outer/client.json",
          "$HOME/.config/outer/client.json",
        ],
        inputFields: ["path", "query", "headers", "body"],
        documentation: "packages/api-client/README.md",
      }
    const digest = yield* apiInventoryDigest(apiInventory)
    if (parsed.command === "list") {
      const managed = yield* listsForManagedWorkload({
        parsed,
        environment: input.environment,
        userId: input.userId,
      })
      return {
        schemaVersion: API_CLIENT_PROTOCOL_VERSION,
        ok: true,
        inventoryDigest: digest,
        operations: apiInventory.operations
          .filter(
            ({ operationId }) =>
              !managed || !managedWorkloadRefusedOperations.has(operationId),
          )
          .map(({ operationId, method, path, requestMediaType }) => ({
            operationId,
            method,
            path,
            requestMediaType,
          })),
      }
    }
    if (parsed.operationId === undefined)
      return yield* apiClientError(
        "invalid_arguments",
        "A stable operation identifier is required.",
      )
    yield* apiOperation(parsed.operationId)
    if (parsed.command === "describe")
      return {
        schemaVersion: API_CLIENT_PROTOCOL_VERSION,
        ok: true,
        inventoryDigest: digest,
        operation: yield* describeApiOperation(parsed.operationId),
      }
    const operationId = parsed.operationId
    return yield* Effect.gen(function* () {
      const residentContext = input.environment.OUTER_API_PROCESS_CONTEXT
        ? yield* loadResidentApiContext({
            file: input.environment.OUTER_API_PROCESS_CONTEXT,
            userId: input.userId,
          })
        : undefined
      if (residentContext && parsed.options.has("--connection"))
        return yield* apiClientError(
          "invalid_configuration",
          "The conversation process uses its active Attempt connection.",
        )
      const connection = yield* loadApiConnection({
        file:
          residentContext?.connectionFile ??
          (yield* connectionFile({
            explicit: parsed.options.get("--connection"),
            environment: input.environment,
          })),
        gatewayOverride: parsed.options.get("--gateway"),
        userId: input.userId,
      })
      const credential = yield* loadApiCredential(connection, input.userId)
      const broker = yield* loadApiBrokerTransport(connection)
      if (
        residentContext !== undefined &&
        (credential.kind !== "managed_workload_handle" ||
          credential.taskId !== residentContext.taskId)
      )
        return yield* apiClientError(
          "credential_unavailable",
          "This conversation process requires its protected managed handle.",
        )
      const invocation = invokeApiOperation({
        operationId,
        input: yield* readInput(parsed.options.get("--input") ?? "{}"),
        connection,
        credential,
        correlationId: parsed.options.get("--correlation-id"),
        timeoutMs: parsed.timeoutMs,
        contractRevision: parsed.contractRevision,
      })
      const result = yield* broker
        ? invocation.pipe(Effect.provideService(ApiBrokerTransport, broker))
        : invocation
      const select = parsed.select
      if (select === undefined) return result
      return yield* selectJson(result, select, parsed.from).pipe(
        Effect.mapError((failure) =>
          apiClientError(
            failure.reason === "limit_exceeded"
              ? "response_too_large"
              : "invalid_arguments",
            failure.message,
          ),
        ),
      )
    }).pipe(
      apiRequestDeadline(
        parsed.timeoutMs ?? API_CHANGE_DEADLINE_MS,
        parsed.operationId ?? "The API command",
      ),
    )
  }).pipe(
    Effect.match({
      onFailure: (failure) => {
        const error =
          failure instanceof ApiClientError
            ? failure
            : apiClientError(
                "transport_unavailable",
                "The API client could not complete the command.",
              )
        return {
          exitCode: apiClientExitCode(error),
          output: {
            schemaVersion: API_CLIENT_PROTOCOL_VERSION,
            ok: false,
            error: {
              code: error.code,
              message: error.message,
              status: error.status,
              operationId: error.operationId,
              correlationId: error.correlationId,
              refusalCode: error.refusalCode,
              refusalMessage: error.refusalMessage,
            },
          },
        }
      },
      onSuccess: (output) => ({ exitCode: 0, output }),
    }),
  )
}

export function runApiCli(argv: ReadonlyArray<string>) {
  return executeApiCli({
    argv,
    environment: process.env,
    userId: process.getuid?.(),
  }).pipe(
    Effect.flatMap((result) =>
      Effect.gen(function* () {
        const stdio = yield* Stdio.Stdio
        yield* Stream.make(`${JSON.stringify(result.output)}\n`).pipe(
          Stream.run(stdio.stdout()),
        )
        process.exitCode = result.exitCode
      }),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(BunServices.layer),
  )
}
