import { pluginImageSha256 } from "@outer/gate/contracts/plugin-images"
import { Effect, Option } from "effect"
import { HttpServerResponse } from "effect/http"
import { notFound } from "#outer/gateway/http/responses"
import type {
  GatewayNonApiHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { ProductPluginImages } from "#outer/plugins/plugin-image"

const svgPolicy = "default-src 'none'; style-src 'unsafe-inline'; sandbox"

function servePluginImage(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const sha256 = pluginImageSha256(input.pathname)
    const images = yield* Effect.serviceOption(ProductPluginImages)
    const image =
      sha256 === undefined || Option.isNone(images)
        ? Option.none()
        : yield* images.value.served(sha256)
    if (Option.isNone(image))
      return notFound(
        input.request,
        input.options,
        "No plugin image has this address",
      )
    return HttpServerResponse.uint8Array(image.value.bytes, {
      contentType: image.value.mediaType,
      headers: {
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        ...(image.value.mediaType === "image/svg+xml"
          ? { "content-security-policy": svgPolicy }
          : {}),
      },
    })
  })
}

export const pluginImagesNonApiRoutes = {
  "plugin.image": servePluginImage,
} satisfies GatewayNonApiHandlers
