import http from "node:http"
import https from "node:https"
import { Effect } from "effect"
import {
  type DriverError,
  driverError,
  type OperationSchemas,
} from "#environment-driver/contracts"

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
])
const HOPS = 12
const BODY_BYTES = 1_048_576
const DEFAULT_TIMEOUT_MS = 30_000
const SELF_SUBMITTING_FORM = "document.forms[0].submit()"
const FORM = /<form\b([^>]*)>([\s\S]*?)<\/form\s*>/iu
const INPUT = /<input\b([^>]*)>/giu
const ATTRIBUTE =
  /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu
const TITLE = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu
const ENTITY = /&(?:amp|lt|gt|quot|#39);/gu
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
])

type Browse = (typeof OperationSchemas)["env.browse"]["Type"]

type BrowsedSites = {
  readonly certificateAuthorityPem: string
  readonly sites: ReadonlyArray<{
    readonly hostname: string
    readonly port: number
  }>
}

type BrowserRequest = {
  readonly method: "GET" | "POST"
  readonly url: URL
  readonly form: string | undefined
}

type Reach =
  | { readonly kind: "site"; readonly port: number; readonly ca: string }
  | { readonly kind: "gateway" }

type Answer = {
  readonly status: number
  readonly location: string | undefined
  readonly contentType: string
  readonly body: string
}

type Hop = {
  readonly method: "GET" | "POST"
  readonly url: string
  readonly status: number
}

function decodeEntities(text: string) {
  return text.replace(ENTITY, (entity) => ENTITIES.get(entity) ?? entity)
}

function attributesOf(text: string) {
  const attributes = new Map<string, string>()
  for (const [, name = "", double, single, bare] of text.matchAll(ATTRIBUTE)) {
    const key = name.toLowerCase()
    if (!attributes.has(key))
      attributes.set(key, decodeEntities(double ?? single ?? bare ?? ""))
  }
  return attributes
}

function titleOf(answer: Answer) {
  const title = TITLE.exec(answer.body)?.[1]
  return title === undefined ? null : decodeEntities(title).trim()
}

function reachOf(
  url: URL,
  gatewayOrigin: string,
  sites: BrowsedSites | undefined,
) {
  const site =
    url.protocol === "https:" && url.port === ""
      ? sites?.sites.find((candidate) => candidate.hostname === url.hostname)
      : undefined
  if (site !== undefined && sites !== undefined)
    return Effect.succeed<Reach>({
      kind: "site",
      port: site.port,
      ca: sites.certificateAuthorityPem,
    })
  if (url.origin === gatewayOrigin)
    return Effect.succeed<Reach>({ kind: "gateway" })
  return Effect.fail(
    driverError(
      "invalid_input",
      `env browse reaches only the Gateway's own origin and the environment's stand-in sites, not ${url.host}.`,
    ),
  )
}

function send(request: BrowserRequest, reach: Reach) {
  return Effect.callback<Answer, DriverError>((resume) => {
    let settled = false
    const settle = (outcome: Effect.Effect<Answer, DriverError>) => {
      if (settled) return
      settled = true
      resume(outcome)
    }
    const body =
      request.form === undefined ? undefined : Buffer.from(request.form, "utf8")
    const browserHeaders = {
      host: request.url.host,
      accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      "user-agent": "OuterEnvironmentDriver/1 (env browse)",
    }
    const headers =
      body === undefined
        ? browserHeaders
        : {
            ...browserHeaders,
            "content-type": "application/x-www-form-urlencoded",
            "content-length": String(body.byteLength),
          }
    const answered = (response: http.IncomingMessage) => {
      const chunks: Array<Buffer> = []
      let size = 0
      response.on("data", (chunk: Buffer) => {
        size += chunk.byteLength
        if (size > BODY_BYTES) {
          response.destroy()
          settle(
            Effect.fail(
              driverError(
                "limit_exceeded",
                `${request.url.origin} answered with more than ${BODY_BYTES} bytes.`,
              ),
            ),
          )
          return
        }
        chunks.push(chunk)
      })
      response.once("error", (error: Error) =>
        settle(
          Effect.fail(
            driverError(
              "operation_failed",
              `${request.url.origin} did not finish its answer: ${error.message}`,
            ),
          ),
        ),
      )
      response.once("end", () =>
        settle(
          Effect.succeed({
            status: response.statusCode ?? 0,
            location: response.headers.location,
            contentType: (response.headers["content-type"] ?? "").toLowerCase(),
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        ),
      )
    }
    const sent =
      reach.kind === "site"
        ? https.request(
            {
              host: "127.0.0.1",
              port: reach.port,
              servername: request.url.hostname,
              ca: reach.ca,
              method: request.method,
              path: `${request.url.pathname}${request.url.search}`,
              headers,
              agent: false,
            },
            answered,
          )
        : (request.url.protocol === "https:" ? https : http).request(
            request.url,
            { method: request.method, headers, agent: false },
            answered,
          )
    sent.once("error", (error: Error) =>
      settle(
        Effect.fail(
          driverError(
            "operation_failed",
            `${request.url.origin} could not be reached: ${error.message}`,
          ),
        ),
      ),
    )
    sent.end(body)
    return Effect.sync(() => {
      settled = true
      sent.destroy()
    })
  })
}

function submittedForm(
  request: BrowserRequest,
  answer: Answer,
): BrowserRequest | undefined {
  const form = FORM.exec(answer.body)
  if (form === null) return undefined
  const attributes = attributesOf(form[1] ?? "")
  const action = attributes.get("action") ?? ""
  if (action.length > 0 && !URL.canParse(action, request.url.href))
    return undefined
  const target = new URL(
    action.length > 0 ? action : request.url.href,
    request.url,
  )
  const fields = new URLSearchParams()
  for (const [, inputText = ""] of (form[2] ?? "").matchAll(INPUT)) {
    const input = attributesOf(inputText)
    const name = input.get("name")
    if (input.get("type")?.toLowerCase() === "hidden" && name !== undefined)
      fields.append(name, input.get("value") ?? "")
  }
  if (attributes.get("method")?.toLowerCase() === "get") {
    target.search = fields.toString()
    return { method: "GET", url: target, form: undefined }
  }
  return { method: "POST", url: target, form: fields.toString() }
}

function following(request: BrowserRequest, answer: Answer) {
  if (REDIRECT_STATUSES.has(answer.status) && answer.location !== undefined) {
    if (!URL.canParse(answer.location, request.url.href))
      return Effect.fail(
        driverError(
          "operation_failed",
          `${request.url.origin} redirected to ${answer.location}, which is not a URL.`,
        ),
      )
    const url = new URL(answer.location, request.url)
    const becomesGet =
      answer.status === 303 ||
      ((answer.status === 301 || answer.status === 302) &&
        request.method === "POST")
    return Effect.succeed<BrowserRequest | undefined>(
      becomesGet
        ? { method: "GET", url, form: undefined }
        : { method: request.method, url, form: request.form },
    )
  }
  return Effect.succeed(
    answer.status === 200 &&
      answer.contentType.startsWith("text/html") &&
      answer.body.includes(SELF_SUBMITTING_FORM)
      ? submittedForm(request, answer)
      : undefined,
  )
}

export function browse(input: {
  readonly value: Browse
  readonly gatewayOrigin: string
  readonly sites: BrowsedSites | undefined
}) {
  const timeoutMs = input.value.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return Effect.gen(function* () {
    if (!URL.canParse(input.value.url))
      return yield* driverError(
        "invalid_input",
        `env browse opens an absolute URL, not ${input.value.url}.`,
      )
    let request: BrowserRequest = {
      method: "GET",
      url: new URL(input.value.url),
      form: undefined,
    }
    const hops: Array<Hop> = []
    while (hops.length < HOPS) {
      const reach = yield* reachOf(
        request.url,
        input.gatewayOrigin,
        input.sites,
      )
      const answer = yield* send(request, reach)
      hops.push({
        method: request.method,
        url: request.url.href,
        status: answer.status,
      })
      const next = yield* following(request, answer)
      if (next === undefined)
        return {
          hops,
          status: answer.status,
          url: request.url.href,
          title: titleOf(answer),
        }
      request = next
    }
    return yield* driverError(
      "limit_exceeded",
      `env browse stopped after ${HOPS} hops without reaching a page that stays.`,
    )
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${timeoutMs} millis`,
      orElse: () =>
        Effect.fail(
          driverError(
            "deadline_exceeded",
            `env browse did not reach a page that stays within ${timeoutMs} ms.`,
          ),
        ),
    }),
  )
}
