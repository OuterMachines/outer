import {
  CONTRACT_OLDEST_REVISION,
  CONTRACT_REVISION,
  CONTRACT_REVISION_HEADER,
  CONTRACT_REVISION_REFUSED_STATUS,
  type ContractRevisionRefusal,
  ContractRevisionRefusalSchema,
  ContractRevisionRefusedBodySchema,
  parseContractRevision,
} from "@outer/gate/contracts/contract-revision"
import {
  type ContractChain,
  contractChain,
  contractHttpRoute,
  isContractEventStream,
  makeContractEventStreamTranslator,
  translateContractValue,
} from "@outer/gate/contracts/contract-translation"
import { Data, Option, Schema } from "effect"
import type { SdkBoundaryValue } from "#gate/boundary-values"

export class OuterContractUpdateRequired extends Data.TaggedError(
  "OuterContractUpdateRequired",
)<ContractRevisionRefusal> {}

const gatewayRevisions = new Map<string, number>()
const contractFetches = new WeakSet<typeof fetch>()
const gatewayVersionPath = "/gateway/version"

const decodeRefusedBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(ContractRevisionRefusedBodySchema),
)
const decodeJsonText = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

function gatewayHost(url: string | URL): string {
  return new URL(url).host
}

function rememberGatewayRevision(url: string | URL, revision: number) {
  gatewayRevisions.set(gatewayHost(url), revision)
}

function refusedLocally(url: URL): boolean {
  const gateway = gatewayRevisions.get(gatewayHost(url))
  return gateway !== undefined && gateway < CONTRACT_OLDEST_REVISION
}

async function relearnGatewayRevision(
  fetchImpl: typeof fetch,
  url: URL,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetchImpl(
    new URL(gatewayVersionPath, url.origin).toString(),
    { method: "GET", signal },
  )
  await response.body?.cancel()
  const answered = parseContractRevision(
    response.headers.get(CONTRACT_REVISION_HEADER),
  )
  if (Option.isSome(answered)) rememberGatewayRevision(url, answered.value)
}

export function contractRevisionToSpeak(url: string | URL): number {
  const gateway = gatewayRevisions.get(gatewayHost(url))
  if (gateway === undefined || gateway >= CONTRACT_REVISION)
    return CONTRACT_REVISION
  if (gateway >= CONTRACT_OLDEST_REVISION) return gateway
  throw new OuterContractUpdateRequired({
    code: "update_gateway",
    message: `This app speaks contract revisions ${CONTRACT_OLDEST_REVISION} to ${CONTRACT_REVISION} and the Gateway speaks revision ${gateway}; update the Gateway.`,
    appRevision: CONTRACT_REVISION,
    gatewayRevision: gateway,
    oldestRevision: CONTRACT_OLDEST_REVISION,
  })
}

export function contractRefusalOf(
  value: SdkBoundaryValue,
): OuterContractUpdateRequired | null {
  const refusal = Schema.decodeUnknownOption(ContractRevisionRefusalSchema)(
    value,
  )
  return Option.isSome(refusal)
    ? new OuterContractUpdateRequired(refusal.value)
    : null
}

function isJson(contentType: string | null) {
  return contentType?.toLowerCase().includes("json") === true
}

function translatedText(
  text: string,
  chain: ContractChain,
  at: ReadonlyArray<string>,
): string {
  const decoded = decodeJsonText(text)
  return Option.isSome(decoded)
    ? JSON.stringify(translateContractValue(chain, decoded.value, at))
    : text
}

function translatedResponse(
  response: Response,
  body: string | ReadableStream<Uint8Array>,
): Response {
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function translatedEventStream(
  body: ReadableStream<Uint8Array>,
  chain: ContractChain,
): ReadableStream<Uint8Array> {
  const translator = makeContractEventStreamTranslator(chain)
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const enqueue = (
    controller: TransformStreamDefaultController<Uint8Array>,
    text: string,
  ) => {
    if (text.length > 0) controller.enqueue(encoder.encode(text))
  }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        enqueue(
          controller,
          translator.push(decoder.decode(chunk, { stream: true })),
        )
      },
      flush(controller) {
        enqueue(
          controller,
          translator.push(decoder.decode()) + translator.end(),
        )
      },
    }),
  )
}

export function outerContractFetch(fetchImpl: typeof fetch): typeof fetch {
  if (contractFetches.has(fetchImpl)) return fetchImpl
  const contractFetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const original =
        input instanceof Request
          ? init === undefined
            ? input
            : new Request(input, init)
          : new Request(input instanceof URL ? input.toString() : input, init)
      const body =
        original.method === "GET" ||
        original.method === "HEAD" ||
        original.body === null
          ? null
          : isJson(original.headers.get("content-type"))
            ? await original.text()
            : await original.arrayBuffer()
      const url = new URL(original.url)
      const send = async (revision: number): Promise<Response> => {
        const headers = new Headers(original.headers)
        headers.set(CONTRACT_REVISION_HEADER, String(revision))
        const route =
          revision === CONTRACT_REVISION
            ? null
            : contractHttpRoute({
                method: original.method,
                pathname: url.pathname,
              })
        const requestChain =
          route === null ||
          typeof body !== "string" ||
          !isJson(headers.get("content-type"))
            ? null
            : contractChain({
                message: route.message,
                direction: "request",
                from: CONTRACT_REVISION,
                to: revision,
              })
        const response = await fetchImpl(
          new Request(original.url, {
            method: original.method,
            headers,
            body:
              requestChain === null || typeof body !== "string"
                ? body
                : translatedText(body, requestChain, []),
            signal: original.signal,
            redirect: original.redirect,
            credentials: original.credentials,
          }),
        )
        const answered = parseContractRevision(
          response.headers.get(CONTRACT_REVISION_HEADER),
        )
        if (Option.isSome(answered))
          rememberGatewayRevision(url, answered.value)
        const contentType = response.headers.get("content-type")
        const responseChain =
          route === null ||
          !response.ok ||
          !(route.streamed
            ? isContractEventStream(contentType)
            : isJson(contentType))
            ? null
            : contractChain({
                message: route.message,
                direction: "response",
                from: revision,
                to: CONTRACT_REVISION,
              })
        if (responseChain === null || route === null) return response
        if (route.streamed)
          return response.body === null
            ? response
            : translatedResponse(
                response,
                translatedEventStream(response.body, responseChain),
              )
        return translatedResponse(
          response,
          translatedText(
            await response.text(),
            responseChain,
            route.responseAt,
          ),
        )
      }
      const refusalIn = async (response: Response) => {
        if (response.status !== CONTRACT_REVISION_REFUSED_STATUS) return null
        const decoded = Option.getOrNull(
          decodeRefusedBody(await response.clone().text()),
        )
        if (decoded !== null) {
          await response.body?.cancel().catch(() => undefined)
        }
        return decoded
      }
      if (refusedLocally(url))
        await relearnGatewayRevision(fetchImpl, url, original.signal)
      const response = await send(contractRevisionToSpeak(url))
      const refused = await refusalIn(response)
      if (refused === null) return response
      if (
        refused.data.code !== "update_gateway" ||
        refused.data.gatewayRevision >= CONTRACT_REVISION
      )
        throw new OuterContractUpdateRequired(refused.data)
      rememberGatewayRevision(url, refused.data.gatewayRevision)
      const retried = await send(contractRevisionToSpeak(url))
      const refusedAgain = await refusalIn(retried)
      if (refusedAgain === null) return retried
      throw new OuterContractUpdateRequired(refusedAgain.data)
    },
    { preconnect: fetchImpl.preconnect },
  )
  contractFetches.add(contractFetch)
  return contractFetch
}
