import { zstdCompressSync, zstdDecompressSync } from "node:zlib"
import { Option, Predicate, Result, Schema } from "effect"
import {
  REQUEST_IMAGES_AGED_STEP,
  REQUEST_IMAGES_AGED_STEP_BYTES,
  REQUEST_IMAGES_MAX,
  REQUEST_IMAGES_MAX_TOTAL_BYTES,
} from "./core/model-content.js"

type ShownImage = {
  readonly bytes: number
  readonly mimeType: string
}

type AgedImage = ShownImage & { readonly caption: string | undefined }

type ImageForm = {
  readonly image: (part: Schema.JsonObject) => ShownImage | undefined
  readonly text: (part: Schema.JsonObject, text: string) => Schema.JsonObject
}

type Conversation = {
  readonly field: string
  readonly items: Schema.JsonArray
  readonly fromModel: (item: Schema.JsonObject) => boolean
}

const AnthropicImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  source: Schema.Struct({
    type: Schema.Literal("base64"),
    media_type: Schema.String,
    data: Schema.String,
  }),
})
const ResponsesImageSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  image_url: Schema.String,
})
const ChatImageSchema = Schema.Struct({
  type: Schema.Literal("image_url"),
  image_url: Schema.Struct({ url: Schema.String }),
})
const GeminiImageSchema = Schema.Struct({
  inlineData: Schema.Struct({ mimeType: Schema.String, data: Schema.String }),
})
const TextPartSchema = Schema.Struct({
  type: Schema.optional(Schema.Literals(["text", "input_text"])),
  text: Schema.String,
})
const isAnthropicImage = Schema.is(AnthropicImageSchema)
const isResponsesImage = Schema.is(ResponsesImageSchema)
const isChatImage = Schema.is(ChatImageSchema)
const isGeminiImage = Schema.is(GeminiImageSchema)
const isTextPart = Schema.is(TextPartSchema)
const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json),
)

const DATA_URL = /^data:(image\/[^;,]+);base64,/u
const CAPTION = /^Image (\S.*) \((image\/[^,]+), [\d,]+ bytes\):$/su
const IMAGE_MARKERS = ["base64", "inlineData"] as const
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function isJsonArray(value: Schema.Json): value is Schema.JsonArray {
  return Array.isArray(value)
}

function isJsonObject(value: Schema.Json): value is Schema.JsonObject {
  return Predicate.isObject(value) && !isJsonArray(value)
}

function decodedBytes(base64: string, from = 0) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor(((base64.length - from) * 3) / 4) - padding)
}

function dataUrlImage(url: string): ShownImage | undefined {
  const header = DATA_URL.exec(url)
  return header === null
    ? undefined
    : { bytes: decodedBytes(url, header[0].length), mimeType: header[1] ?? "" }
}

function textKeepingCacheControl(
  part: Schema.JsonObject,
  text: string,
): Schema.JsonObject {
  const cacheControl = part["cache_control"]
  return cacheControl === undefined
    ? { type: "text", text }
    : { type: "text", text, cache_control: cacheControl }
}

const IMAGE_FORMS: ReadonlyArray<ImageForm> = [
  {
    image: (part) =>
      isAnthropicImage(part)
        ? {
            bytes: decodedBytes(part.source.data),
            mimeType: part.source.media_type,
          }
        : undefined,
    text: textKeepingCacheControl,
  },
  {
    image: (part) =>
      isResponsesImage(part) ? dataUrlImage(part.image_url) : undefined,
    text: (_part, text) => ({ type: "input_text", text }),
  },
  {
    image: (part) =>
      isChatImage(part) ? dataUrlImage(part.image_url.url) : undefined,
    text: textKeepingCacheControl,
  },
  {
    image: (part) =>
      isGeminiImage(part) && part.inlineData.mimeType.startsWith("image/")
        ? {
            bytes: decodedBytes(part.inlineData.data),
            mimeType: part.inlineData.mimeType,
          }
        : undefined,
    text: (_part, text) => ({ text }),
  },
]

function imageOf(part: Schema.Json) {
  if (!isJsonObject(part)) return undefined
  for (const form of IMAGE_FORMS) {
    const image = form.image(part)
    if (image !== undefined) return { form, image, part }
  }
  return undefined
}

function captionOf(previous: Schema.Json | undefined) {
  return previous !== undefined && isTextPart(previous)
    ? CAPTION.exec(previous.text)?.[1]
    : undefined
}

function conversationOf(body: Schema.JsonObject): Conversation | undefined {
  const messages = body["messages"]
  if (messages !== undefined && isJsonArray(messages))
    return {
      field: "messages",
      items: messages,
      fromModel: (item) => item["role"] === "assistant",
    }
  const input = body["input"]
  if (input !== undefined && isJsonArray(input))
    return {
      field: "input",
      items: input,
      fromModel: (item) => {
        const role = item["role"]
        if (role !== undefined) return role === "assistant"
        const type = item["type"]
        return (
          Predicate.isString(type) &&
          (type.endsWith("_call") || type === "reasoning")
        )
      },
    }
  const contents = body["contents"]
  if (contents !== undefined && isJsonArray(contents))
    return {
      field: "contents",
      items: contents,
      fromModel: (item) => item["role"] === "model",
    }
  return undefined
}

function collectImages(value: Schema.Json, found: Array<AgedImage>): void {
  if (isJsonArray(value)) {
    value.forEach((part, index) => {
      const image = imageOf(part)
      if (image === undefined) collectImages(part, found)
      else found.push({ ...image.image, caption: captionOf(value[index - 1]) })
    })
    return
  }
  if (isJsonObject(value))
    for (const child of Object.values(value)) collectImages(child, found)
}

function byteCount(bytes: number): string {
  return String(bytes).replace(/\B(?=(\d{3})+(?!\d))/gu, ",")
}

function agedImageText(image: AgedImage): string {
  return image.caption === undefined
    ? `An ${image.mimeType} image of ${byteCount(image.bytes)} bytes was shown here earlier and is left out of later requests to keep them small.`
    : `Image ${image.caption} was shown earlier and is left out of later requests to keep them small. Show that file again to see it.`
}

function steppedPast(total: number, max: number, step: number) {
  return total <= max ? 0 : step * Math.ceil((total - max) / step)
}

function agedCount(images: ReadonlyArray<ShownImage>, seen: number): number {
  const byCount = steppedPast(
    images.length,
    REQUEST_IMAGES_MAX,
    REQUEST_IMAGES_AGED_STEP,
  )
  const boundary = steppedPast(
    images.reduce((total, image) => total + image.bytes, 0),
    REQUEST_IMAGES_MAX_TOTAL_BYTES,
    REQUEST_IMAGES_AGED_STEP_BYTES,
  )
  let byBytes = 0
  let start = 0
  while (byBytes < images.length && start < boundary) {
    start += images[byBytes]?.bytes ?? 0
    byBytes += 1
  }
  return Math.min(seen, Math.max(byCount, byBytes))
}

type Aging = {
  readonly images: ReadonlyArray<AgedImage>
  readonly count: number
  next: number
}

function aged(value: Schema.Json, aging: Aging): Schema.Json {
  if (aging.next >= aging.count) return value
  if (isJsonArray(value))
    return value.map((part) => {
      const image = imageOf(part)
      if (image === undefined) return aged(part, aging)
      const described = aging.images[aging.next]
      if (aging.next >= aging.count || described === undefined) return part
      aging.next += 1
      return image.form.text(image.part, agedImageText(described))
    })
  if (isJsonObject(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, aged(child, aging)]),
    )
  return value
}

function mayExceed(text: string) {
  let markers = 0
  for (const marker of IMAGE_MARKERS)
    for (
      let at = text.indexOf(marker);
      at !== -1 && markers <= REQUEST_IMAGES_MAX;
      at = text.indexOf(marker, at + marker.length)
    )
      markers += 1
  return (
    markers > REQUEST_IMAGES_MAX ||
    (text.length * 3) / 4 > REQUEST_IMAGES_MAX_TOTAL_BYTES
  )
}

function agedBody(text: string): string | undefined {
  if (!mayExceed(text)) return undefined
  const body = Option.getOrUndefined(decodeBody(text))
  if (body === undefined || !isJsonObject(body)) return undefined
  const conversation = conversationOf(body)
  if (conversation === undefined) return undefined
  const images: Array<AgedImage> = []
  let seen = 0
  for (const item of conversation.items) {
    collectImages([item], images)
    if (isJsonObject(item) && conversation.fromModel(item)) seen = images.length
  }
  const count = agedCount(images, seen)
  if (count === 0) return undefined
  const aging = { images, count, next: 0 }
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(body).map(([key, value]) => [
        key,
        key === conversation.field ? aged(value, aging) : value,
      ]),
    ),
  )
}

export function modelRequestWithAgedImages(input: {
  readonly body: Uint8Array
  readonly contentEncoding: string | null
}): Uint8Array<ArrayBuffer> | undefined {
  const encoding = input.contentEncoding?.trim().toLowerCase() || "identity"
  if (encoding !== "identity" && encoding !== "zstd") return undefined
  const plain = Result.try(() =>
    encoding === "zstd" ? zstdDecompressSync(input.body) : input.body,
  )
  if (Result.isFailure(plain)) return undefined
  const text = agedBody(decoder.decode(plain.success))
  if (text === undefined) return undefined
  const bytes = encoder.encode(text)
  return encoding === "zstd" ? new Uint8Array(zstdCompressSync(bytes)) : bytes
}
