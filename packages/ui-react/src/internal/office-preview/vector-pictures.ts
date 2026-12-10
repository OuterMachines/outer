// SVG pictures require an Image element on the main thread because workers lack SVG decoders.

/** The longest side a decoded picture keeps. */
export const maxImageSide = 2560

export type VectorRequest = {
  readonly asset: string
  readonly blob: Blob
  readonly size: { readonly width: number; readonly height: number } | undefined
}

export type VectorBitmap = {
  readonly asset: string
  readonly bitmap: ImageBitmap | undefined
}

export async function rasterize(request: VectorRequest): Promise<VectorBitmap> {
  const url = URL.createObjectURL(request.blob)
  const image = new Image()
  image.src = url
  try {
    await image.decode()
    const shrink = Math.min(
      1,
      maxImageSide / Math.max(image.naturalWidth, image.naturalHeight),
    )
    const size = request.size ?? {
      width: Math.max(1, Math.round(image.naturalWidth * shrink)),
      height: Math.max(1, Math.round(image.naturalHeight * shrink)),
    }
    return {
      asset: request.asset,
      bitmap: await createImageBitmap(image, {
        resizeWidth: size.width,
        resizeHeight: size.height,
        resizeQuality: "high",
      }),
    }
  } catch {
    return { asset: request.asset, bitmap: undefined }
  } finally {
    URL.revokeObjectURL(url)
  }
}
