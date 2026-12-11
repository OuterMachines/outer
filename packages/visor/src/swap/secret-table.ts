import { randomBytes } from "node:crypto"
import type { IncomingHttpHeaders } from "node:http"
import type { Readable } from "node:stream"
import { Effect, Redacted } from "effect"
import { methodMatches, pathMatches, siteMatches } from "#visor/swap/scope"
import {
  awsPlaceholderAccessKeyId,
  awsPlaceholderSecretKey,
  awsPlaceholderSessionToken,
  parseSigV4Authorization,
  signAwsSigV4,
} from "#visor/swap/sigv4"
import type { SwapTarget } from "#visor/swap/target"

export const DEFAULT_PLACEHOLDER_PREFIX = "visorsecret"

const PLACEHOLDER_RANDOM_BYTES = 16

export type SecretScope = {
  readonly site: string
  readonly paths?: ReadonlyArray<string>
  readonly methods?: ReadonlyArray<string>
}

export type HeaderSecretEntry = SecretScope & {
  readonly kind?: "header"
  readonly secret: Redacted.Redacted
}

export type AwsSigV4SecretEntry = SecretScope & {
  readonly kind: "aws_sigv4"
  readonly accessKeyId: string
  readonly secretAccessKey: Redacted.Redacted
  readonly sessionToken?: Redacted.Redacted
  readonly secretPlaceholder?: string
  readonly sessionTokenPlaceholder?: string
}

export type SecretEntry = HeaderSecretEntry | AwsSigV4SecretEntry

export const isAwsSigV4Entry = (
  entry: SecretEntry,
): entry is AwsSigV4SecretEntry => entry.kind === "aws_sigv4"

export type CarriedSecret = {
  readonly placeholder: string
  readonly entry: SecretEntry
}

export type SecretRefusalReason =
  | "secret_placeholder_site_mismatch"
  | "secret_placeholder_requires_https"
  | "secret_placeholder_path_mismatch"
  | "secret_placeholder_method_mismatch"
  | "aws_sigv4_invalid_request"
  | "aws_sigv4_streaming_unsupported"

export type SecretRefusal = {
  readonly refusal: SecretRefusalReason
  readonly message: string | undefined
}

export type CarriedInput = {
  readonly url: URL
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer | undefined
}

export type RefusalInput = {
  readonly target: SwapTarget
  readonly url: URL
  readonly method: string
  readonly headers?: IncomingHttpHeaders
  readonly body?: Buffer | undefined
  readonly carried: ReadonlyArray<CarriedSecret>
  readonly plain: boolean
}

export type AddedSecretPlaceholder = {
  readonly placeholder: string
  readonly secretPlaceholder?: string
  readonly sessionTokenPlaceholder?: string
}

export type SecretTable = {
  readonly add: (
    entry: SecretEntry,
    placeholder?: string,
  ) => Effect.Effect<AddedSecretPlaceholder>
  readonly remove: (placeholder: string) => boolean
  readonly entries: () => ReadonlyArray<CarriedSecret>
  readonly clear: () => void
  readonly size: () => number
  readonly holdsHost: (hostname: string) => boolean
  readonly track: (stream: Readable) => void
  readonly untrack: (stream: Readable) => void
  readonly carried: (input: CarriedInput) => ReadonlyArray<CarriedSecret>
  readonly refusal: (input: RefusalInput) => SecretRefusal | null
}

export type SecretTableOptions = {
  readonly prefix?: string
}

const BASIC_CREDENTIAL = /^(basic)\s+([A-Za-z0-9+/]+={0,2})\s*$/iu

const UNSWAPPED_HEADERS = new Set(["host", "proxy-authorization"])

const headerLists = (headers: IncomingHttpHeaders) =>
  Object.entries(headers).flatMap(([name, value]) =>
    value === undefined || UNSWAPPED_HEADERS.has(name.toLowerCase())
      ? []
      : [[name, Array.isArray(value) ? value : [value]] as const],
  )

const basicCredential = (value: string) => {
  const match = BASIC_CREDENTIAL.exec(value)
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : {
        scheme: match[1],
        decoded: Buffer.from(match[2], "base64").toString("utf8"),
      }
}

export const placeholderOf = (prefix: string, bytes: Uint8Array) =>
  `${prefix}${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`

const requestTexts = (input: CarriedInput) => [
  input.url.hostname,
  input.url.pathname,
  input.url.search,
  ...headerLists(input.headers).flatMap(([, values]) =>
    values.flatMap((value) => [value, basicCredential(value)?.decoded ?? ""]),
  ),
  input.body?.toString("utf8") ?? "",
]

const entryTokens = (placeholder: string, entry: SecretEntry) =>
  isAwsSigV4Entry(entry)
    ? [
        placeholder,
        ...(entry.secretPlaceholder === undefined
          ? []
          : [entry.secretPlaceholder]),
        ...(entry.sessionTokenPlaceholder === undefined
          ? []
          : [entry.sessionTokenPlaceholder]),
      ]
    : [placeholder]

const carriedSecrets = (
  entries: ReadonlyMap<string, SecretEntry>,
  input: CarriedInput,
): ReadonlyArray<CarriedSecret> => {
  const texts = requestTexts(input)
  return [...entries]
    .filter(([placeholder, entry]) =>
      entryTokens(placeholder, entry).some((token) =>
        texts.some((text) => text.includes(token)),
      ),
    )
    .map(([placeholder, entry]) => ({ placeholder, entry }))
}

export const entrySecrets = (entry: SecretEntry): ReadonlyArray<string> =>
  isAwsSigV4Entry(entry)
    ? [
        Redacted.value(entry.secretAccessKey),
        ...(entry.sessionToken === undefined
          ? []
          : [Redacted.value(entry.sessionToken)]),
      ]
    : [Redacted.value(entry.secret)]

export const swappedHeaders = (
  headers: IncomingHttpHeaders,
  carried: ReadonlyArray<CarriedSecret>,
): Readonly<Record<string, string>> => {
  const headerEntries = carried.filter(
    (
      item,
    ): item is {
      readonly placeholder: string
      readonly entry: HeaderSecretEntry
    } => !isAwsSigV4Entry(item.entry),
  )
  if (headerEntries.length === 0) return {}
  const swapped = (text: string) =>
    headerEntries.reduce(
      (value, { placeholder, entry }) =>
        value.split(placeholder).join(Redacted.value(entry.secret)),
      text,
    )
  return Object.fromEntries(
    headerLists(headers).flatMap(([name, values]) => {
      let changed = false
      const replaced = values.map((value) => {
        const basic = basicCredential(value)
        if (basic !== undefined && swapped(basic.decoded) !== basic.decoded) {
          changed = true
          return `${basic.scheme} ${Buffer.from(swapped(basic.decoded), "utf8").toString("base64")}`
        }
        const next = swapped(value)
        if (next !== value) changed = true
        return next
      })
      return changed ? [[name, replaced.join(", ")]] : []
    }),
  )
}

export type SwapRequestHeadersResult =
  | {
      readonly ok: true
      readonly headers: Readonly<Record<string, string>>
      readonly secrets: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly refusal: SecretRefusalReason
      readonly message: string
    }

export const swapRequestHeaders = (input: {
  readonly method: string
  readonly url: URL
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer | undefined
  readonly carried: ReadonlyArray<CarriedSecret>
}): SwapRequestHeadersResult => {
  const baseHeaders = swappedHeaders(input.headers, input.carried)
  const secrets: Array<string> = []
  const awsEntries = input.carried.filter(
    (
      item,
    ): item is {
      readonly placeholder: string
      readonly entry: AwsSigV4SecretEntry
    } => isAwsSigV4Entry(item.entry),
  )
  if (awsEntries.length === 0) {
    for (const item of input.carried) secrets.push(...entrySecrets(item.entry))
    secrets.push(...Object.values(baseHeaders))
    return { ok: true, headers: baseHeaders, secrets }
  }
  if (awsEntries.length > 1)
    return {
      ok: false,
      refusal: "aws_sigv4_invalid_request",
      message:
        "A single request cannot carry more than one AWS SigV4 credential.",
    }
  const aws = awsEntries[0]!
  const texts = requestTexts({
    url: input.url,
    headers: input.headers,
    body: input.body,
  })
  if (
    aws.entry.secretPlaceholder !== undefined &&
    texts.some((text) => text.includes(aws.entry.secretPlaceholder!))
  )
    return {
      ok: false,
      refusal: "secret_placeholder_site_mismatch",
      message:
        "An AWS secret access key placeholder must never be sent in a request; sign requests with AWS SigV4 instead.",
    }
  const authHeader = input.headers.authorization
  const authText = Array.isArray(authHeader) ? authHeader[0] : authHeader
  const parsed = parseSigV4Authorization(authText)
  if (parsed === null || parsed.accessKeyId !== aws.placeholder)
    return {
      ok: false,
      refusal: "aws_sigv4_invalid_request",
      message:
        "An AWS SigV4 credential placeholder may only be used in an AWS4-HMAC-SHA256 Authorization header.",
    }
  const signed = signAwsSigV4({
    method: input.method,
    url: input.url,
    headers: { ...input.headers, ...baseHeaders },
    body: input.body,
    auth: parsed,
    credentials: {
      accessKeyId: aws.entry.accessKeyId,
      secretAccessKey: aws.entry.secretAccessKey,
      sessionToken: aws.entry.sessionToken,
    },
  })
  if (!signed.ok) return signed
  const headers = { ...baseHeaders, ...signed.headers }
  for (const item of input.carried) secrets.push(...entrySecrets(item.entry))
  secrets.push(...signed.secrets, ...Object.values(headers))
  return { ok: true, headers, secrets }
}

const secretRefusal = (input: RefusalInput): SecretRefusal | null => {
  const elsewhere = input.carried.find(
    ({ entry }) => !siteMatches(input.target.hostname, entry.site),
  )
  const refusal: SecretRefusalReason | null =
    elsewhere !== undefined
      ? "secret_placeholder_site_mismatch"
      : input.target.scheme !== "https" && !input.plain
        ? "secret_placeholder_requires_https"
        : input.carried.some(
              ({ entry }) => !pathMatches(input.url.pathname, entry.paths),
            )
          ? "secret_placeholder_path_mismatch"
          : input.carried.some(
                ({ entry }) => !methodMatches(input.method, entry.methods),
              )
            ? "secret_placeholder_method_mismatch"
            : null
  return refusal === null
    ? null
    : {
        refusal,
        message:
          elsewhere === undefined
            ? undefined
            : `This request carries the placeholder of a saved password for ${elsewhere.entry.site}, which is sent only to ${elsewhere.entry.site} and its subdomains, so nothing was sent to ${input.target.hostname}.`,
      }
}

export const makeSecretTable = (
  options: SecretTableOptions = {},
): SecretTable => {
  const prefix = options.prefix ?? DEFAULT_PLACEHOLDER_PREFIX
  const entries = new Map<string, SecretEntry>()
  const uninspected = new Set<Readable>()
  return {
    add: (entry, placeholder) =>
      Effect.sync(() => {
        for (const stream of uninspected) stream.destroy()
        uninspected.clear()
        if (isAwsSigV4Entry(entry)) {
          const minted =
            placeholder ?? awsPlaceholderAccessKeyId(randomBytes(16))
          const secretPlaceholder =
            entry.secretPlaceholder ?? awsPlaceholderSecretKey(randomBytes(40))
          const sessionTokenPlaceholder =
            entry.sessionToken === undefined
              ? undefined
              : (entry.sessionTokenPlaceholder ??
                awsPlaceholderSessionToken(prefix, randomBytes(16)))
          const stored: AwsSigV4SecretEntry = {
            ...entry,
            secretPlaceholder,
            ...(sessionTokenPlaceholder === undefined
              ? {}
              : { sessionTokenPlaceholder }),
          }
          entries.set(minted, stored)
          return {
            placeholder: minted,
            secretPlaceholder,
            ...(sessionTokenPlaceholder === undefined
              ? {}
              : { sessionTokenPlaceholder }),
          }
        }
        const minted =
          placeholder ??
          placeholderOf(prefix, randomBytes(PLACEHOLDER_RANDOM_BYTES))
        entries.set(minted, entry)
        return { placeholder: minted }
      }),
    remove: (placeholder) => entries.delete(placeholder),
    entries: () =>
      [...entries].map(([placeholder, entry]) => ({ placeholder, entry })),
    clear: () => entries.clear(),
    size: () => entries.size,
    holdsHost: (hostname) =>
      [...entries.values()].some((entry) => siteMatches(hostname, entry.site)),
    track: (stream) => {
      uninspected.add(stream)
      const searched = () => uninspected.delete(stream)
      stream.once("end", searched)
      stream.once("close", searched)
    },
    untrack: (stream) => {
      uninspected.delete(stream)
    },
    carried: (input) => carriedSecrets(entries, input),
    refusal: secretRefusal,
  }
}
