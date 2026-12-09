import { pluginImagePath } from "@outer/gate/contracts/plugin-images"
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Result,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import {
  type ProductDistributionPlugin,
  ProductDistributionService,
} from "#outer/distribution/product-distribution"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"

const imageTypes = new Map([
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
])
const inlineImagePattern =
  /^data:(image\/(?:svg\+xml|png|jpeg|webp|gif|x-icon));base64,/u
const namedImagePattern = /^[a-z][a-z0-9-]*$/u
const maximumImageBytes = 512 * 1024

type ServedPluginImage = {
  readonly sha256: string
  readonly mediaType: string
  readonly bytes: Uint8Array
}

type PluginImage =
  | { readonly kind: "served"; readonly image: ServedPluginImage }
  | { readonly kind: "named"; readonly image: string }
  | { readonly kind: "none" }

const noImage: PluginImage = { kind: "none" }

const servedImage = (image: PluginImage | undefined) =>
  image?.kind === "served" ? image.image : undefined

const addressOf = (image: PluginImage) =>
  image.kind === "served"
    ? pluginImagePath(image.image.sha256)
    : image.kind === "named"
      ? image.image
      : undefined

type ProductPluginImagesApi = {
  readonly imagesFor: (
    pluginIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, string>>
  readonly imageOf: (
    plugin: ProductDistributionPlugin,
  ) => Effect.Effect<string | undefined>
  readonly served: (
    sha256: string,
  ) => Effect.Effect<Option.Option<ServedPluginImage>>
}

export class ProductPluginImages extends Context.Service<
  ProductPluginImages,
  ProductPluginImagesApi
>()("@outer/distro/ProductPluginImages") {}

export const productPluginImagesLayer = Layer.effect(
  ProductPluginImages,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const platform = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | Crypto.Crypto
    >()
    const resolved = new WeakMap<ProductDistributionPlugin, PluginImage>()

    const alreadyVerified = (sha256: string) =>
      distribution.plugins
        .map((plugin) => resolved.get(plugin))
        .find((image) => servedImage(image)?.sha256 === sha256)

    const inlineImage = (image: string, mediaType: string) =>
      Effect.gen(function* () {
        const bytes = Result.getOrUndefined(
          Base64.decode(image.slice(image.indexOf(",") + 1)),
        )
        if (bytes === undefined || bytes.byteLength > maximumImageBytes)
          return noImage
        return {
          kind: "served",
          image: { sha256: yield* sha256Hex([bytes]), mediaType, bytes },
        } satisfies PluginImage
      })

    const fileImage = (plugin: ProductDistributionPlugin, image: string) =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const relative = image.replace(/^\.\//u, "")
        const expected = plugin.integrity.files[relative]
        const mediaType = imageTypes.get(path.extname(relative).toLowerCase())
        if (
          expected === undefined ||
          mediaType === undefined ||
          expected.bytes > maximumImageBytes ||
          path.isAbsolute(relative) ||
          relative.split(/[\\/]/u).some((part) => part === "..")
        )
          return noImage
        const verified = alreadyVerified(expected.sha256)
        if (verified !== undefined) return verified

        const fs = yield* FileSystem.FileSystem
        const verifiedBytes = (file: string) =>
          Effect.gen(function* () {
            const info = yield* fs.stat(file)
            if (info.type !== "File" || Number(info.size) !== expected.bytes)
              return undefined
            const bytes = yield* fs.readFile(file)
            return bytes.byteLength === expected.bytes &&
              (yield* sha256Hex([bytes])) === expected.sha256
              ? bytes
              : undefined
          }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        const fromSource = Effect.gen(function* () {
          const root = yield* fs.realPath(plugin.sourceRoot)
          const file = yield* fs.realPath(path.join(root, relative))
          const inside = path.relative(root, file)
          if (inside.startsWith("..") || path.isAbsolute(inside))
            return undefined
          return yield* verifiedBytes(file)
        }).pipe(Effect.catch(() => Effect.succeed(undefined)))
        const bytes =
          (yield* fromSource) ??
          (plugin.marketplaceImageFile === undefined
            ? undefined
            : yield* verifiedBytes(plugin.marketplaceImageFile))
        if (bytes === undefined) return noImage
        return {
          kind: "served",
          image: { sha256: expected.sha256, mediaType, bytes },
        } satisfies PluginImage
      })

    const imageFor = (
      plugin: ProductDistributionPlugin,
    ): Effect.Effect<
      PluginImage,
      Error,
      FileSystem.FileSystem | Path.Path | Crypto.Crypto
    > => {
      const image = plugin.pluginJson.image
      if (!image) return Effect.succeed(noImage)
      if (namedImagePattern.test(image) || image.startsWith("https://"))
        return Effect.succeed<PluginImage>({ kind: "named", image })
      const inline = inlineImagePattern.exec(image)
      if (inline) return inlineImage(image, inline[1] ?? "")
      return fileImage(plugin, image)
    }

    const resolve = (plugin: ProductDistributionPlugin) => {
      const known = resolved.get(plugin)
      if (known !== undefined) return Effect.succeed(known)
      return imageFor(plugin).pipe(
        Effect.tap((image) => Effect.sync(() => resolved.set(plugin, image))),
        Effect.catch(() => Effect.succeed(noImage)),
        Effect.provideContext(platform),
      )
    }

    return ProductPluginImages.of({
      imagesFor: (pluginIds) =>
        Effect.gen(function* () {
          const wanted = new Set(pluginIds)
          const found = yield* Effect.forEach(
            distribution.plugins.filter((plugin) =>
              wanted.has(plugin.pluginJson.id),
            ),
            (plugin) =>
              resolve(plugin).pipe(
                Effect.map(
                  (image) => [plugin.pluginJson.id, addressOf(image)] as const,
                ),
              ),
            { concurrency: 8 },
          )
          return new Map(
            found.flatMap(([pluginId, address]) =>
              address === undefined ? [] : [[pluginId, address] as const],
            ),
          )
        }),
      imageOf: (plugin) => resolve(plugin).pipe(Effect.map(addressOf)),
      served: (sha256) =>
        Effect.forEach(distribution.plugins, resolve, { concurrency: 8 }).pipe(
          Effect.map((images) =>
            Option.fromUndefinedOr(
              images.map(servedImage).find((image) => image?.sha256 === sha256),
            ),
          ),
        ),
    })
  }),
)

export const productPluginImagesFor = (pluginIds: ReadonlyArray<string>) =>
  Effect.serviceOption(ProductPluginImages).pipe(
    Effect.flatMap((images) =>
      Option.isNone(images)
        ? Effect.succeed<ReadonlyMap<string, string>>(new Map())
        : images.value.imagesFor(pluginIds),
    ),
  )
