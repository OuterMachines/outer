import { COMPUTER_TLS_SERVER_NAME } from "@outer/gate/contracts/computer-addresses"
import { CONTRACT_REVISION_HEADER } from "@outer/gate/contracts/contract-revision"
import { Effect, Option, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  driverError,
  type OperationSchemas,
} from "#environment-driver/contracts"
import { pinnedCertificate } from "#environment-driver/gateway-read"
import { selectJson } from "#environment-driver/selection"

const LOCAL_SECRET_HEADER = "x-outer-local-bootstrap-secret"
const BODY_BYTES = 1_048_576
const TEXT_CHARACTERS = 4_096
const DEFAULT_TIMEOUT_MS = 30_000

type AddressRequest = (typeof OperationSchemas)["env.request"]["Type"]

type ScriptedTailnetDevices = {
  readonly certificateAuthorityPem: string
  readonly devices: ReadonlyArray<{
    readonly label: string
    readonly proxy: string
    readonly authorization: string
  }>
}

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function connection(
  value: AddressRequest,
  origin: string,
  tailnet: ScriptedTailnetDevices | undefined,
) {
  return Effect.gen(function* () {
    const https = origin.startsWith("https://")
    if (value.pin !== undefined && value.via !== undefined)
      return yield* driverError(
        "invalid_input",
        "A request is checked against a pin or reached from a scripted tailnet device, not both.",
      )
    if (!https && (value.pin !== undefined || value.via !== undefined))
      return yield* driverError(
        "invalid_input",
        "A pin and a scripted tailnet device apply to an https address.",
      )
    if (value.pin !== undefined)
      return {
        tls: {
          ca: yield* pinnedCertificate(origin, value.pin),
          serverName: COMPUTER_TLS_SERVER_NAME,
        },
      }
    if (value.via !== undefined) {
      const device = tailnet?.devices.find(
        (candidate) => candidate.label === value.via,
      )
      if (tailnet === undefined || device === undefined)
        return yield* driverError(
          "invalid_input",
          "This environment does not serve a scripted tailnet; start it with tailnet.",
        )
      return {
        tls: { ca: tailnet.certificateAuthorityPem },
        proxy: {
          url: device.proxy,
          headers: { "proxy-authorization": device.authorization },
        },
      }
    }
    if (https)
      return yield* driverError(
        "invalid_input",
        "An https address needs the pin of the certificate it serves, or a scripted tailnet device to reach it from.",
      )
    return {}
  })
}

export function pairedAppReach(
  value: (typeof OperationSchemas)["env.pair-app"]["Type"],
  tailnet: ScriptedTailnetDevices | undefined,
) {
  return Effect.gen(function* () {
    const https = value.address?.startsWith("https://") === true
    if (value.via === undefined) {
      if (https)
        return yield* driverError(
          "invalid_input",
          "An app pairs at an https address only from a scripted tailnet device named with via.",
        )
      return {}
    }
    if (!https)
      return yield* driverError(
        "invalid_input",
        "An app reaches a computer from a scripted tailnet device at that computer's https address.",
      )
    const device = tailnet?.devices.find(
      (candidate) => candidate.label === value.via,
    )
    if (tailnet === undefined || device === undefined)
      return yield* driverError(
        "invalid_input",
        "This environment does not serve a scripted tailnet; start it with tailnet.",
      )
    return {
      tls: { ca: tailnet.certificateAuthorityPem },
      proxy: {
        url: device.proxy,
        headers: { "proxy-authorization": device.authorization },
      },
    } satisfies BunFetchRequestInit
  })
}

export function requestAtAddress(input: {
  readonly value: AddressRequest
  readonly gatewayOrigin: string
  readonly localSecret: string
  readonly tailnet: ScriptedTailnetDevices | undefined
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const value = input.value
      const origin = new URL(value.address ?? input.gatewayOrigin).origin
      const url = new URL(value.path, origin)
      if (url.origin !== origin)
        return yield* driverError(
          "invalid_input",
          "env request sends one path to one address.",
        )
      const reach = yield* connection(value, origin, input.tailnet)
      let request = HttpClientRequest.make(value.method)(url.href)
      if (value.localSecret === true)
        request = request.pipe(
          HttpClientRequest.setHeader(LOCAL_SECRET_HEADER, input.localSecret),
        )
      if (value.origin === true)
        request = request.pipe(HttpClientRequest.setHeader("origin", origin))
      if (value.contractRevision !== undefined)
        request = request.pipe(
          HttpClientRequest.setHeader(
            CONTRACT_REVISION_HEADER,
            String(value.contractRevision),
          ),
        )
      if (value.body !== undefined)
        request = request.pipe(
          HttpClientRequest.bodyText(
            JSON.stringify(value.body),
            "application/json",
          ),
        )
      const init: BunFetchRequestInit = {
        redirect: "manual",
        credentials: "omit",
        timeout: value.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...reach,
      }
      const client = yield* HttpClient.HttpClient
      const response = yield* client.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, init),
        Effect.mapError((cause) =>
          driverError(
            "operation_failed",
            `${origin} could not be reached: ${String(cause)}`,
          ),
        ),
      )
      const chunks: Array<Uint8Array> = []
      let size = 0
      yield* response.stream.pipe(
        Stream.runForEach((chunk) =>
          Effect.gen(function* () {
            size += chunk.byteLength
            if (size > BODY_BYTES)
              return yield* driverError(
                "limit_exceeded",
                `${origin} answered with more than ${BODY_BYTES} bytes.`,
              )
            chunks.push(chunk)
            return yield* Effect.void
          }),
        ),
        Effect.mapError((cause) =>
          cause._tag === "DriverError"
            ? cause
            : driverError(
                "operation_failed",
                `${origin} did not finish its answer: ${String(cause)}`,
              ),
        ),
      )
      const text = new TextDecoder().decode(Buffer.concat(chunks))
      const result: Schema.Json = {
        status: response.status,
        address: origin,
        ...(value.via === undefined ? {} : { via: value.via }),
        body: Option.getOrElse(decodeJsonText(text), () =>
          text.slice(0, TEXT_CHARACTERS),
        ),
      }
      return value.select === undefined
        ? result
        : yield* selectJson(result, value.select)
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: `${(input.value.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 1_000} millis`,
      orElse: () =>
        Effect.fail(
          driverError(
            "operation_failed",
            "The address did not answer within the request's deadline.",
          ),
        ),
    }),
  )
}
