import {
  LocationAttachment,
  type LocationPresentation,
} from "#components/attachment/location-attachment"
import { styles as s0 } from "#components/attachment/attachment.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { AudioAttachment } from "#components/attachment/audio-attachment"
import { messageForegroundColor } from "@outer/design-contract"
import { observeIntersection } from "#internal/observe-intersection"
import {
  getKnownMediaDimensions,
  isMediaImageDecoded,
  rememberDecodedMediaImage,
} from "#internal/media-preload-cache"
import { useCallback, useState } from "react"

const THUMBNAIL_MAX_WIDTH = 300
const THUMBNAIL_MAX_HEIGHT = 220
const MEDIA_PRELOAD_MARGIN = "300px 0px"

const fittedThumbnailWidth = (width: number, height: number): number => {
  const scale = Math.min(
    1,
    THUMBNAIL_MAX_WIDTH / width,
    THUMBNAIL_MAX_HEIGHT / height,
  )
  return Math.max(1, Math.round(width * scale))
}

function ArrivingImage({
  src,
  alt,
  name,
  width,
  height,
  tile = false,
}: {
  readonly src: string
  readonly alt: string
  readonly name: string
  readonly width?: number
  readonly height?: number
  readonly tile?: boolean
}) {
  const [shown, setShown] = useState(() => isMediaImageDecoded(src))
  const known = getKnownMediaDimensions(src)
  const resolvedWidth = width ?? known?.width
  const resolvedHeight = height ?? known?.height
  const hasDimensions =
    resolvedWidth !== undefined &&
    resolvedHeight !== undefined &&
    resolvedWidth > 0 &&
    resolvedHeight > 0
  const settleLoaded = useCallback(
    (image: HTMLImageElement | null) => {
      if (
        image === null ||
        shown ||
        !image.complete ||
        image.naturalWidth === 0
      )
        return
      rememberDecodedMediaImage(
        src,
        image.naturalWidth || resolvedWidth,
        image.naturalHeight || resolvedHeight,
      )
      setShown(true)
    },
    [resolvedHeight, resolvedWidth, shown, src],
  )
  const imageStyle = tile
    ? [s0.galleryImage, !shown && s0.galleryImageLoading]
    : [
        s0.thumbnail,
        s0.mediaBorder,
        hasDimensions
          ? s0.thumbnailSized(
              fittedThumbnailWidth(resolvedWidth, resolvedHeight),
              `${resolvedWidth} / ${resolvedHeight}`,
            )
          : s0.thumbnailUnsized,
        !shown && s0.thumbnailPending,
      ]
  return (
    <img
      ref={settleLoaded}
      {...stylex.props(imageStyle)}
      src={src}
      alt={alt}
      width={hasDimensions ? resolvedWidth : undefined}
      height={hasDimensions ? resolvedHeight : undefined}
      decoding="async"
      data-outer-media-kind="image"
      data-outer-media-name={name}
      data-outer-media-src={src}
      onLoad={(event) => {
        const element = event.currentTarget
        rememberDecodedMediaImage(
          src,
          element.naturalWidth || resolvedWidth,
          element.naturalHeight || resolvedHeight,
        )
        if (!shown) setShown(true)
      }}
      onError={() => setShown(true)}
    />
  )
}

export interface AttachmentPresentation {
  readonly id: string
  readonly name: string
  readonly document?: { readonly src: string; readonly mediaType?: string }
  readonly description: string
  readonly fileKind?: "diff" | "artifact"
  readonly location?: LocationPresentation
  readonly audio?: {
    readonly src: string
    readonly durationSeconds?: number
    readonly waveform?: ReadonlyArray<number>
  }
  readonly video?: {
    readonly src: string
    readonly poster?: string
    readonly durationSeconds?: number
    readonly width?: number
    readonly height?: number
  }
  readonly preview?: {
    readonly src: string
    readonly alt: string
    readonly width?: number
    readonly height?: number
  }
}

const fileKindLabel = (attachment: AttachmentPresentation): string => {
  if (attachment.fileKind === "diff") return "DIFF"
  const dot = attachment.name.lastIndexOf(".")
  const extension = dot > 0 ? attachment.name.slice(dot + 1) : ""
  return extension.length > 0 && extension.length <= 5
    ? extension.toUpperCase()
    : "FILE"
}

function VideoAttachment({
  attachment,
  video,
  onOpen,
  outgoingColor,
}: {
  readonly attachment: AttachmentPresentation
  readonly video: NonNullable<AttachmentPresentation["video"]>
  readonly onOpen: (thumbnail?: HTMLElement) => void
  readonly outgoingColor?: string
}) {
  const [failedSrc, setFailedSrc] = useState<string>()
  const [preloadMetadata, setPreloadMetadata] = useState(false)
  const unplayable = failedSrc === video.src
  const checkVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      if (element === null) return undefined
      if (element.error !== null) setFailedSrc(video.src)
      if (preloadMetadata) return undefined
      return observeIntersection(
        element,
        (entry) => {
          if (entry.isIntersecting) setPreloadMetadata(true)
        },
        { rootMargin: MEDIA_PRELOAD_MARGIN },
      )
    },
    [preloadMetadata, video.src],
  )
  if (unplayable) {
    return (
      <div
        {...stylex.props(
          s0.videoErrorCard,
          outgoingColor !== undefined &&
            s0.outgoing(outgoingColor, messageForegroundColor(outgoingColor)),
          stylex.defaultMarker(),
        )}
        role="status"
        data-outer-media-kind="video"
        data-outer-media-state="unplayable"
        data-outer-media-name={attachment.name}
        data-outer-media-src={video.src}
      >
        <span {...stylex.props(s0.kind)}>{fileKindLabel(attachment)}</span>
        <p {...stylex.props(s0.videoErrorMessage)}>
          This video can&apos;t be played
        </p>
        <span {...stylex.props(s0.videoErrorName)}>{attachment.name}</span>
        {/^(https?:|blob:|data:)/iu.test(video.src) ? (
          <a
            {...stylex.props(s0.download)}
            href={video.src}
            download={attachment.name}
            rel="noopener noreferrer"
            aria-label={`Download ${attachment.name}`}
            title={`Download ${attachment.name}`}
          >
            <Icon name="download" size={12} tone="inherit" />
          </a>
        ) : null}
      </div>
    )
  }
  return (
    <button
      {...stylex.props(s0.imageAttachment, s0.videoAttachment, s0.mediaBorder)}
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      aria-label={`Play ${attachment.name}`}
      data-outer-media-kind="video"
      data-outer-media-name={attachment.name}
      data-outer-media-src={video.src}
    >
      <video
        ref={checkVideo}
        {...stylex.props(s0.videoThumbnail)}
        src={video.src}
        poster={video.poster}
        preload={preloadMetadata ? "metadata" : "none"}
        muted
        playsInline
        aria-hidden="true"
        onLoadedMetadata={(event) => {
          const element = event.currentTarget
          if (element.videoWidth === 0 && element.videoHeight === 0)
            setFailedSrc(video.src)
        }}
        onError={() => setFailedSrc(video.src)}
      />
      <span {...stylex.props(s0.playOverlay)} aria-hidden="true">
        <span {...stylex.props(s0.playCircle)}>
          <span {...stylex.props(s0.playTriangle)} />
        </span>
      </span>
    </button>
  )
}

export function Attachment({
  attachment,
  onOpen,
  accentColor,
  outgoingColor,
}: {
  readonly attachment: AttachmentPresentation
  readonly onOpen: (thumbnail?: HTMLElement) => void
  readonly accentColor?: string
  readonly outgoingColor?: string
}) {
  return attachment.location ? (
    <LocationAttachment
      location={attachment.location}
      outgoingColor={outgoingColor}
    />
  ) : attachment.audio ? (
    <AudioAttachment
      audio={attachment.audio}
      name={attachment.name}
      accentColor={accentColor}
      outgoingColor={outgoingColor}
    />
  ) : attachment.video !== undefined ? (
    <VideoAttachment
      attachment={attachment}
      video={attachment.video}
      onOpen={onOpen}
      outgoingColor={outgoingColor}
    />
  ) : attachment.preview === undefined ? (
    <div
      {...stylex.props(
        s0.attachment,
        outgoingColor !== undefined &&
          s0.outgoing(outgoingColor, messageForegroundColor(outgoingColor)),
        stylex.defaultMarker(),
      )}
    >
      <button
        {...stylex.props(s0.open)}
        type="button"
        onClick={(event) =>
          onOpen(event.currentTarget.parentElement ?? undefined)
        }
        aria-label={`Open ${attachment.name}`}
      >
        <span {...stylex.props(s0.kind)}>{fileKindLabel(attachment)}</span>
        <span {...stylex.props(s0.excerpt)}>{attachment.description}</span>
        <span {...stylex.props(s0.name)}>{attachment.name}</span>
      </button>
      {attachment.document !== undefined &&
      /^(https?:|blob:|data:)/iu.test(attachment.document.src) ? (
        <a
          {...stylex.props(s0.download)}
          href={attachment.document.src}
          download={attachment.name}
          rel="noopener noreferrer"
          aria-label={`Download ${attachment.name}`}
          title={`Download ${attachment.name}`}
        >
          <Icon name="download" size={12} tone="inherit" />
        </a>
      ) : null}
    </div>
  ) : (
    <button
      {...stylex.props(s0.imageAttachment)}
      type="button"
      onClick={(event) => onOpen(event.currentTarget)}
      aria-label={`Open ${attachment.name}`}
    >
      <ArrivingImage
        src={attachment.preview.src}
        alt={attachment.preview.alt}
        name={attachment.name}
        width={attachment.preview.width}
        height={attachment.preview.height}
      />
    </button>
  )
}

export function MessageAttachments({
  attachments,
  onOpen,
  accentColor,
  outgoingColor,
}: {
  readonly accentColor?: string
  readonly outgoingColor?: string
  readonly attachments: ReadonlyArray<AttachmentPresentation>
  readonly onOpen: (
    attachment: AttachmentPresentation,
    gallery?: ReadonlyArray<AttachmentPresentation>,
    thumbnail?: HTMLElement,
  ) => void
}) {
  const images = attachments.filter(
    (attachment) =>
      attachment.preview !== undefined &&
      attachment.video === undefined &&
      attachment.audio === undefined,
  )
  const files = attachments.filter(
    (attachment) =>
      attachment.preview === undefined &&
      attachment.video === undefined &&
      attachment.audio === undefined,
  )
  const videos = attachments.filter(
    (attachment) => attachment.video !== undefined,
  )
  const shown = images.slice(0, 4)
  const single = images.length === 1 ? images[0] : undefined
  return (
    <>
      {single ? (
        <Attachment
          attachment={single}
          outgoingColor={outgoingColor}
          onOpen={(thumbnail) => onOpen(single, undefined, thumbnail)}
        />
      ) : images.length > 1 ? (
        <div
          {...stylex.props(s0.gallery, s0.mediaBorder)}
          data-outer-media-group=""
          aria-label="Image attachments"
        >
          {shown.map((attachment, index) => {
            const remaining = index === 3 ? images.length - 4 : 0
            return (
              <button
                key={attachment.id}
                type="button"
                {...stylex.props(s0.galleryTile)}
                aria-label={
                  remaining > 0
                    ? `Show ${remaining} more images`
                    : `Open ${attachment.name}`
                }
                onClick={(event) =>
                  onOpen(attachment, images, event.currentTarget)
                }
              >
                {attachment.preview === undefined ? null : (
                  <ArrivingImage
                    src={attachment.preview.src}
                    alt={attachment.preview.alt}
                    name={attachment.name}
                    width={attachment.preview.width}
                    height={attachment.preview.height}
                    tile
                  />
                )}
                {remaining > 0 ? (
                  <span {...stylex.props(s0.remaining)}>+{remaining}</span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}
      {videos.map((attachment) => (
        <Attachment
          key={attachment.id}
          attachment={attachment}
          outgoingColor={outgoingColor}
          onOpen={(thumbnail) => onOpen(attachment, undefined, thumbnail)}
        />
      ))}
      {attachments
        .filter((attachment) => attachment.audio !== undefined)
        .map((attachment) => (
          <AudioAttachment
            key={attachment.id}
            audio={attachment.audio!}
            name={attachment.name}
            accentColor={accentColor}
            outgoingColor={outgoingColor}
          />
        ))}
      {files.length === 0 ? null : (
        <div
          {...stylex.props(
            s0.files,
            outgoingColor !== undefined && s0.outgoingFiles,
          )}
        >
          {files.map((attachment) => (
            <Attachment
              key={attachment.id}
              attachment={attachment}
              accentColor={accentColor}
              outgoingColor={outgoingColor}
              onOpen={(thumbnail) => onOpen(attachment, undefined, thumbnail)}
            />
          ))}
        </div>
      )}
    </>
  )
}
