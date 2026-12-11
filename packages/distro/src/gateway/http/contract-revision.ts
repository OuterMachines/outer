import {
  CONTRACT_DIGEST,
  CONTRACT_DIGEST_HEADER,
  CONTRACT_REVISION,
  CONTRACT_REVISION_HEADER,
  CONTRACT_REVISION_REFUSED_STATUS,
  type ContractRevisionRefusal,
  contractRevisionVerdict,
  parseContractRevision,
} from "@outer/gate/contracts/contract-revision"
import {
  type ContractChain,
  type ContractHttpRoute,
  contractChain,
  contractHttpRoute,
  isContractEventStream,
  makeContractEventStreamTranslator,
  translateContractValue,
} from "@outer/gate/contracts/contract-translation"
import {
  carryRequestEntrance,
  type GatewayHttpServerOptions,
} from "@outer/gate/http"
import { ByteSize, Effect, Option, Schema, Stream } from "effect"
import { HttpBody, HttpServerRequest, HttpServerResponse } from "effect/http"
import { jsonResponse } from "#outer/gateway/http/responses"

const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function answered(response: HttpServerResponse.HttpServerResponse) {
  const revised = HttpServerResponse.setHeader(
    response,
    CONTRACT_REVISION_HEADER,
    String(CONTRACT_REVISION),
  )
  return CONTRACT_DIGEST === null
    ? revised
    : HttpServerResponse.setHeader(
        revised,
        CONTRACT_DIGEST_HEADER,
        CONTRACT_DIGEST,
      )
}

export function echoRequestId(
  request: HttpServerRequest.HttpServerRequest,
  response: HttpServerResponse.HttpServerResponse,
) {
  const requestId = request.headers["x-request-id"]?.trim()
  return requestId
    ? HttpServerResponse.setHeader(response, "x-request-id", requestId)
    : response
}

function refusedBody(refusal: ContractRevisionRefusal) {
  return {
    _tag: "OuterContractRevisionRefused",
    name: "OuterContractRevisionRefused",
    code: refusal.code,
    data: refusal,
  }
}

function contractRevisionRefusedResponse(
  request: HttpServerRequest.HttpServerRequest,
  options: GatewayHttpServerOptions,
  refusal: ContractRevisionRefusal,
) {
  return echoRequestId(
    request,
    answered(
      jsonResponse(
        request,
        options,
        refusedBody(refusal),
        CONTRACT_REVISION_REFUSED_STATUS,
      ),
    ),
  )
}

export function contractRevisionRefusedSocketResponse(
  refusal: ContractRevisionRefusal,
) {
  return answered(
    HttpServerResponse.jsonUnsafe(refusedBody(refusal), {
      status: CONTRACT_REVISION_REFUSED_STATUS,
    }),
  )
}

function isJson(contentType: string | undefined) {
  return contentType?.toLowerCase().includes("json") === true
}

const MAX_CONTRACT_UPGRADE_BODY_BYTES = 16 * 1024 * 1024

function upgradedRequest(
  request: HttpServerRequest.HttpServerRequest,
  chain: ContractChain,
  message: string,
) {
  return Effect.gen(function* () {
    const text = yield* request.text.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.bytes(MAX_CONTRACT_UPGRADE_BODY_BYTES),
      ),
    )
    const decoded = decodeJsonText(text)
    const body = Option.isSome(decoded)
      ? JSON.stringify(translateContractValue(chain, decoded.value))
      : text
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(
        ([name]) => name.toLowerCase() !== "content-length",
      ),
    )
    return carryRequestEntrance(
      request,
      HttpServerRequest.fromWeb(
        new Request(request.originalUrl, {
          method: request.method,
          headers,
          body,
        }),
      ).modify({ url: request.url, remoteAddress: request.remoteAddress }),
    )
  }).pipe(
    Effect.withSpan("gateway.contract.http", {
      attributes: { message, direction: "request", chain: chain.id },
    }),
  )
}

function downgradedEventStream(
  response: HttpServerResponse.HttpServerResponse,
  body: HttpBody.Stream,
  chain: ContractChain,
  message: string,
) {
  return Effect.sync(() => {
    const translator = makeContractEventStreamTranslator(chain)
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    return HttpServerResponse.setBody(
      response,
      HttpBody.stream(
        body.stream.pipe(
          Stream.map((chunk) =>
            encoder.encode(
              translator.push(decoder.decode(chunk, { stream: true })),
            ),
          ),
          Stream.concat(
            Stream.sync(() =>
              encoder.encode(
                translator.push(decoder.decode()) + translator.end(),
              ),
            ),
          ),
          Stream.filter((chunk) => chunk.byteLength > 0),
        ),
        body.contentType,
      ),
    )
  }).pipe(
    Effect.withSpan("gateway.contract.http", {
      attributes: { message, direction: "response", chain: chain.id },
    }),
  )
}

function downgradedResponse(
  response: HttpServerResponse.HttpServerResponse,
  chain: ContractChain,
  route: ContractHttpRoute,
) {
  const body = response.body
  const { message, responseAt: at } = route
  if (response.status < 200 || response.status >= 300)
    return Effect.succeed(response)
  if (route.streamed)
    return body._tag === "Stream" && isContractEventStream(body.contentType)
      ? downgradedEventStream(response, body, chain, message)
      : Effect.succeed(response)
  if (body._tag !== "Uint8Array" || !isJson(body.contentType))
    return Effect.succeed(response)
  return Effect.sync(() => {
    const decoded = decodeJsonText(new TextDecoder().decode(body.body))
    return Option.isSome(decoded)
      ? HttpServerResponse.setBody(
          response,
          HttpBody.text(
            JSON.stringify(translateContractValue(chain, decoded.value, at)),
            body.contentType,
          ),
        )
      : response
  }).pipe(
    Effect.withSpan("gateway.contract.http", {
      attributes: { message, direction: "response", chain: chain.id },
    }),
  )
}

export function withContractRevision<E, R>(
  input: {
    readonly request: HttpServerRequest.HttpServerRequest
    readonly options: GatewayHttpServerOptions
    readonly pathname: string
  },
  handle: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> {
  if (input.options.webhooksOnly) return handle(input.request)
  const verdict = contractRevisionVerdict(
    parseContractRevision(input.request.headers[CONTRACT_REVISION_HEADER]),
  )
  if (verdict.kind === "same")
    return handle(input.request).pipe(Effect.map(answered))
  if (verdict.kind === "refuse")
    return Effect.succeed(
      contractRevisionRefusedResponse(
        input.request,
        input.options,
        verdict.refusal,
      ),
    )
  const route = contractHttpRoute({
    method: input.request.method,
    pathname: input.pathname,
  })
  if (route === null) return handle(input.request).pipe(Effect.map(answered))
  const requestChain = contractChain({
    message: route.message,
    direction: "request",
    from: verdict.app,
    to: CONTRACT_REVISION,
  })
  const responseChain = contractChain({
    message: route.message,
    direction: "response",
    from: CONTRACT_REVISION,
    to: verdict.app,
  })
  return Effect.gen(function* () {
    const request =
      requestChain !== null && isJson(input.request.headers["content-type"])
        ? yield* upgradedRequest(
            input.request,
            requestChain,
            route.message,
          ).pipe(Effect.orElseSucceed(() => input.request))
        : input.request
    const response = yield* handle(request)
    return answered(
      responseChain === null
        ? response
        : yield* downgradedResponse(response, responseChain, route),
    )
  })
}
