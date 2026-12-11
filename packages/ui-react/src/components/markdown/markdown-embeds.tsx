import { styles as s0 } from "#components/markdown/markdown-embeds.stylex"
import * as stylex from "@stylexjs/stylex"
import { AudioAttachment } from "#components/attachment/audio-attachment"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import type { LinkCardAction } from "#components/link-card/link-card"
import {
  PointerMenu,
  type PointerMenuItem,
} from "#components/popup-menu/popup-menu"
import {
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useRef,
  useState,
} from "react"
import { observeIntersection } from "#internal/observe-intersection"
import {
  getKnownMediaDimensions,
  isMediaImageDecoded,
  rememberDecodedMediaImage,
} from "#internal/media-preload-cache"

const EMBED_PRELOAD_MARGIN = "300px 0px"
const DEFAULT_MEDIA_ASPECT = "16 / 9"

const aspectRatioOf = (
  width: number | undefined,
  height: number | undefined,
): string =>
  width !== undefined && height !== undefined && width > 0 && height > 0
    ? `${width} / ${height}`
    : DEFAULT_MEDIA_ASPECT

export interface MarkdownArtifactPreviewLine {
  readonly kind: "context" | "add" | "del"
  readonly text: string
}

export interface MarkdownArtifactPreview {
  readonly filePath?: string
  readonly hunkHeader?: string
  readonly lines: ReadonlyArray<MarkdownArtifactPreviewLine>
}

export type MarkdownMediaEmbed =
  | {
      readonly kind: "image"
      readonly src: string
      readonly alt?: string
      readonly caption?: string
      readonly badge?: string
      readonly width?: number
      readonly height?: number
      readonly onOpen?: (thumbnail?: HTMLElement) => void
    }
  | {
      readonly kind: "video"
      readonly src: string
      readonly poster?: string
      readonly durationSeconds?: number
      readonly caption?: string
      readonly name?: string
      readonly width?: number
      readonly height?: number
      readonly onOpen?: (thumbnail?: HTMLElement) => void
    }
  | {
      readonly kind: "audio"
      readonly src: string
      readonly durationSeconds?: number
      readonly waveform?: ReadonlyArray<number>
      readonly caption?: string
      readonly name?: string
    }
  | {
      readonly kind: "artifact"
      readonly id?: string
      readonly name: string
      readonly badge?: string
      readonly meta?: string
      readonly caption?: string
      readonly downloadUrl?: string
      readonly downloadName?: string
      readonly additions?: number
      readonly deletions?: number
      readonly preview?: MarkdownArtifactPreview
      readonly peekAvailable?: boolean
      readonly previewLoading?: boolean
      readonly expanded?: boolean
      readonly onExpandedChange?: (expanded: boolean) => void
      readonly onOpen?: () => void
    }
  | {
      readonly kind: "link"
      readonly title: string
      readonly address: string
      readonly image?: string
      readonly caption?: string
      readonly closed?: boolean
      readonly note?: string
      readonly action?: LinkCardAction
      readonly menu?: ReadonlyArray<PointerMenuItem>
    }

export type MarkdownCompareSide = {
  readonly src: string
  readonly alt: string
  readonly badge: string
  readonly caption?: string
  readonly width?: number
  readonly height?: number
  readonly onOpen?: (thumbnail?: HTMLElement) => void
}

const formatDuration = (seconds: number): string => {
  const rounded = Math.max(0, Math.round(seconds))
  const minutes = Math.floor(rounded / 60)
  const remainder = rounded % 60
  return `${minutes}:${String(remainder).padStart(2, "0")}`
}

export interface MarkdownCompareLabel {
  readonly badge: string
  readonly caption?: string
}

export function splitCompareLabel(
  text: string,
  fallbackBadge: string,
): MarkdownCompareLabel {
  const trimmed = text.trim()
  if (trimmed.length === 0) return { badge: fallbackBadge }
  const separator =
    /^(Before|After|Old|New|Light|Dark)\s*(?:—|--|:|-)\s*(.+)$/iu
  const match = separator.exec(trimmed)
  if (match !== null) {
    return {
      badge: match[1] ?? fallbackBadge,
      caption: match[2]?.trim() || undefined,
    }
  }
  if (trimmed.length <= 16) return { badge: trimmed }
  return { badge: fallbackBadge, caption: trimmed }
}

function FramedEmbedImage({
  src,
  alt,
  width,
  height,
}: {
  readonly src: string
  readonly alt: string
  readonly width?: number
  readonly height?: number
}) {
  const [loaded, setLoaded] = useState(() => isMediaImageDecoded(src))
  const known = getKnownMediaDimensions(src)
  const resolvedWidth = width ?? known?.width
  const resolvedHeight = height ?? known?.height
  const bindImage = useCallback(
    (element: HTMLImageElement | null) => {
      if (
        element !== null &&
        !loaded &&
        element.complete &&
        element.naturalWidth > 0
      ) {
        rememberDecodedMediaImage(
          src,
          element.naturalWidth || resolvedWidth,
          element.naturalHeight || resolvedHeight,
        )
        setLoaded(true)
      }
    },
    [loaded, resolvedHeight, resolvedWidth, src],
  )
  return (
    <img
      ref={bindImage}
      {...stylex.props(s0.image, !loaded && s0.imageLoading)}
      src={src}
      alt={alt}
      width={resolvedWidth}
      height={resolvedHeight}
      decoding="async"
      onLoad={(event) => {
        const element = event.currentTarget
        rememberDecodedMediaImage(
          src,
          element.naturalWidth || resolvedWidth,
          element.naturalHeight || resolvedHeight,
        )
        if (!loaded) setLoaded(true)
      }}
      onError={() => setLoaded(true)}
    />
  )
}

export function InlineImageEmbed({
  embed,
}: {
  readonly embed: Extract<MarkdownMediaEmbed, { readonly kind: "image" }>
}) {
  const alt = embed.alt ?? embed.caption ?? ""
  const known = getKnownMediaDimensions(embed.src)
  const aspectRatio = aspectRatioOf(
    embed.width ?? known?.width,
    embed.height ?? known?.height,
  )
  const image = (
    <FramedEmbedImage
      src={embed.src}
      alt={alt}
      width={embed.width}
      height={embed.height}
    />
  )
  return (
    <figure {...stylex.props(s0.figure)} data-outer-markdown-embed="image">
      <div {...stylex.props(s0.mediaStage, s0.mediaStageFramed(aspectRatio))}>
        {embed.onOpen === undefined ? (
          image
        ) : (
          <button
            type="button"
            {...stylex.props(s0.imageTrigger)}
            aria-label={alt.length > 0 ? `Open ${alt}` : "Open image"}
            onClick={(event) => embed.onOpen?.(event.currentTarget)}
          >
            {image}
          </button>
        )}
      </div>
      {embed.caption !== undefined && embed.caption.trim().length > 0 ? (
        <figcaption {...stylex.props(s0.caption)}>
          <span {...stylex.props(s0.captionText)}>{embed.caption}</span>
        </figcaption>
      ) : null}
    </figure>
  )
}

export function InlineVideoEmbed({
  embed,
}: {
  readonly embed: Extract<MarkdownMediaEmbed, { readonly kind: "video" }>
}) {
  const [preloadMetadata, setPreloadMetadata] = useState(false)
  const bindVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      if (element === null || preloadMetadata) return undefined
      return observeIntersection(
        element,
        (entry) => {
          if (entry.isIntersecting) setPreloadMetadata(true)
        },
        { rootMargin: EMBED_PRELOAD_MARGIN },
      )
    },
    [preloadMetadata],
  )
  const caption = embed.caption?.trim()
  const aspectRatio = aspectRatioOf(embed.width, embed.height)
  const duration =
    embed.durationSeconds === undefined
      ? undefined
      : formatDuration(embed.durationSeconds)
  return (
    <figure {...stylex.props(s0.figure)} data-outer-markdown-embed="video">
      <div {...stylex.props(s0.mediaStage, s0.mediaStageFramed(aspectRatio))}>
        <video
          ref={bindVideo}
          {...stylex.props(s0.video)}
          src={embed.src}
          poster={embed.poster}
          controls
          playsInline
          preload={preloadMetadata ? "metadata" : "none"}
          aria-label={caption || embed.name || "Video"}
        />
        {embed.onOpen === undefined ? null : (
          <button
            type="button"
            {...stylex.props(s0.openOverlay)}
            aria-label={`Expand ${embed.name ?? "video"}`}
            title="Open in viewer"
            onClick={(event) => embed.onOpen?.(event.currentTarget)}
          >
            <Icon name="external" size={14} tone="inherit" />
          </button>
        )}
      </div>
      {(caption !== undefined && caption.length > 0) ||
      duration !== undefined ? (
        <figcaption {...stylex.props(s0.caption)}>
          <span {...stylex.props(s0.captionText)}>
            {caption && caption.length > 0 ? caption : (embed.name ?? "Video")}
          </span>
          {duration === undefined ? null : (
            <span {...stylex.props(s0.captionMeta)}>{duration}</span>
          )}
        </figcaption>
      ) : null}
    </figure>
  )
}

export function InlineAudioEmbed({
  embed,
}: {
  readonly embed: Extract<MarkdownMediaEmbed, { readonly kind: "audio" }>
}) {
  const caption = embed.caption?.trim()
  return (
    <div {...stylex.props(s0.audioWrap)} data-outer-markdown-embed="audio">
      <AudioAttachment
        audio={{
          src: embed.src,
          durationSeconds: embed.durationSeconds,
          waveform: embed.waveform,
        }}
        name={embed.name ?? caption ?? "Audio"}
      />
      {caption !== undefined && caption.length > 0 ? (
        <p {...stylex.props(s0.audioCaption)}>{caption}</p>
      ) : null}
    </div>
  )
}

function InlineLinkGlobe() {
  return (
    <svg
      {...stylex.props(s0.linkGlobe)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
    </svg>
  )
}

const LINK_INTERACTIVE_CONTROLS = "button, a, input, textarea, select"

export function InlineLinkEmbed({
  embed,
}: {
  readonly embed: Extract<MarkdownMediaEmbed, { readonly kind: "link" }>
}) {
  const closed = embed.closed === true
  const open =
    embed.action?.kind === "open" && !closed ? embed.action : undefined
  const busy = open?.opening === true
  const canOpen = open !== undefined && !busy
  const caption = embed.caption?.trim()
  const showCaption =
    caption !== undefined &&
    caption.length > 0 &&
    caption.toLowerCase() !== embed.title.trim().toLowerCase()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const selectionAtPress = useRef("")

  const onPointerDown = canOpen
    ? (event: PointerEvent<HTMLDivElement>) => {
        if (event.isPrimary) {
          selectionAtPress.current = window.getSelection()?.toString() ?? ""
        }
      }
    : undefined

  const onClick = canOpen
    ? (event: MouseEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || event.button !== 0 || event.detail > 1)
          return
        const target = event.target
        if (
          target instanceof Element &&
          target.closest(LINK_INTERACTIVE_CONTROLS) !== null
        )
          return
        const selected = window.getSelection()?.toString() ?? ""
        if (selected !== "" && selected !== selectionAtPress.current) return
        open.onOpen(cardRef.current ?? undefined)
      }
    : undefined

  const card = (
    <div
      ref={cardRef}
      {...stylex.props(
        s0.linkCard,
        open !== undefined && (busy ? s0.linkCardOpening : s0.linkCardOpenable),
        closed && s0.linkCardClosed,
      )}
      data-link-card={embed.title}
      aria-busy={busy || undefined}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      {embed.image === undefined ? null : (
        <div {...stylex.props(s0.linkPicture)}>
          <img
            {...stylex.props(s0.linkImage)}
            src={embed.image}
            alt=""
            decoding="async"
            onLoad={(event) => {
              const element = event.currentTarget
              rememberDecodedMediaImage(
                embed.image!,
                element.naturalWidth || undefined,
                element.naturalHeight || undefined,
              )
            }}
          />
        </div>
      )}
      <div {...stylex.props(s0.linkRow)}>
        {embed.image === undefined ? (
          <div {...stylex.props(s0.linkIconBadge)}>
            <InlineLinkGlobe />
          </div>
        ) : null}
        <div {...stylex.props(s0.linkText)}>
          <span {...stylex.props(s0.linkTitle)}>{embed.title}</span>
          <span {...stylex.props(s0.linkAddress)}>{embed.address}</span>
          {embed.note === undefined ? null : (
            <span {...stylex.props(s0.linkNote)}>{embed.note}</span>
          )}
        </div>
        {embed.action === undefined || closed ? null : (
          <div {...stylex.props(s0.linkAction)}>
            {embed.action.kind === "open" ? (
              <>
                <Button
                  variant="outline"
                  onPress={() =>
                    embed.action?.kind === "open" &&
                    embed.action.onOpen(cardRef.current ?? undefined)
                  }
                  loading={embed.action.opening === true}
                  loadingLabel="Opening"
                >
                  Open
                </Button>
                {embed.action.onOpenExternal === undefined ? null : (
                  <IconButton
                    icon="external"
                    label={
                      embed.action.externalLabel ?? "Open in external browser"
                    }
                    native
                    size="compact"
                    disabled={embed.action.openingExternal === true}
                    onPress={embed.action.onOpenExternal}
                  />
                )}
              </>
            ) : (
              <Button variant="outline" onPress={embed.action.onCopy}>
                {embed.action.copied === true ? "Copied" : "Copy"}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )

  return (
    <figure {...stylex.props(s0.linkWrap)} data-outer-markdown-embed="link">
      {embed.menu !== undefined && embed.menu.length > 0 ? (
        <PointerMenu
          label="Link actions"
          items={embed.menu}
          triggerXstyle={s0.linkMenuTrigger}
        >
          {card}
        </PointerMenu>
      ) : (
        card
      )}
      {showCaption ? (
        <figcaption {...stylex.props(s0.caption)}>
          <span {...stylex.props(s0.captionText)}>{caption}</span>
        </figcaption>
      ) : null}
    </figure>
  )
}

export function InlineArtifactStrip({
  embed,
}: {
  readonly embed: Extract<MarkdownMediaEmbed, { readonly kind: "artifact" }>
}) {
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = embed.expanded ?? localExpanded
  const setExpanded = (next: boolean) => {
    setLocalExpanded(next)
    embed.onExpandedChange?.(next)
  }
  const hasPreviewLines =
    embed.preview !== undefined && embed.preview.lines.length > 0
  const canPeek =
    hasPreviewLines ||
    embed.peekAvailable === true ||
    embed.previewLoading === true
  const badge = embed.badge ?? "file"
  const caption = embed.caption?.trim()
  const showCaption =
    caption !== undefined &&
    caption.length > 0 &&
    caption.toLowerCase() !== embed.name.trim().toLowerCase()
  const downloadUrl =
    embed.downloadUrl !== undefined &&
    /^(https?:|blob:|data:)/iu.test(embed.downloadUrl)
      ? embed.downloadUrl
      : undefined
  const togglePreview = () => {
    if (canPeek) setExpanded(!expanded)
    else embed.onOpen?.()
  }
  return (
    <figure
      {...stylex.props(s0.artifactWrap)}
      data-outer-markdown-embed="artifact"
    >
      <div {...stylex.props(s0.artifactRow)}>
        <button
          type="button"
          {...stylex.props(
            s0.artifactPrimary,
            !canPeek && embed.onOpen === undefined && s0.artifactStatic,
          )}
          aria-expanded={canPeek ? expanded : undefined}
          onClick={togglePreview}
        >
          <span {...stylex.props(s0.artifactKind)}>{badge}</span>
          <span {...stylex.props(s0.artifactName)} title={embed.name}>
            {embed.name}
          </span>
          {embed.additions === undefined ? null : (
            <span {...stylex.props(s0.diffStatAdd)}>+{embed.additions}</span>
          )}
          {embed.deletions === undefined ? null : (
            <span {...stylex.props(s0.diffStatDel)}>−{embed.deletions}</span>
          )}
          {embed.meta === undefined ? null : (
            <span {...stylex.props(s0.artifactMeta)}>· {embed.meta}</span>
          )}
        </button>

        <div {...stylex.props(s0.artifactControls)}>
          {canPeek ? (
            <button
              type="button"
              {...stylex.props(s0.stripAction)}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <span>{expanded ? "Hide" : "Peek"}</span>
              <span
                {...stylex.props(s0.chevron, expanded && s0.chevronOpen)}
                aria-hidden="true"
              >
                <Icon name="chevron-down" size={14} tone="inherit" />
              </span>
            </button>
          ) : null}
          {downloadUrl === undefined ? null : (
            <a
              {...stylex.props(s0.stripAction)}
              href={downloadUrl}
              download={embed.downloadName ?? embed.name}
              rel="noopener noreferrer"
              aria-label={`Download ${embed.name}`}
              title={`Download ${embed.name}`}
            >
              <Icon name="download" size={14} tone="inherit" />
            </a>
          )}
          {embed.onOpen === undefined ? null : (
            <button
              type="button"
              {...stylex.props(s0.stripAction)}
              aria-label={`Open ${embed.name}`}
              title={`Open ${embed.name}`}
              onClick={embed.onOpen}
            >
              <Icon name="external" size={14} tone="inherit" />
            </button>
          )}
        </div>
      </div>

      {canPeek ? (
        <div
          {...stylex.props(s0.previewTrack, expanded && s0.previewTrackOpen)}
          aria-hidden={!expanded || undefined}
          inert={!expanded || undefined}
        >
          <div {...stylex.props(s0.previewClip)}>
            <div {...stylex.props(s0.previewBody)}>
              {hasPreviewLines && embed.preview !== undefined ? (
                <>
                  {embed.preview.filePath !== undefined ||
                  embed.preview.hunkHeader !== undefined ? (
                    <div {...stylex.props(s0.previewHeader)}>
                      <span {...stylex.props(s0.previewPath)}>
                        {embed.preview.filePath ?? ""}
                      </span>
                      {embed.preview.hunkHeader === undefined ? null : (
                        <span>{embed.preview.hunkHeader}</span>
                      )}
                    </div>
                  ) : null}
                  <pre {...stylex.props(s0.previewCode)}>
                    <code>
                      {embed.preview.lines.map((line, index) => (
                        <span
                          key={index}
                          {...stylex.props(
                            s0.diffLine,
                            line.kind === "add" && s0.diffLineAdd,
                            line.kind === "del" && s0.diffLineDel,
                          )}
                        >
                          {line.text}
                        </span>
                      ))}
                    </code>
                  </pre>
                </>
              ) : (
                <div {...stylex.props(s0.previewHeader)}>
                  <span>
                    {embed.previewLoading === true
                      ? "Loading diff preview…"
                      : "Preview unavailable. Open the diff to view changes."}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
      {showCaption ? (
        <figcaption {...stylex.props(s0.caption)}>
          <span {...stylex.props(s0.captionText)}>{caption}</span>
        </figcaption>
      ) : null}
    </figure>
  )
}

export function CompareEmbed({
  title,
  before,
  after,
}: {
  readonly title?: string
  readonly before: MarkdownCompareSide
  readonly after: MarkdownCompareSide
}) {
  const [mode, setMode] = useState<"side" | "slider">("side")
  const [position, setPosition] = useState(50)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)

  const updateFromClientX = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (rect === undefined || rect.width <= 0) return
    const next = Math.max(
      4,
      Math.min(96, ((clientX - rect.left) / rect.width) * 100),
    )
    setPosition(next)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    updateFromClientX(event.clientX)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    updateFromClientX(event.clientX)
  }

  const onPointerUp = () => {
    dragging.current = false
  }

  return (
    <section
      {...stylex.props(s0.figure)}
      aria-label={title ?? "Visual comparison"}
      data-outer-markdown-embed="compare"
    >
      {mode === "side" ? (
        <div {...stylex.props(s0.compareStageWrap)}>
          <div {...stylex.props(s0.compareGrid)}>
            {(
              [
                { side: before, isAfter: false },
                { side: after, isAfter: true },
              ] as const
            ).map(({ side, isAfter }, index) => {
              const known = getKnownMediaDimensions(side.src)
              const aspectRatio = aspectRatioOf(
                side.width ?? known?.width,
                side.height ?? known?.height,
              )
              const img = (
                <FramedEmbedImage
                  src={side.src}
                  alt={side.alt}
                  width={side.width}
                  height={side.height}
                />
              )
              return (
                <figure key={index} {...stylex.props(s0.comparePane)}>
                  <div
                    {...stylex.props(
                      s0.mediaStage,
                      s0.mediaStageFramed(aspectRatio),
                    )}
                  >
                    {side.onOpen === undefined ? (
                      img
                    ) : (
                      <button
                        type="button"
                        {...stylex.props(s0.imageTrigger)}
                        aria-label={`Open ${side.badge} image`}
                        onClick={(event) => side.onOpen?.(event.currentTarget)}
                      >
                        {img}
                      </button>
                    )}
                    <span
                      {...stylex.props(
                        s0.compareBadge,
                        s0.compareBadgeStart,
                        isAfter && s0.compareBadgeAfter,
                      )}
                    >
                      {side.badge}
                    </span>
                    {isAfter ? (
                      <button
                        type="button"
                        {...stylex.props(s0.floatingControl)}
                        onClick={() => setMode("slider")}
                      >
                        Slider
                      </button>
                    ) : null}
                  </div>
                  {side.caption === undefined ? null : (
                    <figcaption {...stylex.props(s0.caption)}>
                      <span {...stylex.props(s0.captionText)}>
                        {side.caption}
                      </span>
                    </figcaption>
                  )}
                </figure>
              )
            })}
          </div>
        </div>
      ) : (
        <div {...stylex.props(s0.compareStageWrap)}>
          <div
            ref={stageRef}
            {...stylex.props(
              s0.sliderStage,
              s0.mediaStageFramed(
                aspectRatioOf(
                  after.width ?? before.width,
                  after.height ?? before.height,
                ),
              ),
            )}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <img
              {...stylex.props(s0.sliderImage)}
              src={after.src}
              alt={after.alt}
              decoding="async"
              draggable={false}
            />
            <div
              {...stylex.props(s0.sliderOverlay)}
              style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
            >
              <img
                {...stylex.props(s0.sliderImage)}
                src={before.src}
                alt={before.alt}
                decoding="async"
                draggable={false}
              />
            </div>
            <span {...stylex.props(s0.compareBadge, s0.compareBadgeStart)}>
              {before.badge}
            </span>
            <span
              {...stylex.props(
                s0.compareBadge,
                s0.compareBadgeEnd,
                s0.compareBadgeAfter,
              )}
            >
              {after.badge}
            </span>
            <div
              role="slider"
              tabIndex={0}
              aria-label="Before and after comparison position"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(position)}
              {...stylex.props(s0.sliderLine)}
              style={{ left: `${position}%` }}
              onKeyDown={(event) => {
                const step = event.shiftKey ? 10 : 4
                if (event.key === "ArrowLeft") {
                  event.preventDefault()
                  setPosition((value) => Math.max(4, value - step))
                } else if (event.key === "ArrowRight") {
                  event.preventDefault()
                  setPosition((value) => Math.min(96, value + step))
                } else if (event.key === "Home") {
                  event.preventDefault()
                  setPosition(4)
                } else if (event.key === "End") {
                  event.preventDefault()
                  setPosition(96)
                }
              }}
            >
              <div {...stylex.props(s0.sliderKnob)} aria-hidden="true">
                <Icon name="code" size={14} tone="inherit" />
              </div>
            </div>
          </div>
          <button
            type="button"
            {...stylex.props(s0.floatingControl)}
            onClick={(event) => {
              event.stopPropagation()
              setMode("side")
            }}
          >
            Side-by-side
          </button>
        </div>
      )}
      {title !== undefined && title.trim().length > 0 && mode === "slider" ? (
        <div {...stylex.props(s0.caption)}>
          <span {...stylex.props(s0.captionText)}>{title}</span>
          <span {...stylex.props(s0.captionMeta)}>{Math.round(position)}%</span>
        </div>
      ) : null}
    </section>
  )
}
