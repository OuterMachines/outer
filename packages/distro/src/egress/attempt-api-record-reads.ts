import { Option, Result, Schema } from "effect"
import { credentialTextMaskedExceptIdentifiers } from "#outer/redaction/shared"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  redactCredentialTextForModel,
  redactCredentialTextForModelKeepingLength,
} from "@outer/utils/credential-text"

const decodeJsonBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

const BINARY_MEDIA_TYPE =
  /^(?:image\/(?!svg)|audio\/|video\/|font\/)|^application\/(?:pdf|zip|gzip|x-tar|x-7z-compressed|wasm)\b/i

const BODY_DIGEST_HEADER =
  /^(?:etag|digest|content-md5|content-digest|repr-digest)$/i

const PARTIAL_CONTENT = 206

function mediaTypeOf(headers: Readonly<Record<string, string>>) {
  return Object.entries(headers).find(
    ([name]) => name.toLowerCase() === "content-type",
  )?.[1]
}

function utf8Text(body: Uint8Array) {
  return Result.try(() =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body),
  )
}

function maskedText(text: string, partial: boolean): Option.Option<string> {
  if (partial) {
    const kept = redactCredentialTextForModelKeepingLength(text)
    return kept === text ? Option.none() : Option.some(kept)
  }
  const masked = redactCredentialTextForModel(text)
  if (masked === text && !text.includes("\\u")) return Option.none()
  const decoded = decodeJsonBody(text)
  if (Option.isNone(decoded))
    return masked === text ? Option.none() : Option.some(masked)
  const value = credentialTextMaskedExceptIdentifiers(decoded.value)
  return canonicalJson(value) === canonicalJson(decoded.value)
    ? Option.none()
    : Option.some(JSON.stringify(value))
}

export function responseForModel<
  Response extends {
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly body: Uint8Array
  },
>(response: Response): Response {
  const mediaType = mediaTypeOf(response.headers)
  if (mediaType !== undefined && BINARY_MEDIA_TYPE.test(mediaType))
    return response
  const text = utf8Text(response.body)
  if (Result.isFailure(text)) return response
  const masked = maskedText(text.success, response.status === PARTIAL_CONTENT)
  if (Option.isNone(masked)) return response
  const body = new TextEncoder().encode(masked.value)
  return {
    ...response,
    headers: Object.fromEntries(
      Object.entries(response.headers).flatMap(([name, value]) =>
        BODY_DIGEST_HEADER.test(name)
          ? []
          : [
              [
                name,
                name.toLowerCase() === "content-length"
                  ? String(body.byteLength)
                  : value,
              ],
            ],
      ),
    ),
    body,
  }
}
