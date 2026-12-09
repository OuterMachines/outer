import {
  LocationAttachment,
  type LocationPresentation,
} from "#components/attachment/location-attachment"
import { styles as s0 } from "#components/attachment/attachment.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { AudioAttachment } from "#components/attachment/audio-attachment"
import { messageForegroundColor } from "@outer/design-contract"
import { useCallback, useState } from "react"
import { flushSync } from "react-dom"
import {
  animateSentArrival,
  prefersReducedMotion,
} from "#components/space-thread-pane/conversation-motion"

const SHOWN_IMAGES_KEPT = 1024
const shownImages = new Set<string>()

const markImageShown = (src: string) => {
  shownImages.add(src)
  for (const oldest of shownImages) {
    if (shownImages.size <= SHOWN_IMAGES_KEPT) return
    shownImages.delete(oldest)
  }
}

function ArrivingImage({
  src,
  alt,
  name,
  tile = false,
}: {
  readonly src: string
  readonly alt: string
  readonly name: string
  readonly tile?: boolean
}) {
  const [shown, setShown] = useState(() => shownImages.has(src))
  const settleLoaded = useCallback(
    (image: HTMLImageElement | null) => {
      if (
        image === null ||
        shown ||
        !image.complete ||
        image.naturalWidth === 0
      )
        return
      markImageShown(src)
      setShown(true)
    },
    [shown, src],
  )
  return (
    <img
      ref={settleLoaded}
      {...stylex.props(
        tile ? s0.galleryImage : [s0.thumbnail, s0.mediaBorder],
        !shown && (tile ? s0.galleryImageLoading : s0.thumbnailLoading),
      )}
      src={src}
      alt={alt}
      data-outer-media-kind="image"
      data-outer-media-name={name}
      data-outer-media-src={src}
      onLoad={(event) => {
        markImageShown(src)
        if (shown) return
        const image = event.currentTarget
        flushSync(() => setShown(true))
        if (!prefersReducedMotion() && image.closest("[inert]") === null)
          animateSentArrival(image)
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
  }
  readonly preview?: { readonly src: string; readonly alt: string }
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
  const unplayable = failedSrc === video.src
  const checkVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      if (element !== null && element.error !== null) setFailedSrc(video.src)
    },
    [video.src],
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
        preload="metadata"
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
