import { createHash, createHmac } from "node:crypto"
import type { IncomingHttpHeaders } from "node:http"
import { Redacted } from "effect"

export const AWS4_ALGORITHM = "AWS4-HMAC-SHA256"
const AWS4_TERMINATOR = "aws4_request"
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD"
const STREAMING_PREFIX = "STREAMING-"

const ACCESS_KEY_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
const SECRET_KEY_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

export const awsPlaceholderAccessKeyId = (bytes: Uint8Array) =>
  `AKIA${Array.from(bytes.subarray(0, 16), (byte) => ACCESS_KEY_ALPHABET[byte % ACCESS_KEY_ALPHABET.length]!).join("")}`

export const awsPlaceholderSecretKey = (bytes: Uint8Array) =>
  Array.from(
    bytes.subarray(0, 40),
    (byte) => SECRET_KEY_ALPHABET[byte % SECRET_KEY_ALPHABET.length]!,
  ).join("")

export const awsPlaceholderSessionToken = (prefix: string, bytes: Uint8Array) =>
  `${prefix}awstoken${Array.from(bytes.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}`

export type ParsedSigV4Authorization = {
  readonly accessKeyId: string
  readonly date: string
  readonly region: string
  readonly service: string
  readonly signedHeaders: ReadonlyArray<string>
  readonly signature: string
}

export type AwsSigV4Credentials = {
  readonly accessKeyId: string
  readonly secretAccessKey: Redacted.Redacted
  readonly sessionToken?: Redacted.Redacted
}

export type SigV4SignResult =
  | {
      readonly ok: true
      readonly headers: Readonly<Record<string, string>>
      readonly secrets: ReadonlyArray<string>
    }
  | {
      readonly ok: false
      readonly refusal:
        | "aws_sigv4_invalid_request"
        | "aws_sigv4_streaming_unsupported"
      readonly message: string
    }

const AUTHORIZATION_PREFIX = /^AWS4-HMAC-SHA256\s+(.+)$/u
const CREDENTIAL_SCOPE =
  /^([^/\s]+)\/(\d{8})\/([a-z0-9-]+)\/([a-z0-9-]+)\/aws4_request$/u
const AMZ_DATE_PATTERN = /^(\d{8})T\d{6}Z$/u

export const parseSigV4Authorization = (
  header: string | undefined,
): ParsedSigV4Authorization | null => {
  if (header === undefined) return null
  const prefixMatch = AUTHORIZATION_PREFIX.exec(header.trim())
  if (prefixMatch?.[1] === undefined) return null
  let credential: string | undefined
  let signedHeadersRaw: string | undefined
  let signature: string | undefined
  for (const part of prefixMatch[1].split(",")) {
    const trimmed = part.trim()
    const separator = trimmed.indexOf("=")
    if (separator <= 0) continue
    const key = trimmed.slice(0, separator).trim()
    const value = trimmed.slice(separator + 1).trim()
    if (key === "Credential") credential = value
    else if (key === "SignedHeaders") signedHeadersRaw = value
    else if (key === "Signature") signature = value
  }
  if (
    credential === undefined ||
    signedHeadersRaw === undefined ||
    signature === undefined ||
    !/^[0-9a-f]{64}$/iu.test(signature)
  )
    return null
  const scopeMatch = CREDENTIAL_SCOPE.exec(credential)
  if (
    scopeMatch?.[1] === undefined ||
    scopeMatch[2] === undefined ||
    scopeMatch[3] === undefined ||
    scopeMatch[4] === undefined
  )
    return null
  const signedHeaders = signedHeadersRaw
    .split(";")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0)
  if (signedHeaders.length === 0) return null
  return {
    accessKeyId: scopeMatch[1],
    date: scopeMatch[2],
    region: scopeMatch[3],
    service: scopeMatch[4],
    signedHeaders,
    signature,
  }
}

const sha256Hex = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex")

const hmacSha256 = (key: string | Buffer, value: string) =>
  createHmac("sha256", key).update(value, "utf8").digest()

const rfc3986Encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )

const decodeSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

const canonicalUri = (pathname: string, service: string) => {
  const path = pathname.length === 0 ? "/" : pathname
  const segments = path.split("/").map((segment) => {
    const encoded = rfc3986Encode(decodeSegment(segment))
    return service === "s3" ? encoded : rfc3986Encode(encoded)
  })
  return segments.join("/") || "/"
}

const canonicalQueryString = (search: string) => {
  const raw = search.startsWith("?") ? search.slice(1) : search
  if (raw.length === 0) return ""
  const pairs = raw
    .split("&")
    .filter((part) => part.length > 0)
    .map((part) => {
      const separator = part.indexOf("=")
      const key = separator === -1 ? part : part.slice(0, separator)
      const value = separator === -1 ? "" : part.slice(separator + 1)
      return [
        rfc3986Encode(decodeSegment(key)),
        rfc3986Encode(decodeSegment(value)),
      ] as const
    })
  pairs.sort(([leftKey, leftVal], [rightKey, rightVal]) =>
    leftKey === rightKey
      ? leftVal < rightVal
        ? -1
        : leftVal > rightVal
          ? 1
          : 0
      : leftKey < rightKey
        ? -1
        : 1,
  )
  return pairs.map(([key, value]) => `${key}=${value}`).join("&")
}

const headerString = (
  headers: IncomingHttpHeaders,
  name: string,
): string | undefined => {
  const value = headers[name]
  if (value === undefined) return undefined
  return Array.isArray(value) ? value.join(",") : value
}

const normalizeHeaderValue = (value: string) =>
  value.trim().replace(/[ \t]+/gu, " ")

const toAmzDate = (headers: IncomingHttpHeaders): string | null => {
  const amz = headerString(headers, "x-amz-date")?.trim()
  if (amz !== undefined && AMZ_DATE_PATTERN.test(amz)) return amz
  const dateHeader = headerString(headers, "date")?.trim()
  if (dateHeader === undefined) return null
  const parsed = Date.parse(dateHeader)
  if (Number.isNaN(parsed)) return null
  const iso = new Date(parsed).toISOString()
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`
}

export const signAwsSigV4 = (input: {
  readonly method: string
  readonly url: URL
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer | undefined
  readonly auth: ParsedSigV4Authorization
  readonly credentials: AwsSigV4Credentials
}): SigV4SignResult => {
  const amzDate = toAmzDate(input.headers)
  if (amzDate === null || !amzDate.startsWith(input.auth.date))
    return {
      ok: false,
      refusal: "aws_sigv4_invalid_request",
      message:
        "The AWS SigV4 request is missing a valid x-amz-date matching its credential scope.",
    }
  const incomingContentHash = headerString(
    input.headers,
    "x-amz-content-sha256",
  )?.trim()
  if (incomingContentHash?.startsWith(STREAMING_PREFIX))
    return {
      ok: false,
      refusal: "aws_sigv4_streaming_unsupported",
      message:
        "Chunked AWS SigV4 streaming payloads cannot be re-signed by the egress broker; send a buffered or UNSIGNED-PAYLOAD request instead.",
    }
  const payloadHash =
    incomingContentHash === UNSIGNED_PAYLOAD
      ? UNSIGNED_PAYLOAD
      : sha256Hex(input.body ?? Buffer.alloc(0))
  const sessionToken =
    input.credentials.sessionToken === undefined
      ? undefined
      : Redacted.value(input.credentials.sessionToken)
  const secretAccessKey = Redacted.value(input.credentials.secretAccessKey)

  const overrides: Record<string, string> = {}
  if (
    incomingContentHash !== undefined &&
    incomingContentHash !== UNSIGNED_PAYLOAD &&
    incomingContentHash !== payloadHash
  )
    overrides["x-amz-content-sha256"] = payloadHash
  if (sessionToken !== undefined)
    overrides["x-amz-security-token"] = sessionToken

  const signedHeaderSet = new Set(input.auth.signedHeaders)
  if (sessionToken !== undefined) signedHeaderSet.add("x-amz-security-token")
  else signedHeaderSet.delete("x-amz-security-token")
  const signedHeaders = [...signedHeaderSet].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  )

  const canonicalHeaders = signedHeaders
    .map((name) => {
      const value =
        name === "host"
          ? input.url.host
          : (overrides[name] ?? headerString(input.headers, name) ?? "")
      return `${name}:${normalizeHeaderValue(value)}\n`
    })
    .join("")

  const signedHeadersList = signedHeaders.join(";")
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri(input.url.pathname, input.auth.service),
    canonicalQueryString(input.url.search),
    canonicalHeaders,
    signedHeadersList,
    payloadHash,
  ].join("\n")

  const credentialScope = `${input.auth.date}/${input.auth.region}/${input.auth.service}/${AWS4_TERMINATOR}`
  const stringToSign = [
    AWS4_ALGORITHM,
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n")

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, input.auth.date)
  const kRegion = hmacSha256(kDate, input.auth.region)
  const kService = hmacSha256(kRegion, input.auth.service)
  const kSigning = hmacSha256(kService, AWS4_TERMINATOR)
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex")

  overrides.authorization = `${AWS4_ALGORITHM} Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeadersList}, Signature=${signature}`
  const secrets = [
    secretAccessKey,
    ...(sessionToken === undefined ? [] : [sessionToken]),
  ]
  return { ok: true, headers: overrides, secrets }
}
