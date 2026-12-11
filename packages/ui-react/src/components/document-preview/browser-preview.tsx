import {
  attachDocumentPreviewMotion,
  type DocumentPreviewMotion,
} from "#components/document-preview/document-preview-motion"
import type { DocumentPreviewThread } from "#components/document-preview/document-preview"
import { styles as docStyles } from "#components/document-preview/document-preview.stylex"
import { styles as s } from "#components/document-preview/browser-preview.stylex"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import {
  useCallback,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react"

export type BrowserPreviewTab = {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly loading?: boolean
  readonly agentActive?: boolean
}

export type BrowserPreviewDownload = {
  readonly id: string
  readonly name: string
  readonly sizeLabel: string
}

export type BrowserPreviewCommentTarget = {
  readonly id: string
  readonly label: string
  readonly selector: string
  readonly excerpt?: string
  readonly rect: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  }
  readonly stageWidth: number
  readonly stageHeight: number
}

export type BrowserPreviewControlState =
  | { readonly mode: "idle" }
  | { readonly mode: "agent"; readonly status?: string }
  | { readonly mode: "user-taken-over"; readonly status?: string }

export interface BrowserPreviewProps {
  readonly title: string
  readonly url: string
  readonly placeLabel?: string
  readonly canGoBack?: boolean
  readonly canGoForward?: boolean
  readonly loading?: boolean
  readonly tabs?: ReadonlyArray<BrowserPreviewTab>
  readonly activeTabId?: string
  readonly control?: BrowserPreviewControlState
  readonly downloads?: ReadonlyArray<BrowserPreviewDownload>
  readonly picking?: boolean
  readonly commentTarget?: BrowserPreviewCommentTarget
  readonly statusMessage?: string
  readonly surface: ReactNode
  readonly thread?: DocumentPreviewThread
  readonly defaultThreadOpen?: boolean
  readonly origin?: HTMLElement
  readonly onNavigate?: (url: string) => void
  readonly onBack?: () => void
  readonly onForward?: () => void
  readonly onReload?: () => void
  readonly onSelectTab?: (tabId: string) => void
  readonly onCloseTab?: (tabId: string) => void
  readonly onNewTab?: () => void
  readonly onTakeControl?: () => void
  readonly onResumeAgent?: () => void
  readonly onOpenDownload?: (download: BrowserPreviewDownload) => void
  readonly onRemoveDownload?: (id: string) => void
  readonly onClearDownloads?: () => void
  readonly onTogglePick?: () => void
  readonly onSubmitElementComment?: (
    target: BrowserPreviewCommentTarget,
    comment: string,
  ) => void
  readonly onCancelElementComment?: () => void
  readonly onCaptureScreenshot?: () => void
  readonly onOpenExternal?: () => void
  readonly onClose: () => void
}

function initialThreadOpen(defaultThreadOpen?: boolean): boolean {
  if (defaultThreadOpen !== undefined) return defaultThreadOpen
  if (typeof window === "undefined") return true
  return window.innerWidth >= 720
}

function displayAddress(url: string): string {
  return url.replace(/^https?:\/\//u, "").replace(/\/$/u, "")
}

function commentPopoverPosition(target: BrowserPreviewCommentTarget) {
  const width = Math.min(320, Math.max(220, target.stageWidth - 24))
  const estimatedHeight = 48
  const maxLeft = Math.max(12, target.stageWidth - width - 12)
  const preferredLeft = target.rect.left + target.rect.width / 2 - width / 2
  const left = Math.max(12, Math.min(maxLeft, preferredLeft))
  const belowTop = target.rect.top + target.rect.height + 10
  const aboveTop = target.rect.top - estimatedHeight - 10
  const top =
    belowTop + estimatedHeight <= target.stageHeight - 12
      ? belowTop
      : Math.max(12, aboveTop)
  return { left, top }
}

export function BrowserPreview({
  title,
  url,
  placeLabel,
  canGoBack = false,
  canGoForward = false,
  loading = false,
  tabs,
  activeTabId,
  control = { mode: "idle" },
  downloads,
  picking = false,
  commentTarget,
  statusMessage,
  surface,
  thread,
  defaultThreadOpen,
  origin,
  onNavigate,
  onBack,
  onForward,
  onReload,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onTakeControl,
  onResumeAgent,
  onOpenDownload,
  onRemoveDownload,
  onClearDownloads,
  onTogglePick,
  onSubmitElementComment,
  onCancelElementComment,
  onCaptureScreenshot,
  onOpenExternal,
  onClose,
}: BrowserPreviewProps) {
  const titleId = useId()
  const [threadOpen, setThreadOpen] = useState(() =>
    initialThreadOpen(defaultThreadOpen),
  )
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [flashNonce, setFlashNonce] = useState(0)
  const [commentDraft, setCommentDraft] = useState({
    targetId: commentTarget?.id,
    value: "",
  })
  const [addressEdit, setAddressEdit] = useState<{
    readonly syncedUrl: string
    readonly value: string
    readonly editing: boolean
  }>({ syncedUrl: url, value: displayAddress(url), editing: false })
  const inputRef = useRef<HTMLInputElement | null>(null)

  const addressValue =
    addressEdit.editing && addressEdit.syncedUrl === url
      ? addressEdit.value
      : displayAddress(url)
  const commentText =
    commentTarget !== undefined && commentDraft.targetId === commentTarget.id
      ? commentDraft.value
      : ""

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
  const scrollThreadToBottom = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return
    requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
  }, [])
  const focusCommentInput = useCallback((element: HTMLInputElement | null) => {
    if (element === null) return
    requestAnimationFrame(() => element.focus())
  }, [])
  const close = () => {
    if (motion.current) motion.current.close(onClose)
    else onClose()
  }

  const handleAddressSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = addressValue.trim()
    setAddressEdit({
      syncedUrl: url,
      value: displayAddress(url),
      editing: false,
    })
    inputRef.current?.blur()
    if (trimmed.length > 0 && onNavigate !== undefined) {
      onNavigate(trimmed)
    }
  }

  const handleAddressKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setAddressEdit({
        syncedUrl: url,
        value: displayAddress(url),
        editing: false,
      })
      inputRef.current?.blur()
    }
  }

  const handleCaptureScreenshot = () => {
    if (onCaptureScreenshot === undefined) return
    setDownloadsOpen(false)
    setFlashNonce((count) => count + 1)
    onCaptureScreenshot()
    if (thread !== undefined && !threadOpen) setThreadOpen(true)
  }

  const handleCommentSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (commentTarget === undefined || onSubmitElementComment === undefined) {
      return
    }
    const trimmed = commentText.trim()
    if (trimmed.length === 0) return
    onSubmitElementComment(commentTarget, trimmed)
    setCommentDraft({ targetId: undefined, value: "" })
    if (thread !== undefined && !threadOpen) setThreadOpen(true)
  }

  const showThreadPane = thread !== undefined && threadOpen
  const agentDriving = control.mode === "agent"
  const userTakenOver = control.mode === "user-taken-over"
  const showTabs = tabs !== undefined && tabs.length > 1
  const hasBrowserTools =
    downloads !== undefined ||
    onTogglePick !== undefined ||
    onCaptureScreenshot !== undefined ||
    onOpenExternal !== undefined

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
      aria-labelledby={titleId}
      xstyle={[modalSurface.surface, p0.floatingCard, docStyles.dialog]}
    >
      <div
        {...stylex.props(docStyles.root, modalSurface.landing)}
        data-outer-browser-preview=""
        tabIndex={-1}
        data-autofocus=""
      >
        <div {...stylex.props(docStyles.documentPane)}>
          <h2 id={titleId} hidden>
            {title}
          </h2>
          <header {...stylex.props(s.header)}>
            <div {...stylex.props(s.navGroup)}>
              <IconButton
                icon="back"
                label="Back"
                round
                size="compact"
                disabled={!canGoBack || onBack === undefined}
                onPress={onBack}
              />
              <IconButton
                icon="chevron"
                label="Forward"
                round
                size="compact"
                disabled={!canGoForward || onForward === undefined}
                onPress={onForward}
              />
              <IconButton
                icon="refresh"
                label="Reload page"
                round
                size="compact"
                disabled={onReload === undefined}
                onPress={onReload}
              />
            </div>

            <form
              {...stylex.props(s.addressForm)}
              onSubmit={handleAddressSubmit}
            >
              <div {...stylex.props(s.addressBar)}>
                <span
                  aria-hidden="true"
                  {...stylex.props(
                    s.statusDot,
                    agentDriving && s.statusDotAgent,
                    loading && !agentDriving && s.statusDotMuted,
                  )}
                />
                <input
                  ref={inputRef}
                  type="text"
                  aria-label="Browser address"
                  value={addressValue}
                  readOnly={onNavigate === undefined}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onFocus={(event) => {
                    setDownloadsOpen(false)
                    setAddressEdit({
                      syncedUrl: url,
                      value: url,
                      editing: true,
                    })
                    event.currentTarget.select()
                  }}
                  onBlur={() =>
                    setAddressEdit({
                      syncedUrl: url,
                      value: displayAddress(url),
                      editing: false,
                    })
                  }
                  onChange={(event) =>
                    setAddressEdit({
                      syncedUrl: url,
                      value: event.currentTarget.value,
                      editing: true,
                    })
                  }
                  onKeyDown={handleAddressKeyDown}
                  {...stylex.props(s.addressInput)}
                />
                {placeLabel !== undefined ? (
                  <span {...stylex.props(s.placeBadge)}>{placeLabel}</span>
                ) : null}
              </div>
            </form>

            <div {...stylex.props(docStyles.actions)}>
              {hasBrowserTools ? (
                <div {...stylex.props(s.toolsBubble)}>
                  {downloads !== undefined ? (
                    <div {...stylex.props(s.popoverAnchor)}>
                      <IconButton
                        icon="download"
                        label="Downloads"
                        pressed={downloadsOpen}
                        round
                        size="compact"
                        onPress={() => setDownloadsOpen((open) => !open)}
                      />
                      {downloads.length > 0 ? (
                        <span
                          aria-hidden="true"
                          {...stylex.props(s.downloadBadge)}
                        />
                      ) : null}
                      {downloadsOpen ? (
                        <div
                          {...stylex.props(p0.floatingCard, s.downloadsPopover)}
                          role="dialog"
                          aria-label="Browser downloads"
                        >
                          <div {...stylex.props(s.downloadsHeader)}>
                            <span {...stylex.props(s.downloadsTitle)}>
                              Downloads
                            </span>
                            {downloads.length > 0 &&
                            onClearDownloads !== undefined ? (
                              <button
                                type="button"
                                onClick={onClearDownloads}
                                {...stylex.props(s.downloadsClear)}
                              >
                                Clear
                              </button>
                            ) : null}
                            <IconButton
                              icon="close"
                              label="Close downloads"
                              size="compact"
                              onPress={() => setDownloadsOpen(false)}
                            />
                          </div>
                          {downloads.length === 0 ? (
                            <p {...stylex.props(s.downloadsEmpty)}>
                              No downloads yet.
                            </p>
                          ) : (
                            <div {...stylex.props(s.downloadsList)}>
                              {downloads.map((item, idx) => (
                                <div
                                  key={item.id}
                                  {...stylex.props(
                                    s.downloadRow,
                                    idx === downloads.length - 1 &&
                                      s.downloadRowLast,
                                  )}
                                >
                                  <span
                                    aria-hidden="true"
                                    {...stylex.props(s.downloadIcon)}
                                  >
                                    <Icon
                                      name="file"
                                      size={16}
                                      tone="inherit"
                                    />
                                  </span>
                                  <div {...stylex.props(s.downloadText)}>
                                    <span {...stylex.props(s.downloadName)}>
                                      {item.name}
                                    </span>
                                    <span {...stylex.props(s.downloadSize)}>
                                      {item.sizeLabel}
                                    </span>
                                  </div>
                                  <div {...stylex.props(s.downloadActions)}>
                                    {onOpenDownload !== undefined ? (
                                      <IconButton
                                        icon="folder"
                                        label={`Reveal ${item.name}`}
                                        size="compact"
                                        onPress={() => onOpenDownload(item)}
                                      />
                                    ) : null}
                                    {onRemoveDownload !== undefined ? (
                                      <IconButton
                                        icon="close"
                                        label={`Remove ${item.name}`}
                                        size="compact"
                                        onPress={() =>
                                          onRemoveDownload(item.id)
                                        }
                                      />
                                    ) : null}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {onTogglePick !== undefined ? (
                    <IconButton
                      icon="inspect"
                      label={
                        picking
                          ? "Cancel element comment"
                          : "Comment on an element"
                      }
                      pressed={picking}
                      round
                      size="compact"
                      onPress={() => {
                        setDownloadsOpen(false)
                        onTogglePick()
                      }}
                    />
                  ) : null}

                  {onCaptureScreenshot !== undefined ? (
                    <IconButton
                      icon="camera"
                      label="Attach screenshot to message"
                      round
                      size="compact"
                      onPress={handleCaptureScreenshot}
                    />
                  ) : null}

                  {onOpenExternal !== undefined ? (
                    <IconButton
                      icon="external"
                      label="Open in external browser"
                      round
                      size="compact"
                      onPress={onOpenExternal}
                    />
                  ) : null}
                </div>
              ) : null}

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
                  label="Close browser"
                  native
                  size="compact"
                  onPress={close}
                />
              ) : null}
            </div>
          </header>

          {showTabs ? (
            <div
              {...stylex.props(s.tabStrip)}
              role="tablist"
              aria-label="Browser tabs"
            >
              {tabs.map((tab) => {
                const active = tab.id === activeTabId
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    onClick={() => onSelectTab?.(tab.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault()
                        onSelectTab?.(tab.id)
                      }
                    }}
                    {...stylex.props(s.tabPill, active && s.tabPillActive)}
                  >
                    <span
                      aria-hidden="true"
                      {...stylex.props(
                        s.statusDot,
                        tab.agentActive === true
                          ? s.statusDotAgent
                          : !active && s.statusDotMuted,
                      )}
                    />
                    <span {...stylex.props(s.tabTitle)}>{tab.title}</span>
                    {onCloseTab !== undefined && tabs.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`Close ${tab.title}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          onCloseTab(tab.id)
                        }}
                        {...stylex.props(s.tabClose)}
                      >
                        <Icon name="close" size={10} tone="inherit" />
                      </button>
                    ) : null}
                  </div>
                )
              })}
              {onNewTab !== undefined ? (
                <IconButton
                  icon="plus"
                  label="New tab"
                  size="compact"
                  round
                  onPress={onNewTab}
                />
              ) : null}
            </div>
          ) : null}

          <div
            {...stylex.props(
              docStyles.stageFrame,
              showThreadPane && docStyles.stageFrameWithThread,
              agentDriving && s.stageFrameAgent,
            )}
            onPointerDown={() => {
              if (downloadsOpen) setDownloadsOpen(false)
            }}
          >
            <div {...stylex.props(s.viewportStage)}>
              {statusMessage !== undefined ? (
                <p {...stylex.props(docStyles.status)} role="status">
                  {statusMessage}
                </p>
              ) : (
                <div {...stylex.props(s.surfaceHost)}>{surface}</div>
              )}

              {flashNonce > 0 ? (
                <div
                  key={flashNonce}
                  aria-hidden="true"
                  {...stylex.props(s.captureFlashOverlay)}
                />
              ) : null}

              {agentDriving ? (
                <div aria-hidden="true" {...stylex.props(s.agentRingOverlay)} />
              ) : null}

              {commentTarget !== undefined ? (
                <>
                  <div
                    aria-hidden="true"
                    {...stylex.props(s.pickedHighlight)}
                    style={{
                      left: commentTarget.rect.left,
                      top: commentTarget.rect.top,
                      width: commentTarget.rect.width,
                      height: commentTarget.rect.height,
                    }}
                  />
                  <form
                    onSubmit={handleCommentSubmit}
                    onPointerDown={(event) => event.stopPropagation()}
                    {...stylex.props(p0.glass, s.commentPopover)}
                    style={commentPopoverPosition(commentTarget)}
                    aria-label={`Comment on ${commentTarget.label}`}
                  >
                    <input
                      ref={focusCommentInput}
                      type="text"
                      aria-label="Element comment"
                      placeholder="Add a comment…"
                      value={commentText}
                      onChange={(event) =>
                        setCommentDraft({
                          targetId: commentTarget.id,
                          value: event.currentTarget.value,
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault()
                          event.stopPropagation()
                          onCancelElementComment?.()
                        }
                      }}
                      {...stylex.props(s.commentInput)}
                    />
                    <button
                      type="submit"
                      aria-label="Add comment"
                      disabled={commentText.trim().length === 0}
                      {...stylex.props(s.commentSubmit)}
                    >
                      <Icon name="send" size={16} tone="inherit" />
                    </button>
                  </form>
                </>
              ) : null}

              {agentDriving ? (
                <div
                  {...stylex.props(p0.glass, s.controlBar)}
                  role="status"
                  aria-live="polite"
                >
                  <span {...stylex.props(s.controlLabel)}>
                    <span
                      aria-hidden="true"
                      {...stylex.props(s.statusDot, s.statusDotAgent)}
                    />
                    {control.status ?? "Agent is using this browser"}
                  </span>
                  {onTakeControl !== undefined ? (
                    <button
                      type="button"
                      onClick={onTakeControl}
                      {...stylex.props(s.controlButton)}
                    >
                      Take control
                    </button>
                  ) : null}
                </div>
              ) : userTakenOver ? (
                <div
                  {...stylex.props(p0.glass, s.controlBar)}
                  role="status"
                  aria-live="polite"
                >
                  <span {...stylex.props(s.controlLabel)}>
                    <span aria-hidden="true" {...stylex.props(s.statusDot)} />
                    {control.status ?? "You're in control"}
                  </span>
                  {onResumeAgent !== undefined ? (
                    <button
                      type="button"
                      onClick={onResumeAgent}
                      {...stylex.props(
                        s.controlButton,
                        s.controlButtonSecondary,
                      )}
                    >
                      Resume agent
                    </button>
                  ) : null}
                </div>
              ) : picking && commentTarget === undefined ? (
                <div
                  {...stylex.props(p0.glass, s.controlBar)}
                  role="status"
                  aria-live="polite"
                >
                  <span {...stylex.props(s.controlLabel)}>
                    Click any element to add a comment
                  </span>
                  {onTogglePick !== undefined ? (
                    <button
                      type="button"
                      onClick={onTogglePick}
                      {...stylex.props(
                        s.controlButton,
                        s.controlButtonSecondary,
                      )}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {thread !== undefined ? (
          <div
            {...stylex.props(
              docStyles.threadTrack,
              !showThreadPane && docStyles.threadTrackCollapsed,
            )}
            aria-hidden={!showThreadPane || undefined}
            inert={!showThreadPane || undefined}
          >
            <div {...stylex.props(docStyles.threadShell)}>
              <aside
                aria-label={`${thread.title} thread`}
                {...stylex.props(p0.floatingCard, docStyles.threadPane)}
              >
                <header {...stylex.props(docStyles.threadHeader)}>
                  <span {...stylex.props(docStyles.threadTitle)}>
                    {thread.title}
                  </span>
                  <div {...stylex.props(docStyles.actions)}>
                    {thread.actions}
                    <IconButton
                      icon="close"
                      label="Close browser"
                      native
                      size="compact"
                      onPress={close}
                    />
                  </div>
                </header>
                <div
                  ref={scrollThreadToBottom}
                  {...stylex.props(docStyles.threadBody)}
                >
                  {thread.content}
                </div>
                {thread.composer !== undefined ? (
                  <div {...stylex.props(docStyles.threadComposer)}>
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
