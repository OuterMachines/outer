import { LocationAttachment } from "#components/attachment/location-attachment"
import { styles as locationStyles } from "#components/attachment/location-attachment.stylex"
import { styles as s0 } from "#components/attachment-tray/attachment-tray.stylex"
import { styles as s1 } from "#internal/presentation/conversation.stylex"
import { styles as s2 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { type AttachmentPresentation } from "#components/attachment/attachment"

export function AttachmentTray({
  attachments,
  onRemove,
  onOpen,
}: {
  readonly attachments: readonly AttachmentPresentation[]
  readonly onRemove: (id: string) => void
  readonly onOpen: (id: string, thumbnail?: HTMLElement) => void
}) {
  return (
    <div
      {...stylex.props(s0.tray)}
      role="region"
      aria-label={`${attachments.length} attachments`}
      tabIndex={0}
    >
      {attachments.map((attachment) =>
        attachment.location ? (
          <div key={attachment.id} {...stylex.props(locationStyles.preview)}>
            <LocationAttachment location={attachment.location} />
            <span {...stylex.props(locationStyles.remove)}>
              <IconButton
                icon="close"
                size="compact"
                label="Remove current location"
                onPress={() => onRemove(attachment.id)}
              />
            </span>
          </div>
        ) : attachment.preview !== undefined ||
          attachment.video !== undefined ? (
          // An image is its own tile: the picture opens it, the remove
          // control rides its corner, and its media marks give it the same
          // Copy and Save menu a sent image has.
          <div key={attachment.id} {...stylex.props(s0.tile)}>
            <button
              {...stylex.props(s0.tileButton)}
              type="button"
              aria-label={attachment.name}
              onClick={(event) => onOpen(attachment.id, event.currentTarget)}
            >
              {attachment.video ? (
                <video
                  {...stylex.props(s0.tileImage)}
                  src={attachment.video.src}
                  poster={attachment.video.poster}
                  preload="metadata"
                  muted
                  playsInline
                  aria-hidden="true"
                  data-outer-media-kind="video"
                  data-outer-media-name={attachment.name}
                  data-outer-media-src={attachment.video.src}
                />
              ) : (
                <img
                  {...stylex.props(s0.tileImage)}
                  src={attachment.preview?.src}
                  alt={attachment.preview?.alt}
                  data-outer-media-kind="image"
                  data-outer-media-name={attachment.name}
                  data-outer-media-src={attachment.preview?.src}
                />
              )}
              {attachment.video ? (
                <span {...stylex.props(s0.videoMark)} aria-hidden="true">
                  ▶
                </span>
              ) : null}
            </button>
            <span {...stylex.props(s0.tileRemove)}>
              <IconButton
                icon="close"
                size="compact"
                round
                scrim
                label={`Remove ${attachment.name}`}
                onPress={() => onRemove(attachment.id)}
              />
            </span>
          </div>
        ) : (
          <div key={attachment.id} {...stylex.props(s0.chip)}>
            <Icon name="file" size={16} />
            <button
              {...stylex.props(s1.eventButton, s0.attachmentName, s2.truncate)}
              type="button"
              onClick={() => onOpen(attachment.id)}
            >
              {attachment.name}
            </button>
            <IconButton
              icon="close"
              size="compact"
              label={`Remove ${attachment.name}`}
              onPress={() => onRemove(attachment.id)}
            />
          </div>
        ),
      )}
    </div>
  )
}
