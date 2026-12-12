import { Clock, Effect, Option, Result, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Base64 from "effect/encoding/Base64"

export const CHATGPT_IMAGES_PATH = "/backend-api/codex/images/generations"
export const CHATGPT_IMAGE_EDITS_PATH = "/backend-api/codex/images/edits"
export const OPENAI_IMAGES_PATH = "/v1/images/generations"
export const OPENAI_IMAGE_EDITS_PATH = "/v1/images/edits"

const SCRIPTED_IMAGE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mO4oKBAEmIY1TCqYfhqAABLfxAQegypMgAAAABJRU5ErkJggg=="

const DATA_URL = /^data:[^;,]+;base64,(.*)$/su

const decodeImageRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      prompt: Schema.optional(Schema.String),
      images: Schema.optional(
        Schema.Array(
          Schema.Struct({ image_url: Schema.optional(Schema.String) }),
        ),
      ),
    }),
  ),
)

function editedImage(input: {
  readonly images: ReadonlyArray<{ readonly image_url?: string | undefined }>
  readonly prompt: string
}) {
  const references = input.images.flatMap((image) => {
    const encoded = DATA_URL.exec(image.image_url ?? "")?.[1]
    const bytes =
      encoded === undefined
        ? undefined
        : Result.getOrUndefined(Base64.decode(encoded))
    return bytes === undefined ? [] : [bytes]
  })
  const prompt = new TextEncoder().encode(input.prompt)
  const edited = new Uint8Array(
    references.reduce(
      (sum, bytes) => sum + bytes.byteLength,
      prompt.byteLength,
    ),
  )
  let offset = 0
  for (const bytes of [...references, prompt]) {
    edited.set(bytes, offset)
    offset += bytes.byteLength
  }
  return Base64.encode(edited)
}

const CHATGPT_IMAGES_MAX_BODY_BYTES = 32 * 1024 * 1024

export function answerChatGptImages(
  request: HttpServerRequest.HttpServerRequest,
) {
  return Effect.gen(function* () {
    const body = yield* request.text.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        BigInt(CHATGPT_IMAGES_MAX_BODY_BYTES),
      ),
      Effect.orElseSucceed(() => ""),
    )
    const asked = decodeImageRequest(body)
    const prompt = Option.match(asked, {
      onNone: () => "",
      onSome: (decoded) => decoded.prompt ?? "",
    })
    const images = Option.match(asked, {
      onNone: () => [],
      onSome: (decoded) => decoded.images ?? [],
    })
    const created = Math.floor((yield* Clock.currentTimeMillis) / 1000)
    return HttpServerResponse.jsonUnsafe({
      created,
      data: [
        {
          b64_json:
            images.length === 0
              ? SCRIPTED_IMAGE_PNG_BASE64
              : editedImage({ images, prompt }),
          revised_prompt: prompt,
        },
      ],
      output_format: "png",
      size: "16x16",
      usage: {
        input_tokens: 12,
        input_tokens_details: { text_tokens: 12, image_tokens: 0 },
        output_tokens: 64,
        total_tokens: 76,
      },
    })
  })
}
