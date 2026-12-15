import { Duration, Effect, Option } from "effect"
import type { SpaceThreadAttachment } from "#internal/space-thread-contract"

const MAX_STREAMED_FILE_URLS = 64
const attachedBlobs = new Map<string, Blob>()
const streamedUrls = {
  message: new Set<string>(),
  folder: new Set<string>(),
}

export const attachedBlobOf = (source: string) =>
  Option.fromUndefinedOr(attachedBlobs.get(source))

export function forgetAttachedBlob(source: string) {
  if (!attachedBlobs.delete(source)) return
  streamedUrls.message.delete(source)
  streamedUrls.folder.delete(source)
  URL.revokeObjectURL(source)
}

export function rememberAttachedBlob(blob: Blob) {
  const source = URL.createObjectURL(blob)
  attachedBlobs.set(source, blob)
  return source
}

export function rememberStreamedBlob(
  blob: Blob,
  kind: keyof typeof streamedUrls,
) {
  const source = rememberAttachedBlob(blob)
  const urls = streamedUrls[kind]
  urls.add(source)
  for (const oldest of urls) {
    if (urls.size <= MAX_STREAMED_FILE_URLS) break
    forgetAttachedBlob(oldest)
  }
  return source
}

export function clearAttachedBlobs() {
  for (const source of attachedBlobs.keys()) forgetAttachedBlob(source)
}

const IMAGE_MEASURE_WAIT = Duration.seconds(2)

const attachedImageDimensions = (source: string) =>
  Effect.callback<
    Option.Option<{ readonly width: number; readonly height: number }>
  >((resume) => {
    const image = new Image()
    image.addEventListener(
      "load",
      () =>
        resume(
          Effect.succeed(
            image.naturalWidth > 0 && image.naturalHeight > 0
              ? Option.some({
                  width: image.naturalWidth,
                  height: image.naturalHeight,
                })
              : Option.none(),
          ),
        ),
      { once: true },
    )
    image.addEventListener(
      "error",
      () => resume(Effect.succeed(Option.none())),
      { once: true },
    )
    image.src = source
    return Effect.sync(() => image.removeAttribute("src"))
  }).pipe(Effect.timeoutOption(IMAGE_MEASURE_WAIT), Effect.map(Option.flatten))

export const withImageDimensions = (
  attachment: SpaceThreadAttachment,
): Effect.Effect<SpaceThreadAttachment> => {
  const preview = attachment.preview
  if (
    preview === undefined ||
    (preview.width !== undefined && preview.height !== undefined)
  )
    return Effect.succeed(attachment)
  return attachedImageDimensions(preview.src).pipe(
    Effect.map(
      Option.match({
        onNone: () => attachment,
        onSome: ({ width, height }) => ({
          ...attachment,
          preview: { ...preview, width, height },
        }),
      }),
    ),
  )
}

export const withImagesDimensions = (
  attachments: ReadonlyArray<SpaceThreadAttachment>,
) =>
  Effect.forEach(attachments, withImageDimensions, {
    concurrency: "unbounded",
  })
