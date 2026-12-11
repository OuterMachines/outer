import {
  easeConversationToBottom as easeToBottom,
  stopConversationScroll as stopEasing,
  observeConversationGrowth,
  observeReceivedMessages,
  prefersReducedMotion,
} from "#components/space-thread-pane/conversation-motion"
import { ConversationScrollerContext } from "#components/space-thread-pane/conversation-scroller-context"
import {
  MessageSelectionQuoteMenu,
  type MessageSelectionQuote,
} from "#components/space-thread-pane/message-selection-quote"
import {
  SpaceReplyLayer,
  type SpaceReplyThread,
} from "#components/space-thread-pane/space-reply-layer"
import {
  SpaceCallButton,
  type SpaceCallState,
} from "#components/space-thread-pane/space-call-button"
import { styles as s0 } from "#components/space-thread-pane/space-thread-pane.stylex"
import { followIndicatorMotion } from "#internal/indicator-motion"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { styles as m0 } from "#components/popup-menu/popup-menu.stylex"
import { styles as menu } from "#internal/presentation/menu.stylex"
import {
  TaskGroupStatusMark,
  TaskWaitList,
  taskGroupDetail,
  type TaskBubbleStatus,
} from "#components/task-bubble/task-bubble"
import { usePopover } from "@astryxdesign/core/Popover"
import { flushSync } from "react-dom"
import * as stylex from "@stylexjs/stylex"
import { CollapseTransition } from "#components/collapse-transition/collapse-transition"
import {
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from "react"
import { FileDropContext } from "#components/composer/file-drop-context"
import { openWorkspaceDrawer } from "#components/workspace-layout/workspace-layout"
import { MessageSendAnimationProvider } from "#components/composer/message-send-animation"
import { Button } from "#components/button/button"
import { IconButton } from "#components/icon-button/icon-button"
import { Icon } from "#components/icon/icon"
import { RunningIcon } from "#icons/running/running"
import type { UiIconName } from "#icons/types"
import {
  accentThemeProperties,
  scopedAccentThemeProperties,
} from "#internal/theme-bridge"
import { Tooltip } from "@astryxdesign/core/Tooltip"

// Within this of the bottom the reader counts as there: the jump control
// stays hidden and history dropped. Wide enough that a row sliding in, or a
// small drift, never counts as leaving.
const NEAR_BOTTOM_PX = 160
// Scrolling down into the at-bottom zone pulls the reader the rest of the
// way and starts following, so counting as at the bottom and being pinned
// there are the same thing.
const PULL_TO_BOTTOM_PX = NEAR_BOTTOM_PX
// Far enough from the top that history revealed on reaching it lands before
// the reader runs out of rows.
const NEAR_START_PX = 600
const SCROLL_SETTLE_MS = 150
const FLANK_EDGE = 16
const FLANK_GAP = 8

function useMeasuredWidth() {
  const [width, setWidth] = useState(0)
  const observe = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return undefined
    setWidth(element.offsetWidth)
    if (typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(() => setWidth(element.offsetWidth))
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])
  return [width, observe] as const
}

const flankInset = (width: number) =>
  width > 0 ? FLANK_EDGE + width + FLANK_GAP : FLANK_EDGE

export function SpaceThreadPane({
  label,
  accentColor,
  typingLabel,
  realtimeVoiceEnabled = false,
  call,
  callAvatar,
  callLevels,
  callPending,
  callError,
  onCallOperation,
  onCallPress,
  spaceDocument,
  header,
  leading,
  actions,
  composer,
  composerAccessory,
  children,
  panel,
  overlay,
  thread,
  onFilesDrop,
  fileDropLabel = "Drop files to attach",
  jumpToLatestLabel = "Jump to latest",
  loadingHistory = false,
  onReachStart,
  onJumpToLatest,
  onAtBottomChange,
  onScrollingChange,
  followSignal,
  repeatArrivals = false,
  quoteSelectionLabel = "Quote",
  onQuoteSelection,
}: {
  readonly label: string
  readonly typingLabel?: string
  readonly realtimeVoiceEnabled?: boolean
  readonly call?: SpaceCallState
  readonly callAvatar?: string
  readonly callLevels?: () => ReadonlyArray<number>
  readonly callPending?: boolean
  readonly callError?: string
  readonly onCallOperation?: (
    operation: "start" | "toggle-mute" | "hang-up",
  ) => void
  readonly onCallPress?: () => void
  readonly spaceDocument?: SpaceDocumentToggle
  readonly header: ReactNode
  readonly leading?: ReactNode
  readonly actions?: ReactNode
  readonly composer: ReactNode
  readonly composerAccessory?: ReactNode
  readonly children: ReactNode
  readonly panel?: ReactNode
  readonly accentColor?: string
  /** Region-wide chrome above everything else, such as a lightbox. */
  readonly thread?: SpaceReplyThread
  readonly overlay?: ReactNode
  readonly onFilesDrop?: (files: ReadonlyArray<File>) => void
  readonly fileDropLabel?: string
  readonly jumpToLatestLabel?: string
  readonly loadingHistory?: boolean
  /** The reader has scrolled up to the oldest rows on show. */
  readonly onReachStart?: () => void
  /** The reader pressed the jump control back to the latest row. */
  readonly onJumpToLatest?: () => void
  /** The reader arrived at, or left, the bottom of the transcript. */
  readonly onAtBottomChange?: (atBottom: boolean) => void
  readonly onScrollingChange?: (scrolling: boolean) => void
  /**
   * Each new value starts following: the pane eases to the bottom now and
   * keeps easing to the new bottom as the transcript grows, until the reader
   * scrolls, wheels, or keys away. Sending a turn is the usual trigger.
   */
  readonly followSignal?: number | undefined
  readonly repeatArrivals?: boolean | undefined
  readonly quoteSelectionLabel?: string
  readonly onQuoteSelection?: (quote: MessageSelectionQuote) => void
}) {
  const [callView, setCallView] = useState<{
    readonly shown?: SpaceCallState
    readonly leaving?: SpaceCallState
    readonly ended: number
  }>({ shown: call, ended: 0 })
  if (callView.shown !== call)
    setCallView(
      call === undefined && callView.shown !== undefined
        ? { leaving: callView.shown, ended: callView.ended + 1 }
        : {
            shown: call,
            leaving: call === undefined ? callView.leaving : undefined,
            ended: callView.ended,
          },
    )
  const endedCalls = callView.ended
  const fadeOutCallCard = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined
      const settle = () =>
        setCallView((view) =>
          view.ended === endedCalls ? { ...view, leaving: undefined } : view,
        )
      if (prefersReducedMotion()) {
        settle()
        return undefined
      }
      const animation = element.animate(
        [
          { opacity: 1, clipPath: CALL_BAR_OPEN },
          { opacity: 1, clipPath: CALL_BAR_FOLDED, offset: 0.7 },
          { opacity: 0, clipPath: CALL_BAR_FOLDED },
        ],
        {
          duration: CALL_BAR_CLOSE_MS,
          easing: "cubic-bezier(0.4, 0, 1, 1)",
          fill: "forwards",
        },
      )
      animation.onfinish = settle
      return () => animation.cancel()
    },
    [endedCalls],
  )
  const leavingCall = call === undefined ? callView.leaving : undefined
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const documentOpen = spaceDocument?.open === true
  const popoutOpen = documentOpen && spaceDocument?.popout?.open === true
  const [atBottom, setAtBottom] = useState(true)
  const nearStart = useRef(false)
  const lastScrollTop = useRef(0)
  const [following, setFollowing] = useState(true)
  const [followedSignal, setFollowedSignal] = useState(followSignal)
  if (followSignal !== followedSignal) {
    setFollowedSignal(followSignal)
    setFollowing(true)
  }
  // The ease runs frame by frame toward wherever the bottom is at that
  // frame, so a row landing mid-way is simply more distance to cover. A
  // smooth scrollTo would fix its destination when it started and stop one
  // row short. The loop reads its permission from the DOM: it ends the frame
  // after following stops, and only one loop runs per scroller.
  const jumpToLatest = () => {
    onJumpToLatest?.()
    setFollowing(true)
    if (scroller !== null) easeToBottom(scroller)
  }
  // Mounts once per follow signal while following, after that render has
  // committed, so the ease starts from wherever the reader was; a repeated
  // signal keeps the mounted marker and starts nothing anew.
  const followOnMount = useCallback(
    (marker: HTMLElement | null) => {
      if (marker !== null && scroller !== null) easeToBottom(scroller)
    },
    [scroller],
  )
  // While following, a row landing while the pane sits at the bottom would
  // shift the view in one step; observed before paint, the view is first
  // stepped back by exactly the growth and then eased down to the new row.
  // Growth while an ease is under way is simply more distance to cover.
  const observeReading = useCallback(
    (reading: HTMLDivElement | null) => {
      if (reading === null || scroller === null) return undefined
      const stopArrivals = observeReceivedMessages(reading, { repeatArrivals })
      const stopGrowth = observeConversationGrowth(
        reading,
        scroller,
        () =>
          scroller.dataset.outerFollowing !== undefined ||
          scroller.scrollTop === 0 ||
          scroller.dataset.outerEasing !== undefined,
      )
      return () => {
        if (scrollSettle.current !== undefined) {
          clearTimeout(scrollSettle.current)
          scrollSettle.current = undefined
        }
        delete scroller.dataset.outerScrolling
        stopArrivals()
        stopGrowth()
        stopEasing(scroller)
      }
    },
    [scroller, repeatArrivals],
  )
  // Reader-driven movement away from the bottom ends the follow and any
  // ease under way; the pane's own eases arrive as scroll events only, which
  // never count, and moving toward the bottom is welcome.
  const stopFollowing = () => {
    if (scroller !== null) stopEasing(scroller)
    if (following) setFollowing(false)
  }
  const scrollSettle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const noteScrolling = (element: HTMLDivElement) => {
    const first = scrollSettle.current === undefined
    if (first) {
      element.dataset.outerScrolling = ""
      onScrollingChange?.(true)
    } else {
      clearTimeout(scrollSettle.current)
    }
    scrollSettle.current = setTimeout(() => {
      scrollSettle.current = undefined
      delete element.dataset.outerScrolling
      onScrollingChange?.(false)
      requestAnimationFrame(() => {
        if (
          nearStart.current &&
          element.scrollHeight - element.clientHeight + element.scrollTop >
            NEAR_START_PX
        ) {
          nearStart.current = false
        }
      })
    }, SCROLL_SETTLE_MS)
  }
  const observeHistoryLoading = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null || !loadingHistory) return undefined
      return () => {
        nearStart.current = false
      }
    },
    [loadingHistory],
  )
  // The transcript's bottom inset follows the composer stack's real height,
  // so attachments and long drafts push the last message up instead of
  // covering it.
  const [leadingWidth, observeLeading] = useMeasuredWidth()
  const [actionsWidth, observeActions] = useMeasuredWidth()
  const flanksHeader =
    (leading !== undefined || actions !== undefined) && thread === undefined
  const [composerHeight, setComposerHeight] = useState(0)
  const composerElement = useRef<HTMLDivElement | null>(null)
  const observeComposer = useCallback((element: HTMLDivElement | null) => {
    composerElement.current = element
    if (element === null) return undefined
    setComposerHeight(element.offsetHeight)
    if (typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(() => {
      let committedHeight: number
      do {
        committedHeight = element.offsetHeight
        flushSync(() => setComposerHeight(committedHeight))
      } while (element.offsetHeight !== committedHeight)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [])
  const [fileDragging, setFileDragging] = useState(false)
  const acceptsFiles = (event: ReactDragEvent<HTMLDivElement>) =>
    onFilesDrop !== undefined &&
    Array.from(event.dataTransfer.types).includes("Files")
  const handleFileDrag = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!acceptsFiles(event)) return
    event.preventDefault()
    if (overlay === undefined) setFileDragging(true)
  }
  const handleFileDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const relatedTarget = event.relatedTarget
    if (
      relatedTarget instanceof Node &&
      event.currentTarget.contains(relatedTarget)
    ) {
      return
    }
    setFileDragging(false)
  }
  const focusPromptNextFrame = () =>
    requestAnimationFrame(() =>
      composerElement.current
        ?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)")
        ?.focus({ preventScroll: true }),
    )
  const handleFileDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!acceptsFiles(event)) return
    event.preventDefault()
    setFileDragging(false)
    const files = Array.from(event.dataTransfer.files)
    if (
      files.length > 0 &&
      onFilesDrop !== undefined &&
      overlay === undefined
    ) {
      onFilesDrop(files)
      focusPromptNextFrame()
    }
  }

  const keepFilesInPanel = (
    event: ReactDragEvent<HTMLDivElement> | ReactClipboardEvent<HTMLDivElement>,
  ) => {
    event.stopPropagation()
    if ("dataTransfer" in event && event.dataTransfer.types.includes("Files"))
      event.preventDefault()
  }

  const handleFilePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(event.clipboardData.files)
    if (
      files.length === 0 ||
      onFilesDrop === undefined ||
      overlay !== undefined
    ) {
      return
    }
    event.preventDefault()
    onFilesDrop(files)
    focusPromptNextFrame()
  }

  const paneProps = stylex.props(s0.pane)
  return (
    <MessageSendAnimationProvider>
      <div
        {...paneProps}
        style={
          accentColor === undefined
            ? paneProps.style
            : {
                ...paneProps.style,
                ...scopedAccentThemeProperties(accentColor),
              }
        }
        aria-label={label}
        role="region"
        onDragEnter={handleFileDrag}
        onDragOver={handleFileDrag}
        onDragLeave={handleFileDragLeave}
        onDrop={handleFileDrop}
      >
        <div {...stylex.props(s0.column)}>
          <div
            {...stylex.props(
              s0.scroll,
              composerHeight > 0 &&
                !popoutOpen &&
                s0.scrollInset(composerHeight + 46),
              documentOpen && !popoutOpen && s0.scrollAway,
              popoutOpen && s0.scrollPopout,
              popoutOpen && s0.popoutAround(composerHeight),
            )}
            ref={setScroller}
            inert={
              thread !== undefined || (documentOpen && !popoutOpen) || undefined
            }
            aria-hidden={
              thread !== undefined || (documentOpen && !popoutOpen) || undefined
            }
            tabIndex={0}
            aria-label={`${label} transcript`}
            data-outer-following={following ? "" : undefined}
            onWheel={(event) => {
              if (event.deltaY < 0) stopFollowing()
            }}
            onTouchMove={stopFollowing}
            onPointerDown={stopFollowing}
            onKeyDown={(event) => {
              if (
                event.key === "ArrowUp" ||
                event.key === "PageUp" ||
                event.key === "Home"
              ) {
                stopFollowing()
              }
            }}
            onScroll={(event) => {
              const target = event.currentTarget
              noteScrolling(target)
              // In a column-reverse scroller the bottom is scrollTop 0 and
              // scrolling up drives it negative.
              const { scrollTop, scrollHeight, clientHeight } = target
              const nowAtBottom = -scrollTop <= NEAR_BOTTOM_PX
              if (nowAtBottom !== atBottom) {
                setAtBottom(nowAtBottom)
                onAtBottomChange?.(nowAtBottom)
              }
              // Only a move toward the bottom pulls; appends drive scrollTop
              // away from it, and scrolling up must be free to leave.
              const towardBottom = scrollTop > lastScrollTop.current
              lastScrollTop.current = scrollTop
              if (
                towardBottom &&
                scrollTop !== 0 &&
                -scrollTop <= PULL_TO_BOTTOM_PX
              ) {
                // Pulled the rest of the way, and following from here on.
                setFollowing(true)
                easeToBottom(target)
              }
              // Reported once per approach: revealing history moves the top
              // away again, and loading completion re-arms nearStart.
              const near =
                scrollHeight - clientHeight + scrollTop <= NEAR_START_PX
              if (near && !nearStart.current) {
                nearStart.current = true
                onReachStart?.()
              } else if (!near && nearStart.current) {
                nearStart.current = false
              }
            }}
          >
            <div
              {...stylex.props(
                s0.reading,
                s0.conversationWidth,
                stylex.defaultMarker(),
              )}
              ref={observeReading}
            >
              <ConversationScrollerContext value={scroller}>
                {children}
              </ConversationScrollerContext>
              {typingLabel ? (
                <SpaceTypingIndicator label={typingLabel} />
              ) : null}
            </div>
            {following && followSignal !== undefined ? (
              <span
                key={followSignal}
                ref={followOnMount}
                aria-hidden="true"
                data-outer-follow-signal={followSignal}
              />
            ) : null}
          </div>
          {onQuoteSelection === undefined ||
          thread !== undefined ||
          (documentOpen && !popoutOpen) ? null : (
            <MessageSelectionQuoteMenu
              scroller={scroller}
              label={quoteSelectionLabel}
              onQuote={onQuoteSelection}
            />
          )}
          <div
            {...stylex.props(
              s0.header,
              leading === undefined && s0.drawerFlankedHeader,
              (leading !== undefined || actions !== undefined) &&
                s0.flankedHeader,
              flanksHeader &&
                s0.flankInsets(
                  flankInset(leadingWidth),
                  flankInset(actionsWidth),
                ),
              thread !== undefined && s0.replyHeader,
              realtimeVoiceEnabled &&
                call !== undefined &&
                thread === undefined &&
                s0.headerUnderCall,
            )}
          >
            {flanksHeader ? (
              <>
                <span
                  aria-hidden="true"
                  {...stylex.props(
                    s0.headerLean(
                      Math.max(
                        0,
                        flankInset(actionsWidth) - flankInset(leadingWidth),
                      ),
                    ),
                  )}
                />
                <span aria-hidden="true" {...stylex.props(s0.headerSpace)} />
                <div {...stylex.props(s0.headerTitle)}>{header}</div>
                <span aria-hidden="true" {...stylex.props(s0.headerSpace)} />
                <span
                  aria-hidden="true"
                  {...stylex.props(
                    s0.headerLean(
                      Math.max(
                        0,
                        flankInset(leadingWidth) - flankInset(actionsWidth),
                      ),
                    ),
                  )}
                />
              </>
            ) : (
              header
            )}
          </div>
          {realtimeVoiceEnabled &&
          (call !== undefined || leavingCall !== undefined) ? (
            <div {...stylex.props(s0.callBarSlot)}>
              {realtimeVoiceEnabled && call !== undefined ? (
                <div
                  key="call"
                  ref={fadeInCallCard}
                  {...stylex.props(s0.callCardSlot)}
                >
                  <SpaceCallButton
                    name={label}
                    avatar={callAvatar}
                    call={call}
                    pending={callPending}
                    error={callError}
                    readLevels={callLevels}
                    onOperation={onCallOperation}
                    onPress={onCallPress}
                  />
                </div>
              ) : null}
              {realtimeVoiceEnabled && leavingCall !== undefined ? (
                <div
                  key={`left-${endedCalls}`}
                  ref={fadeOutCallCard}
                  inert
                  aria-hidden="true"
                  {...stylex.props(s0.callCardSlot, s0.leavingCallCard)}
                >
                  <SpaceCallButton
                    name={label}
                    avatar={callAvatar}
                    call={leavingCall}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {leading !== undefined ? (
            <div ref={observeLeading} {...stylex.props(s0.headerLeading)}>
              {leading}
            </div>
          ) : (
            <div
              ref={observeLeading}
              {...stylex.props(s0.headerLeading, s0.drawerLeading)}
              data-outer-workspace-drawer-trigger="true"
            >
              <div {...stylex.props(p0.glass, s0.pill)} role="group">
                <button
                  {...stylex.props(s0.callButton)}
                  type="button"
                  aria-label="Open sidebar"
                  onClick={(event) => openWorkspaceDrawer(event.currentTarget)}
                >
                  <Icon name="sidebar" size={20} tone="inherit" />
                </button>
              </div>
            </div>
          )}
          {documentOpen && spaceDocument !== undefined ? (
            <div
              {...stylex.props(
                s0.documentScroll,
                composerHeight > 0 && s0.documentInset(composerHeight + 46),
              )}
              inert={thread !== undefined || undefined}
              aria-hidden={thread !== undefined || undefined}
            >
              {spaceDocument.view}
            </div>
          ) : null}
          {popoutOpen && spaceDocument?.popout !== undefined ? (
            <div
              {...stylex.props(s0.popoutBar, s0.popoutBarAt(composerHeight))}
            >
              <span {...stylex.props(p0.glass, s0.pill, s0.popoutActions)}>
                <IconButton
                  icon="arrow-right"
                  label="Open the conversation"
                  round
                  onPress={spaceDocument.popout.onExpand}
                />
                <IconButton
                  icon="close"
                  label="Close the conversation"
                  round
                  onPress={spaceDocument.popout.onClose}
                />
              </span>
            </div>
          ) : null}
          {spaceDocument !== undefined || actions !== undefined ? (
            <div ref={observeActions} {...stylex.props(s0.headerActions)}>
              {spaceDocument === undefined ? null : (
                <div {...stylex.props(p0.glass, s0.pill)} role="group">
                  <SpaceDocumentButton toggle={spaceDocument} />
                  {spaceDocument.open && spaceDocument.sidebar !== undefined ? (
                    <>
                      <span
                        aria-hidden="true"
                        {...stylex.props(s0.pillDivider)}
                      />
                      <SpaceDocumentSidebarButton
                        sidebar={spaceDocument.sidebar}
                      />
                    </>
                  ) : null}
                </div>
              )}
              {actions}
            </div>
          ) : null}
          {loadingHistory ? <span ref={observeHistoryLoading} hidden /> : null}
          <div
            {...stylex.props(
              s0.jump,
              composerHeight > 0 && s0.jumpInset(composerHeight + 24),
              (atBottom || following || thread !== undefined || documentOpen) &&
                s0.jumpHidden,
            )}
            aria-hidden={atBottom || following ? true : undefined}
            data-outer-jump-to-latest={
              atBottom || following ? "hidden" : "shown"
            }
          >
            <IconButton
              icon="arrow-down"
              label={jumpToLatestLabel}
              round
              material
              onPress={jumpToLatest}
            />
          </div>
          {thread === undefined ? null : (
            <SpaceReplyLayer
              key={thread.id}
              thread={thread}
              source={scroller}
              composerHeight={composerHeight}
            />
          )}
          <div
            {...stylex.props(
              s0.composer,
              s0.conversationWidth,
              thread !== undefined && s0.replyComposer,
            )}
            ref={observeComposer}
            onPaste={handleFilePaste}
          >
            {documentOpen &&
            !popoutOpen &&
            thread === undefined &&
            spaceDocument !== undefined ? (
              <button
                {...stylex.props(
                  p0.button,
                  p0.glass,
                  p0.glassPressable,
                  s0.composerPill,
                )}
                type="button"
                onClick={spaceDocument.onToggle}
              >
                <SpaceComposerPillMark>
                  <Icon name="back" size={14} tone="inherit" />
                </SpaceComposerPillMark>
                Back to conversation
              </button>
            ) : thread === undefined ? (
              composerAccessory
            ) : null}
            <FileDropContext
              value={
                fileDragging && overlay === undefined
                  ? fileDropLabel
                  : undefined
              }
            >
              {composer}
            </FileDropContext>
          </div>
        </div>
        <CollapseTransition>
          {panel === undefined ? undefined : (
            <div
              {...stylex.props(s0.panel)}
              onDragEnter={keepFilesInPanel}
              onDragOver={keepFilesInPanel}
              onDragLeave={keepFilesInPanel}
              onDrop={keepFilesInPanel}
              onPaste={keepFilesInPanel}
            >
              {panel}
            </div>
          )}
        </CollapseTransition>
        {overlay === undefined ? null : overlay}
      </div>
    </MessageSendAnimationProvider>
  )
}

export type SpaceDocumentSidebarToggle = {
  readonly open: boolean
  readonly onToggle: () => void
  readonly openLabel?: string
  readonly closeLabel?: string
}

export type SpaceDocumentToggle = {
  readonly open: boolean
  readonly onToggle: () => void
  readonly attention?: boolean
  readonly view: ReactNode
  readonly sidebar?: SpaceDocumentSidebarToggle
  readonly popout?: {
    readonly open: boolean
    readonly onClose: () => void
    readonly onExpand: () => void
  }
}

function SpaceDocumentSidebarButton({
  sidebar,
}: {
  readonly sidebar: SpaceDocumentSidebarToggle
}) {
  const label = sidebar.open
    ? (sidebar.closeLabel ?? "Hide Documents chat")
    : (sidebar.openLabel ?? "Open Documents chat")
  return (
    <Tooltip content={label}>
      <button
        {...stylex.props(s0.callButton, sidebar.open && s0.pillButtonPressed)}
        type="button"
        aria-label={label}
        aria-pressed={sidebar.open}
        onClick={sidebar.onToggle}
      >
        <Icon name="sidebar" size={20} tone="inherit" />
      </button>
    </Tooltip>
  )
}

function SpaceDocumentButton({
  toggle,
}: {
  readonly toggle: SpaceDocumentToggle
}) {
  const label = toggle.open ? "Back to the conversation" : "Open the document"
  return (
    <Tooltip content={label}>
      <button
        {...stylex.props(
          s0.callButton,
          toggle.open && s0.pillButtonPressed,
          toggle.attention === true && !toggle.open && s0.pillAttention,
        )}
        type="button"
        aria-label={label}
        aria-pressed={toggle.open}
        onClick={toggle.onToggle}
      >
        <Icon name="file" size={20} tone="inherit" />
      </button>
    </Tooltip>
  )
}

export type SpaceHeaderPillButton = {
  readonly icon: UiIconName
  readonly label: string
  readonly onPress: () => void
  readonly disabled?: boolean
  readonly pending?: boolean
  readonly selected?: { readonly color?: string | undefined }
  readonly confirm?: SpaceHeaderPillConfirm
}

export type SpaceHeaderPillConfirm = {
  readonly title: string
  readonly detail: string
  readonly action: string
  readonly dismiss: string
}

function pillButtonProps(button: SpaceHeaderPillButton) {
  const props = stylex.props(
    s0.callButton,
    button.disabled === true && s0.pillButtonDisabled,
    button.pending === true && s0.pillButtonPending,
    button.selected !== undefined && s0.pillButtonSelected,
  )
  const color = button.selected?.color
  return color === undefined
    ? props
    : { ...props, style: { ...props.style, ...accentThemeProperties(color) } }
}

function SpaceHeaderPillGlyph({
  button,
}: {
  readonly button: SpaceHeaderPillButton
}) {
  return button.pending === true ? (
    <RunningIcon size={20} tone="inherit" />
  ) : (
    <Icon name={button.icon} size={20} tone="inherit" />
  )
}

function SpaceHeaderPillConfirmButton({
  button,
  confirm,
}: {
  readonly button: SpaceHeaderPillButton
  readonly confirm: SpaceHeaderPillConfirm
}) {
  const popover = usePopover({
    dialogLabel: confirm.title,
    isModal: false,
    hasCloseButton: false,
    hasSurface: false,
    xstyle: [menu.surface, m0.popover, s0.confirmPopover],
  })
  return (
    <>
      <Tooltip content={button.label}>
        <button
          ref={popover.triggerRef}
          {...pillButtonProps(button)}
          type="button"
          aria-label={button.label}
          aria-busy={button.pending === true || undefined}
          aria-haspopup="dialog"
          aria-expanded={popover.isOpen}
          aria-controls={popover.id}
          disabled={button.disabled === true || button.pending === true}
          onClick={popover.toggle}
        >
          <SpaceHeaderPillGlyph button={button} />
        </button>
      </Tooltip>
      {popover.render(
        <div {...stylex.props(s0.confirm)}>
          <div {...stylex.props(s0.confirmText)}>
            <span {...stylex.props(s0.confirmTitle)}>{confirm.title}</span>
            <span {...stylex.props(s0.confirmDetail)}>{confirm.detail}</span>
          </div>
          <div {...stylex.props(s0.confirmActions)}>
            <Button variant="ghost" onPress={popover.hide}>
              {confirm.dismiss}
            </Button>
            <Button
              variant="solid"
              tone="critical"
              onPress={() => {
                popover.hide()
                button.onPress()
              }}
            >
              {confirm.action}
            </Button>
          </div>
        </div>,
        { placement: "below", alignment: "end", offset: 8 },
      )}
    </>
  )
}

export function SpaceHeaderPill({
  buttons,
}: {
  readonly buttons: ReadonlyArray<SpaceHeaderPillButton>
}) {
  return (
    <div {...stylex.props(p0.glass, s0.pill)} role="group">
      {buttons.map((button) =>
        button.confirm === undefined ? (
          <Tooltip key={button.label} content={button.label}>
            <button
              {...pillButtonProps(button)}
              type="button"
              aria-label={button.label}
              aria-busy={button.pending === true || undefined}
              aria-pressed={button.selected === undefined ? undefined : true}
              disabled={
                button.disabled === true ||
                button.pending === true ||
                button.selected !== undefined
              }
              onClick={button.onPress}
            >
              <SpaceHeaderPillGlyph button={button} />
            </button>
          </Tooltip>
        ) : (
          <SpaceHeaderPillConfirmButton
            key={button.label}
            button={button}
            confirm={button.confirm}
          />
        ),
      )}
    </div>
  )
}

export type SpaceChildTask = {
  readonly id: string
  readonly title: string
  readonly status: TaskBubbleStatus
  readonly statusLabel: string
}

function SpaceComposerPillMark({ children }: { readonly children: ReactNode }) {
  return (
    <span aria-hidden="true" {...stylex.props(s0.composerPillMark)}>
      {children}
    </span>
  )
}

function SpaceComposerPopoverPill({
  dialogLabel,
  mark,
  label,
  detail,
  popoverStyle,
  children,
}: {
  readonly dialogLabel: string
  readonly mark: ReactNode
  readonly label: string
  readonly detail?: string
  readonly popoverStyle: stylex.StyleXStyles
  readonly children: (hide: () => void) => ReactNode
}) {
  const popover = usePopover({
    dialogLabel,
    isModal: false,
    hasCloseButton: false,
    hasSurface: false,
    xstyle: [menu.surface, m0.popover, popoverStyle],
  })
  return (
    <>
      <button
        ref={popover.triggerRef}
        {...stylex.props(
          p0.button,
          p0.glass,
          p0.glassPressable,
          s0.composerPill,
          popover.isOpen && p0.glassOpen,
        )}
        type="button"
        aria-label={detail === undefined ? undefined : `${label}, ${detail}`}
        aria-haspopup="dialog"
        aria-expanded={popover.isOpen}
        aria-controls={popover.id}
        onClick={popover.toggle}
      >
        <SpaceComposerPillMark>{mark}</SpaceComposerPillMark>
        {label}
        {detail === undefined ? null : (
          <span {...stylex.props(s0.composerPillDetail)}>{detail}</span>
        )}
      </button>
      {popover.render(children(popover.hide), {
        placement: "above",
        alignment: "start",
        offset: 8,
      })}
    </>
  )
}

export function SpaceComposerPills({
  children,
}: {
  readonly children: ReactNode
}) {
  return <div {...stylex.props(s0.composerPills)}>{children}</div>
}

export function SpaceChildTasksButton({
  parent,
  tasks,
  onSelect,
}: {
  readonly parent: string
  readonly tasks: ReadonlyArray<SpaceChildTask>
  readonly onSelect: (task: SpaceChildTask) => void
}) {
  if (tasks.length === 0) return null
  const statuses = tasks.map((task) => task.status)
  return (
    <SpaceComposerPopoverPill
      dialogLabel={`Tasks of ${parent}`}
      mark={<TaskGroupStatusMark statuses={statuses} />}
      label={tasks.length === 1 ? "1 task" : `${tasks.length} tasks`}
      detail={taskGroupDetail(statuses)}
      popoverStyle={s0.childTasksPopover}
    >
      {(hide) => (
        <TaskWaitList
          waits={tasks.map((task) => ({
            id: task.id,
            title: task.title,
            state: task.statusLabel,
            status: task.status,
            onOpen: () => onSelect(task),
          }))}
          onOpened={() => flushSync(hide)}
        />
      )}
    </SpaceComposerPopoverPill>
  )
}

export function SpaceTaskDetailsButton({
  parent,
  children,
}: {
  readonly parent: string
  readonly children: ReactNode
}) {
  return (
    <SpaceComposerPopoverPill
      dialogLabel={`Details of ${parent}`}
      mark={<Icon name="clock" size={14} tone="inherit" />}
      label="Details"
      popoverStyle={s0.taskDetailsPopover}
    >
      {() => <div {...stylex.props(s0.taskDetails)}>{children}</div>}
    </SpaceComposerPopoverPill>
  )
}

const CALL_BAR_OPEN_MS = 360
const CALL_BAR_CLOSE_MS = 240
const CALL_BAR_OPEN = "inset(0 0 0 0 round 999px)"
const CALL_BAR_FOLDED =
  "inset(0 calc(50% - 24px) 0 calc(50% - 24px) round 999px)"

const fadeInCallCard = (element: HTMLDivElement | null) => {
  if (element === null || prefersReducedMotion()) return undefined
  const animation = element.animate(
    [
      { opacity: 0, clipPath: CALL_BAR_FOLDED, transform: "scale(0.9)" },
      {
        opacity: 1,
        clipPath: CALL_BAR_FOLDED,
        transform: "scale(1)",
        offset: 0.25,
      },
      { opacity: 1, clipPath: CALL_BAR_OPEN, transform: "scale(1)" },
    ],
    { duration: CALL_BAR_OPEN_MS, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  )
  return () => animation.cancel()
}

const animateTypingIndicator = (element: HTMLDivElement | null) => {
  if (element === null) return undefined
  const stopFollowing = followIndicatorMotion(element)
  if (prefersReducedMotion()) return stopFollowing
  const animation = element.animate(
    [
      { opacity: 0, transform: "translateY(18px) scale(0.94)" },
      { opacity: 1, transform: "translateY(0) scale(1)" },
    ],
    { duration: 360, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
  )
  return () => {
    animation.cancel()
    stopFollowing?.()
  }
}

export function SpaceTypingIndicator({ label }: { readonly label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      ref={animateTypingIndicator}
      {...stylex.props(s0.typing)}
    >
      {[0, 1, 2, 3].map((index) => (
        <span
          key={index}
          aria-hidden="true"
          {...stylex.props(s0.typingBar, s0.typingDelay(index))}
        />
      ))}
    </div>
  )
}
