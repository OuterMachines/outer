import {
  attachDocumentPreviewMotion,
  type DocumentPreviewMotion,
} from "#components/document-preview/document-preview-motion"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { Effect, Fiber } from "effect"
import {
  highlightDocument,
  type DocumentHighlight,
} from "#internal/document-highlight/document-highlight"
import type { OfficeDocumentKind } from "#internal/office-preview/office-protocol"
import { IconButton } from "#components/icon-button/icon-button"
import { Markdown } from "#components/markdown/markdown"
import { SegmentedControl } from "#components/segmented-control/segmented-control"
import {
  DiffSummary,
  DocumentDiff,
  TextDocumentDiff,
  type DiffFileSummary,
} from "#components/document-preview/document-diff"
import { styles as s } from "#components/document-preview/document-preview.stylex"
import { ZoomControls } from "#components/document-preview/zoom-controls"
import {
  attachPinchZoom,
  centerOf,
  clampZoom,
  zoomKeepingPoint,
  type ZoomRange,
} from "#internal/pinch-zoom/pinch-zoom"
import { PreviewThreadBody } from "#components/document-preview/preview-thread-body"
import { MessageSelectionQuoteMenu } from "#components/space-thread-pane/message-selection-quote"

const OfficeDocumentPreview = lazy(
  () => import("#components/document-preview/office/office-preview"),
)

export type OfficePreviewDocument = {
  readonly kind: OfficeDocumentKind
  readonly bytes: Uint8Array
}

export type DocumentPreviewComment = {
  readonly id: string
  readonly label: string
  readonly text: string
}

const OFFICE_COMMENT_LABELS = {
  pptx: "Comment on a slide",
  docx: "Comment on text",
  xlsx: "Comment on cells",
} satisfies Record<OfficeDocumentKind, string>

export type DocumentPreviewImage = {
  readonly src: string
  readonly alt: string
  readonly gallery?: ReadonlyArray<{
    readonly src: string
    readonly alt: string
    readonly name: string
  }>
  readonly initialIndex?: number
}

export type DocumentPreviewVideo = {
  readonly src: string
  readonly poster?: string
}

export type DocumentPreviewThread = {
  readonly title: string
  readonly content: ReactNode
  readonly composer?: ReactNode
  readonly actions?: ReactNode
}

function inferKindLabel(options: {
  readonly name: string
  readonly kindLabel?: string
  readonly office?: OfficePreviewDocument
  readonly pdfUrl?: string
  readonly diff?: boolean
  readonly diffByFile?: DiffByFile
  readonly video?: DocumentPreviewVideo
}): string | undefined {
  if (options.kindLabel) return options.kindLabel
  if (options.office) return options.office.kind.toUpperCase()
  if (options.pdfUrl) return "PDF"
  if (options.diff || options.diffByFile) return "Diff"
  const dot = options.name.lastIndexOf(".")
  if (dot > 0) {
    const ext = options.name.slice(dot + 1).trim()
    if (ext.length > 0 && ext.length <= 5) return ext.toUpperCase()
  }
  if (options.video) return "Video"
  return undefined
}

function DocumentCode({
  text,
  name,
}: {
  readonly text: string
  readonly name: string
}) {
  const [highlight, setHighlight] = useState<DocumentHighlight>()
  const load = useCallback(
    (element: HTMLPreElement | null) => {
      if (!element) return undefined
      const fiber = Effect.runFork(
        highlightDocument(text, name).pipe(
          Effect.match({
            onSuccess: (tokens) => setHighlight(tokens),
            onFailure: () => setHighlight(undefined),
          }),
        ),
      )
      return () => {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    [text, name],
  )
  return (
    <pre ref={load} {...stylex.props(s.code)}>
      {text.split("\n").map((line, index) => (
        <span key={index} {...stylex.props(s.line)}>
          <span {...stylex.props(s.number)} aria-hidden="true">
            {index + 1}
          </span>
          <code {...stylex.props(s.lineText)}>
            {highlight?.[index]?.length
              ? highlight[index]?.map((token) => (
                  <span
                    key={token.offset}
                    {...stylex.props(
                      s.token(token.color ?? "inherit"),
                      token.italic && s.italic,
                      token.bold && s.bold,
                    )}
                  >
                    {token.content}
                  </span>
                ))
              : line || "\n"}
          </code>
        </span>
      ))}
    </pre>
  )
}

type MarkdownView = "rendered" | "source"

const markdownViewSegments = [
  { id: "rendered", label: "Rendered" },
  { id: "source", label: "Source" },
] as const

const isMarkdownName = (name: string) => /\.(md|markdown)$/iu.test(name)

function DocumentBody({
  name,
  framed = false,
  onQuote,
  children,
}: {
  readonly name: string
  readonly framed?: boolean
  readonly onQuote?: (text: string) => void
  readonly children: ReactNode
}) {
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const attachBody = useCallback(
    (element: HTMLDivElement | null) => {
      setScroller(element)
      return bodyRef(element)
    },
    [bodyRef],
  )
  const insideBody = useCallback(
    (node: Node | null) =>
      node !== null && scroller?.contains(node) === true ? name : undefined,
    [scroller, name],
  )
  return (
    <div {...stylex.props(s.bodyStage)}>
      <div
        ref={attachBody}
        {...stylex.props(
          s.body,
          framed && s.pdfBody,
          scrollEdgeFade(bodyEdges),
        )}
        tabIndex={0}
        aria-label={`${name} content`}
        data-outer-find-root=""
      >
        {children}
      </div>
      {onQuote === undefined ? null : (
        <MessageSelectionQuoteMenu
          scroller={scroller}
          label="Quote"
          sourceOf={insideBody}
          onQuote={(selected) => onQuote(selected.text)}
        />
      )}
    </div>
  )
}

const isTextEntryTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest("input, textarea, select, [role=slider]") !== null)

const IMAGE_ZOOM: ZoomRange = { min: 0.5, max: 8 }
const MEDIA_PADDING = 24

type NaturalImageSize = {
  readonly src: string
  readonly width: number
  readonly height: number
}

function DocumentImageStage({
  image,
  onActiveNameChange,
}: {
  readonly image: DocumentPreviewImage
  readonly onActiveNameChange?: (name: string) => void
}) {
  const gallery =
    image.gallery && image.gallery.length > 0
      ? image.gallery
      : [{ src: image.src, alt: image.alt, name: image.alt }]
  const startIndex = Math.max(
    0,
    Math.min(gallery.length - 1, image.initialIndex ?? 0),
  )
  const [index, setIndex] = useState(startIndex)
  const [zoom, setZoom] = useState(1)
  const [natural, setNatural] = useState<NaturalImageSize>()
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)

  const current = gallery[index] ?? gallery[0]
  const step = (delta: number) => {
    const next = (index + delta + gallery.length) % gallery.length
    setIndex(next)
    setZoom(1)
    const entry = gallery[next]
    if (entry) onActiveNameChange?.(entry.name)
  }
  const stepWithArrowKeys = (element: HTMLDivElement | null) => {
    const view = element?.ownerDocument.defaultView
    if (!view || gallery.length < 2) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
        isTextEntryTarget(event.target)
      )
        return
      event.preventDefault()
      step(event.key === "ArrowRight" ? 1 : -1)
    }
    view.addEventListener("keydown", onKeyDown)
    return () => view.removeEventListener("keydown", onKeyDown)
  }

  const zoomAt = useCallback(
    (factor: number, clientX: number, clientY: number) => {
      const scroller = scrollerRef.current
      const target = imageRef.current
      if (!scroller || !target) return
      zoomKeepingPoint(scroller, target, clientX, clientY, () =>
        setZoom((value) => clampZoom(value * factor, IMAGE_ZOOM)),
      )
    },
    [],
  )

  const zoomAtCenter = (factor: number) => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const center = centerOf(scroller)
    zoomAt(factor, center.clientX, center.clientY)
  }

  const attachScroller = useCallback(
    (element: HTMLDivElement | null) => {
      scrollerRef.current = element
      if (!element) return undefined
      const measure = () => {
        const width = Math.max(0, element.clientWidth - MEDIA_PADDING * 2)
        const height = Math.max(0, element.clientHeight - MEDIA_PADDING * 2)
        setAvailable((previous) =>
          previous.width === width && previous.height === height
            ? previous
            : { width, height },
        )
      }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      const detachPinch = attachPinchZoom(element, (gesture) =>
        zoomAt(gesture.factor, gesture.clientX, gesture.clientY),
      )
      return () => {
        observer.disconnect()
        detachPinch()
      }
    },
    [zoomAt],
  )

  const naturalSize =
    current !== undefined && natural?.src === current.src ? natural : undefined
  const fit =
    naturalSize !== undefined && available.width > 0 && available.height > 0
      ? Math.min(
          1,
          available.width / naturalSize.width,
          available.height / naturalSize.height,
        )
      : undefined

  return (
    <div ref={stepWithArrowKeys} {...stylex.props(s.mediaStage)}>
      <div ref={attachScroller} {...stylex.props(s.mediaScroll)}>
        {current ? (
          <img
            ref={imageRef}
            src={current.src}
            alt={current.alt}
            draggable={false}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              if (naturalWidth > 0 && naturalHeight > 0) {
                setNatural({
                  src: current.src,
                  width: naturalWidth,
                  height: naturalHeight,
                })
              }
            }}
            onDoubleClick={(event) =>
              zoomAt(zoom === 1 ? 2 : 1 / zoom, event.clientX, event.clientY)
            }
            {...stylex.props(s.mediaImage)}
            style={
              naturalSize !== undefined && fit !== undefined
                ? {
                    width: naturalSize.width * fit * zoom,
                    height: naturalSize.height * fit * zoom,
                    maxWidth: "none",
                    maxHeight: "none",
                  }
                : undefined
            }
          />
        ) : null}
      </div>
      <div
        {...stylex.props(p0.glass, s.mediaToolbar)}
        role="toolbar"
        aria-label="Image controls"
      >
        <ZoomControls
          zoom={zoom}
          range={IMAGE_ZOOM}
          onZoomBy={zoomAtCenter}
          onReset={() => zoomAtCenter(1 / zoom)}
        />
        {gallery.length > 1 ? (
          <>
            <span aria-hidden="true" {...stylex.props(s.mediaToolbarDivider)} />
            <IconButton
              icon="back"
              label="Previous image"
              round
              size="compact"
              onPress={() => step(-1)}
            />
            <span {...stylex.props(s.mediaToolbarLabel)}>
              {`${String(index + 1)} / ${String(gallery.length)}`}
            </span>
            <IconButton
              icon="chevron"
              label="Next image"
              round
              size="compact"
              onPress={() => step(1)}
            />
          </>
        ) : null}
      </div>
    </div>
  )
}

type DiffFiles = {
  readonly text: string
  readonly files: ReadonlyArray<DiffFileSummary>
}

type DiffByFile = {
  readonly files: ReadonlyArray<DiffFileSummary>
  readonly largestBytes?: number
  readonly renderBody: (index: number) => ReactNode
}

function initialThreadOpen(defaultThreadOpen?: boolean): boolean {
  if (defaultThreadOpen !== undefined) return defaultThreadOpen
  if (typeof window === "undefined") return true
  return window.innerWidth >= 720
}

function initialDiffTreeOpen(): boolean {
  if (typeof window === "undefined") return true
  return window.innerWidth >= 820
}

export function DocumentPreview({
  name,
  kindLabel,
  meta,
  text,
  diff,
  diffByFile,
  pdfUrl,
  office,
  image,
  video,
  status,
  thread,
  defaultThreadOpen,
  onClose,
  onDownload,
  onComment,
  onQuote,
  origin,
}: {
  readonly name: string
  readonly kindLabel?: string
  readonly meta?: string
  readonly text?: string
  readonly diff?: boolean
  readonly diffByFile?: DiffByFile
  readonly pdfUrl?: string
  readonly office?: OfficePreviewDocument
  readonly image?: DocumentPreviewImage
  readonly video?: DocumentPreviewVideo
  readonly status?: string
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly onClose: () => void
  readonly onDownload?: () => void
  readonly onComment?: (comment: DocumentPreviewComment) => void
  readonly onQuote?: (text: string) => void
  readonly origin?: HTMLElement
}) {
  const title = useId()
  const [commentSession, setCommentSession] = useState<number>()
  const [diffFiles, setDiffFiles] = useState<DiffFiles>()
  const [officeState, setOfficeState] = useState<{
    readonly source: OfficePreviewDocument | undefined
    readonly details: string
    readonly hasNotes: boolean
  }>({ source: office, details: "", hasNotes: false })
  const [showNotes, setShowNotes] = useState(false)
  const [threadOpen, setThreadOpen] = useState(() =>
    initialThreadOpen(defaultThreadOpen),
  )
  const [diffTreeOpen, setDiffTreeOpen] = useState(initialDiffTreeOpen)
  const [galleryName, setGalleryName] = useState({ src: image?.src, name })
  const [markdownView, setMarkdownView] = useState<MarkdownView>("rendered")

  const activeName =
    image !== undefined && galleryName.src === image.src
      ? galleryName.name
      : name
  const officeDetails =
    office !== undefined && officeState.source === office
      ? officeState.details
      : ""
  const hasSpeakerNotes =
    office?.kind === "pptx" &&
    officeState.source === office &&
    officeState.hasNotes

  const handleOfficeDetails = useCallback(
    (details: string) => {
      setOfficeState((current) => ({
        source: office,
        details,
        hasNotes: current.source === office ? current.hasNotes : false,
      }))
    },
    [office],
  )
  const handleHasNotes = useCallback(
    (hasNotes: boolean) => {
      setOfficeState((current) => ({
        source: office,
        details: current.source === office ? current.details : "",
        hasNotes,
      }))
    },
    [office],
  )

  const motion = useRef<DocumentPreviewMotion>(undefined)
  const attachMotion = useCallback(
    (dialog: HTMLDialogElement | null) => {
      if (dialog === null) return undefined
      const started = attachDocumentPreviewMotion(dialog, origin)
      motion.current = started
      return () => {
        started.release()
        if (motion.current === started) motion.current = undefined
      }
    },
    [origin],
  )
  const noteDiffFiles = useCallback(
    (files: ReadonlyArray<DiffFileSummary>) => {
      if (text !== undefined) setDiffFiles({ text, files })
    },
    [text],
  )
  const close = () => {
    if (motion.current) motion.current.close(onClose)
    else onClose()
  }
  const [failedPdf, setFailedPdf] = useState<string>()
  const changedFiles =
    diffByFile !== undefined
      ? diffByFile.files
      : diff === true && diffFiles !== undefined && diffFiles.text === text
        ? diffFiles.files
        : undefined
  const formatLabel = inferKindLabel({
    name: activeName,
    kindLabel,
    office,
    pdfUrl,
    diff,
    diffByFile,
    video,
  })
  const detailText = officeDetails || meta
  const subtitleParts = [formatLabel, detailText].filter(
    (part): part is string => Boolean(part),
  )
  const showThreadPane = thread !== undefined && threadOpen
  const hasDiffTree = changedFiles !== undefined && changedFiles.length > 1
  const isMarkdown =
    isMarkdownName(name) &&
    diff !== true &&
    diffByFile === undefined &&
    pdfUrl === undefined &&
    office === undefined &&
    image === undefined &&
    video === undefined &&
    text !== undefined &&
    text.length > 0
  const quoteInThread =
    thread === undefined || onQuote === undefined
      ? undefined
      : (excerpt: string) => {
          setThreadOpen(true)
          onQuote(excerpt)
        }

  return (
    <Dialog
      isOpen
      ref={attachMotion}
      onOpenChange={(open: boolean) => {
        if (!open) close()
      }}
      purpose="info"
      padding={0}
      width={
        thread !== undefined
          ? "min(1400px, calc(100vw - 36px))"
          : "min(1120px, calc(100vw - 36px))"
      }
      maxHeight="calc(100dvh - 36px)"
      aria-labelledby={title}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div
        {...stylex.props(s.root, modalSurface.landing)}
        data-outer-document-content=""
        tabIndex={-1}
        data-autofocus=""
      >
        <div {...stylex.props(s.documentPane)}>
          <header
            {...stylex.props(s.header, hasDiffTree && s.headerWithLeading)}
          >
            {hasDiffTree ? (
              <IconButton
                icon="sidebar"
                label={diffTreeOpen ? "Hide file tree" : "Show file tree"}
                pressed={diffTreeOpen}
                native
                size="compact"
                onPress={() => setDiffTreeOpen((open) => !open)}
              />
            ) : null}
            <div {...stylex.props(s.heading)}>
              <h2 id={title} {...stylex.props(s.title)}>
                {activeName}
              </h2>
              {changedFiles !== undefined && changedFiles.length > 1 ? (
                <DiffSummary files={changedFiles} />
              ) : subtitleParts.length > 0 ? (
                <span {...stylex.props(s.meta)}>
                  {subtitleParts.join(" · ")}
                </span>
              ) : null}
            </div>
            <div {...stylex.props(s.actions)}>
              {isMarkdown ? (
                <SegmentedControl
                  label="Markdown view"
                  segments={markdownViewSegments}
                  selected={markdownView}
                  onSelect={(id) =>
                    setMarkdownView(id === "source" ? "source" : "rendered")
                  }
                />
              ) : null}
              {office !== undefined && onComment !== undefined ? (
                <IconButton
                  icon="inspect"
                  label={
                    commentSession === undefined
                      ? OFFICE_COMMENT_LABELS[office.kind]
                      : "Cancel comment"
                  }
                  pressed={commentSession !== undefined}
                  native
                  size="compact"
                  onPress={() =>
                    setCommentSession((current) =>
                      current === undefined ? Date.now() : undefined,
                    )
                  }
                />
              ) : null}
              {hasSpeakerNotes ? (
                <IconButton
                  icon={showNotes ? "eye-off" : "eye"}
                  label={
                    showNotes ? "Hide speaker notes" : "Show speaker notes"
                  }
                  pressed={showNotes}
                  native
                  size="compact"
                  onPress={() => setShowNotes((value) => !value)}
                />
              ) : null}
              <IconButton
                icon="download"
                label="Download file"
                native
                size="compact"
                disabled={!onDownload}
                onPress={onDownload}
              />
              {thread !== undefined ? (
                <IconButton
                  icon="sidebar-right"
                  label={threadOpen ? "Collapse thread" : "Show thread"}
                  pressed={threadOpen}
                  native
                  size="compact"
                  onPress={() => setThreadOpen((open) => !open)}
                />
              ) : null}
              {!showThreadPane ? (
                <IconButton
                  icon="close"
                  label="Close preview"
                  native
                  size="compact"
                  onPress={close}
                />
              ) : null}
            </div>
          </header>
          <div
            {...stylex.props(
              s.stageFrame,
              showThreadPane && s.stageFrameWithThread,
            )}
          >
            {image !== undefined ? (
              <DocumentImageStage
                key={`${image.src}:${String(image.initialIndex ?? 0)}`}
                image={image}
                onActiveNameChange={(nextName) =>
                  setGalleryName({ src: image.src, name: nextName })
                }
              />
            ) : video !== undefined ? (
              <div {...stylex.props(s.mediaStage)}>
                <div {...stylex.props(s.mediaScroll)}>
                  <video
                    key={video.src}
                    src={video.src}
                    poster={video.poster}
                    controls
                    playsInline
                    aria-label={activeName}
                    {...stylex.props(s.mediaVideo)}
                  />
                </div>
              </div>
            ) : diffByFile !== undefined ? (
              <DocumentDiff
                key={name}
                name={name}
                files={diffByFile.files}
                treeOpen={diffTreeOpen}
                {...(diffByFile.largestBytes === undefined
                  ? {}
                  : { largestBytes: diffByFile.largestBytes })}
                renderBody={diffByFile.renderBody}
              />
            ) : diff === true && pdfUrl === undefined && text ? (
              <TextDocumentDiff
                key={`${name}:${text}`}
                name={name}
                text={text}
                treeOpen={diffTreeOpen}
                onFiles={noteDiffFiles}
                fallback={
                  <DocumentBody name={name}>
                    <DocumentCode text={text} name={name} />
                  </DocumentBody>
                }
              />
            ) : office !== undefined ? (
              <DocumentBody name={name} framed>
                <Suspense
                  fallback={
                    <p {...stylex.props(s.status)} role="status">
                      Loading document…
                    </p>
                  }
                >
                  <OfficeDocumentPreview
                    key={`${name}:${office.kind}`}
                    kind={office.kind}
                    bytes={office.bytes}
                    showNotes={showNotes}
                    commenting={
                      commentSession === undefined || onComment === undefined
                        ? undefined
                        : {
                            session: commentSession,
                            onComment: (label, text) => {
                              onComment({
                                id: `office-comment-${String(commentSession)}-${String(Date.now())}`,
                                label,
                                text,
                              })
                              setCommentSession(undefined)
                            },
                            onExit: () => setCommentSession(undefined),
                          }
                    }
                    onDetails={handleOfficeDetails}
                    onHasNotesChange={handleHasNotes}
                  />
                </Suspense>
              </DocumentBody>
            ) : (
              <DocumentBody
                name={name}
                framed={pdfUrl !== undefined}
                {...(pdfUrl === undefined && quoteInThread !== undefined
                  ? { onQuote: quoteInThread }
                  : {})}
              >
                {pdfUrl !== undefined &&
                isSafePdfUrl(pdfUrl) &&
                failedPdf !== pdfUrl ? (
                  <iframe
                    key={pdfUrl}
                    src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`}
                    title={`${name} PDF preview`}
                    referrerPolicy="no-referrer"
                    onError={() => setFailedPdf(pdfUrl)}
                    {...stylex.props(s.pdf)}
                  />
                ) : pdfUrl !== undefined ? (
                  <p {...stylex.props(s.status)} role="status">
                    The PDF could not be displayed. Download it to open in
                    another app.
                  </p>
                ) : text === undefined ? (
                  <p {...stylex.props(s.status)} role="status">
                    {status ?? "Loading document…"}
                  </p>
                ) : text.length === 0 ? (
                  <p {...stylex.props(s.status)}>This document is empty.</p>
                ) : isMarkdown && markdownView === "rendered" ? (
                  <div {...stylex.props(s.markdown)}>
                    <Markdown
                      source={text}
                      label={`${name} rendered`}
                      variant="document"
                    />
                  </div>
                ) : (
                  <DocumentCode
                    key={`${name}:${text}`}
                    text={text}
                    name={name}
                  />
                )}
              </DocumentBody>
            )}
          </div>
        </div>
        {thread !== undefined ? (
          <div
            {...stylex.props(
              s.threadTrack,
              !showThreadPane && s.threadTrackCollapsed,
            )}
            aria-hidden={!showThreadPane || undefined}
            inert={!showThreadPane || undefined}
          >
            <div {...stylex.props(s.threadShell)}>
              <aside
                aria-label={`${thread.title} thread`}
                {...stylex.props(p0.floatingCard, s.threadPane)}
              >
                <header {...stylex.props(s.threadHeader)}>
                  <span {...stylex.props(s.threadTitle)}>{thread.title}</span>
                  <div {...stylex.props(s.actions)}>
                    {thread.actions}
                    <IconButton
                      icon="close"
                      label="Close preview"
                      native
                      size="compact"
                      onPress={close}
                    />
                  </div>
                </header>
                <PreviewThreadBody title={thread.title}>
                  {thread.content}
                </PreviewThreadBody>
                {thread.composer !== undefined ? (
                  <div {...stylex.props(s.threadComposer)}>
                    {thread.composer}
                  </div>
                ) : null}
              </aside>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}

function isSafePdfUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  return (
    parsed.protocol === "blob:" ||
    ((parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.username === "" &&
      parsed.password === "")
  )
}
