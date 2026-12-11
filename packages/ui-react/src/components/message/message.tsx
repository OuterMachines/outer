import { styles as s0 } from "#components/message/message.stylex"
import { styles as bubble } from "#internal/presentation/outgoing-bubble.stylex"
import { OutgoingBubbleContext } from "#internal/presentation/outgoing-bubble"
import { hasDarkMessageForeground } from "@outer/design-contract"
import * as stylex from "@stylexjs/stylex"
import { Effect } from "effect"
import { type ReactNode, use, useCallback, useRef, useState } from "react"
import { useMessageSendAnimation } from "#components/composer/message-send-animation"
import { ConversationScrollerContext } from "#components/space-thread-pane/conversation-scroller-context"
import { observeIntersection } from "#internal/observe-intersection"
import {
  animateSentArrival,
  prefersReducedMotion,
} from "#components/space-thread-pane/conversation-motion"
import {
  MessageReactions,
  type MessageReaction,
} from "#components/message/message-reactions"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { ProgressBar } from "#components/progress-bar/progress-bar"
import { Avatar } from "#components/avatar/avatar"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { Text } from "#components/text/text"
import { Markdown } from "#components/markdown/markdown"
import { MessageTime } from "#components/message/message-time"
import { MessageFold } from "#components/message/message-fold"
import { TaskRows, type TaskRowLink } from "#components/task-bubble/task-bubble"

export { foldedMessageBodyHeight } from "#components/message/message-fold"

export type MessageStateNote = {
  readonly tone: "critical" | "neutral"
  readonly text: string
}

// A deferred body renders once its row comes within this much of the
// viewport, so a fast scroll meets rendered rows rather than placeholders.
const NEAR_VIEWPORT_MARGIN = "1200px 0px"
const COPIED_CONFIRMATION = "1500 millis"
const TAPPED_CONTROL =
  "a, button, input, textarea, select, summary, label, [role='button'], [contenteditable='true']"

let hideTappedActions: (() => void) | undefined

function CopyMessageAction({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false)
  const expireCopied = useCallback(
    (button: HTMLButtonElement | null) => {
      if (button === null || !copied) return undefined
      const fiber = Effect.runFork(
        Effect.sleep(COPIED_CONFIRMATION).pipe(
          Effect.andThen(Effect.sync(() => setCopied(false))),
        ),
      )
      return () => fiber.interruptUnsafe()
    },
    [copied],
  )
  return (
    <Tooltip content={copied ? "Copied" : "Copy message"}>
      <button
        {...stylex.props(s0.messageAction)}
        ref={expireCopied}
        type="button"
        aria-label="Copy message"
        onClick={() => {
          Effect.runFork(
            Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
              Effect.andThen(Effect.sync(() => setCopied(true))),
              Effect.ignore,
            ),
          )
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={14} tone="inherit" />
      </button>
    </Tooltip>
  )
}

export function Message({
  messageId,
  target,
  spacing,
  sender,
  timestamp,
  sentAt,
  receipt,
  children,
  attachments,
  dockedFooter,
  rich = false,
  sendAnimationKey,
  reply,
  outgoing = false,
  bubbleColor,
  pending = false,
  deferBody = false,
  error,
  failure,
  sending,
  onReply,
  onReact,
  copyText,
  reactions = [],
  reactionColor,
  reactionPending = false,
  replyCount = 0,
  hasThread = false,
  onOpenReplies,
  forwarded,
  tasks = [],
  callSummary,
  author,
  inline = false,
  containsForm = false,
  containsMedia = false,
  eagerVisible = false,
  estimatedHeight,
  articleRef,
}: {
  readonly messageId?: string
  readonly target?: string
  readonly spacing?: number
  readonly sender: string
  readonly author?: {
    readonly name: string
    readonly avatar?: string
    readonly color?: string
  }
  readonly timestamp: string
  readonly sentAt?: string
  readonly receipt?: string
  readonly outgoing?: boolean
  readonly bubbleColor?: string
  readonly pending?: boolean
  readonly deferBody?: boolean
  readonly children: ReactNode
  readonly attachments?: ReactNode
  /** Interactive prompt, question, or form docked flush at the bottom of the Unified Card. */
  readonly dockedFooter?: ReactNode
  /** Enables Unified Card proportions for composed Markdown responses with inline embeds. */
  readonly rich?: boolean
  readonly sendAnimationKey?: string
  readonly reply?: ReactNode
  readonly onReply?: () => void
  readonly onReact?: (emoji: string) => void
  readonly copyText?: string
  readonly reactions?: ReadonlyArray<MessageReaction>
  readonly reactionColor?: string
  readonly reactionPending?: boolean
  readonly replyCount?: number
  readonly hasThread?: boolean
  readonly onOpenReplies?: () => void
  readonly forwarded?: {
    readonly label: string
    readonly onOpen: () => void
  }
  readonly tasks?: ReadonlyArray<TaskRowLink>
  readonly error?: string
  readonly failure?: {
    readonly status: string
    readonly detail?: string
    readonly note?: MessageStateNote
  }
  readonly sending?: {
    readonly fileName: string
    readonly percent: number
    readonly onStop: () => void
  }
  readonly callSummary?: { readonly durationSeconds: number }
  /**
   * The message is one card of a MessageCardRow: it takes its own width
   * beside the others instead of a line of the thread.
   */
  readonly inline?: boolean
  readonly containsForm?: boolean
  readonly containsMedia?: boolean
  readonly eagerVisible?: boolean
  readonly estimatedHeight?: number
  readonly articleRef?: (element: HTMLElement | null) => (() => void) | void
}) {
  const sendAnimation = useMessageSendAnimation()
  const sendAnimationHandled = useRef(false)
  const animateSentBubble = useCallback(
    (bubble: HTMLDivElement | null) => {
      if (
        !outgoing ||
        sendAnimationKey === undefined ||
        !bubble ||
        sendAnimationHandled.current
      )
        return undefined
      sendAnimationHandled.current = true
      const origin = sendAnimation?.take(sendAnimationKey)
      if (!origin || prefersReducedMotion()) return undefined
      const target = bubble.getBoundingClientRect()
      const animation = animateSentArrival(
        bubble,
        origin.x - target.x - target.width / 2,
        origin.y - target.y - target.height / 2,
      )
      return () => {
        if (animation.playState !== "finished") {
          sendAnimationHandled.current = false
        }
        animation.cancel()
      }
    },
    [outgoing, sendAnimation, sendAnimationKey],
  )
  const [hovered, setHovered] = useState(false)
  const [bubbleHovered, setBubbleHovered] = useState(false)
  const tapping = useRef(false)
  const toggleTappedActions = () => {
    if (bubbleHovered) {
      setBubbleHovered(false)
      hideTappedActions = undefined
      return
    }
    hideTappedActions?.()
    hideTappedActions = () => setBubbleHovered(false)
    setBubbleHovered(true)
  }
  const [pickerOpen, setPickerOpen] = useState(false)
  const hasActions =
    onReply !== undefined || onReact !== undefined || copyText !== undefined
  const unifiedCard = !outgoing && (rich || dockedFooter !== undefined)
  const hasBubble =
    children !== null ||
    dockedFooter !== undefined ||
    callSummary !== undefined ||
    error !== undefined
  const showTime =
    sentAt !== undefined &&
    author === undefined &&
    (!pending || receipt !== undefined) &&
    failure === undefined
  const openReplies = onOpenReplies ?? onReply
  const showReplies = (replyCount > 0 || hasThread) && openReplies !== undefined
  const showThreadLine = showReplies || forwarded !== undefined
  const hasFooter =
    showThreadLine ||
    tasks.length > 0 ||
    failure !== undefined ||
    sending !== undefined
  const timeInFooter = showTime && (showThreadLine || tasks.length > 0)
  const footerOnly = !hasBubble && attachments === undefined
  const tasksBesideBubble = tasks.length > 0 && !footerOnly && !inline
  const timeVisible = hovered || pickerOpen
  const [bodyRendered, setBodyRendered] = useState(
    !deferBody || globalThis.IntersectionObserver === undefined,
  )
  const scroller = use(ConversationScrollerContext)
  const watchBody = useCallback(
    (element: HTMLElement | null) => {
      if (element === null || bodyRendered) return undefined
      return observeIntersection(
        element,
        (entry) => {
          if (entry.isIntersecting) setBodyRendered(true)
        },
        { root: scroller, rootMargin: NEAR_VIEWPORT_MARGIN },
      )
    },
    [scroller, bodyRendered],
  )
  const focusIncomingField = useCallback(
    (content: HTMLDivElement | null) => {
      if (content === null || outgoing || deferBody || !bodyRendered)
        return undefined
      const document = content.ownerDocument
      const promptFocused = () =>
        document.activeElement?.matches("[data-outer-prompt-input]") === true
      if (promptFocused()) return undefined
      const frame = requestAnimationFrame(() => {
        if (!content.isConnected || promptFocused()) return
        const fields = content.querySelectorAll<HTMLElement>(
          "input:is(:not([type]), [type='text'], [type='password'], [type='email'], [type='search'], [type='tel'], [type='url'], [type='number']), textarea, [contenteditable='true'], [contenteditable='plaintext-only']",
        )
        const field = Array.from(fields).find(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(":disabled, [readonly], [type='hidden']") &&
            element.closest("[inert], [hidden], [aria-disabled='true']") ===
              null &&
            element.checkVisibility({ visibilityProperty: true }),
        )
        field?.focus({ preventScroll: true })
      })
      return () => cancelAnimationFrame(frame)
    },
    [outgoing, deferBody, bodyRendered],
  )
  const attachBubble = focusIncomingField
  const foldsLongBody = outgoing && !inline && children !== null
  return (
    <article
      ref={articleRef}
      {...stylex.props(
        s0.message,
        estimatedHeight !== undefined && s0.intrinsicHeight(estimatedHeight),
        (hovered ||
          pickerOpen ||
          containsForm ||
          containsMedia ||
          eagerVisible ||
          inline) &&
          s0.visibleContent,
        spacing !== undefined &&
          s0.spacing(
            spacing + (reactions.length > 0 && reply === undefined ? 12 : 0),
          ),
        outgoing && s0.outgoing,
        outgoing && bubble.surroundings,
        inline && s0.inlineMessage,
        showTime && !hasFooter && s0.timeHoverArea,
      )}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      data-outer-message-id={messageId}
      data-outer-message-target={target}
      data-outer-message-direction={outgoing ? "sent" : "received"}
      aria-label={`${sender}, ${timestamp}`}
      aria-busy={pending || undefined}
      data-outer-message-pending={pending ? "" : undefined}
      data-outer-message-footer-time={timeInFooter ? "" : undefined}
    >
      {author === undefined ? null : (
        <div {...stylex.props(s0.author)} data-outer-message-author="">
          <Avatar
            name={author.name}
            src={author.avatar}
            color={author.color}
            size="author"
            initials
            decorative
          />
          <span {...stylex.props(s0.authorName)}>{author.name}</span>
          <span {...stylex.props(s0.authorTime)}>{timestamp}</span>
        </div>
      )}
      {reply === undefined ? null : (
        <div
          {...stylex.props(s0.reply, outgoing && s0.outgoingReply)}
          data-outer-message-reply=""
        >
          <span
            {...stylex.props(
              s0.replyConnector,
              outgoing && s0.outgoingReplyConnector,
            )}
            aria-hidden="true"
          />
          {reply}
        </div>
      )}
      <div
        {...stylex.props(
          s0.bubbleRow,
          outgoing && s0.outgoingRow,
          tasksBesideBubble && s0.taskRowRoom,
        )}
      >
        <div
          data-outer-message-bubble={
            !hasBubble && attachments === undefined && tasks.length > 0
              ? "tasks"
              : ""
          }
          ref={animateSentBubble}
          {...stylex.props(
            s0.bubbleWrap,
            unifiedCard && s0.unifiedBubbleWrap,
            inline && s0.inlineBubbleWrap,
            !hasBubble && attachments === undefined && s0.bubblelessWrap,
            failure !== undefined &&
              (outgoing ? s0.failedOutgoingWrap : s0.failedIncomingWrap),
          )}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") setBubbleHovered(true)
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== "touch") setBubbleHovered(false)
          }}
          onPointerDown={(event) => {
            tapping.current = event.pointerType === "touch"
          }}
          onClick={(event) => {
            if (!tapping.current || !hasActions) return
            if (
              event.target instanceof Element &&
              event.target.closest(TAPPED_CONTROL) !== null
            )
              return
            toggleTappedActions()
          }}
        >
          {attachments === undefined ? null : (
            <div
              {...stylex.props(
                s0.attachments,
                outgoing && s0.outgoingAttachments,
                hasBubble && s0.attachmentsAboveBubble,
              )}
            >
              {attachments}
            </div>
          )}
          {hasBubble ? (
            <div
              ref={attachBubble}
              data-outer-unified-card={unifiedCard ? "" : undefined}
              data-outer-outgoing-bubble={outgoing ? "" : undefined}
              {...stylex.props(
                s0.content,
                unifiedCard && s0.unifiedContent,
                s0.fullBubble,
                outgoing && s0.outgoingContent,
                outgoing &&
                  bubbleColor !== undefined &&
                  s0.bubbleColor(bubbleColor),
                outgoing &&
                  hasDarkMessageForeground(bubbleColor) &&
                  s0.warmDarkContent,
                outgoing && pending && s0.pendingContent,
                failure !== undefined && s0.failedContent,
              )}
            >
              <OutgoingBubbleContext value={outgoing}>
                {failure === undefined ? null : (
                  <span
                    {...stylex.props(
                      s0.failureMark,
                      outgoing
                        ? s0.outgoingFailureMark
                        : s0.incomingFailureMark,
                    )}
                    role="img"
                    aria-label={failure.status}
                    title={failure.detail}
                  >
                    <Icon name="alert" size={20} tone="critical" />
                  </span>
                )}
                {unifiedCard ? (
                  <>
                    {children !== null ||
                    callSummary !== undefined ||
                    error !== undefined ? (
                      <div {...stylex.props(s0.unifiedBody)}>
                        {bodyRendered ? (
                          callSummary === undefined ? (
                            children
                          ) : (
                            <div {...stylex.props(s0.callSummary)}>
                              <Icon
                                name="phone-end-outline"
                                size={18}
                                tone="inherit"
                              />
                              <Markdown
                                source={`${
                                  callSummary.durationSeconds < 60
                                    ? `${callSummary.durationSeconds}s`
                                    : `${Math.floor(callSummary.durationSeconds / 60)}m ${callSummary.durationSeconds % 60}s`
                                } · Call ended`}
                              />
                            </div>
                          )
                        ) : (
                          <div
                            {...stylex.props(s0.bodyPlaceholder)}
                            ref={watchBody}
                            aria-hidden="true"
                            data-outer-message-body="deferred"
                          />
                        )}
                        {error === undefined ? null : (
                          <div role="alert">
                            <Text size="caption" tone="critical">
                              {error}
                            </Text>
                          </div>
                        )}
                      </div>
                    ) : null}
                    {dockedFooter === undefined ? null : (
                      <div
                        {...stylex.props(s0.dockedFooter)}
                        data-outer-docked-footer=""
                      >
                        {dockedFooter}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {bodyRendered ? (
                      callSummary === undefined ? (
                        foldsLongBody ? (
                          <MessageFold messageId={messageId}>
                            {children}
                          </MessageFold>
                        ) : (
                          children
                        )
                      ) : (
                        <div {...stylex.props(s0.callSummary)}>
                          <Icon
                            name="phone-end-outline"
                            size={18}
                            tone="inherit"
                          />
                          <Markdown
                            source={`${
                              callSummary.durationSeconds < 60
                                ? `${callSummary.durationSeconds}s`
                                : `${Math.floor(callSummary.durationSeconds / 60)}m ${callSummary.durationSeconds % 60}s`
                            } · Call ended`}
                          />
                        </div>
                      )
                    ) : (
                      <div
                        {...stylex.props(s0.bodyPlaceholder)}
                        ref={watchBody}
                        aria-hidden="true"
                        data-outer-message-body="deferred"
                      />
                    )}
                    {error === undefined ? null : (
                      <div role="alert">
                        <Text size="caption" tone="critical">
                          {error}
                        </Text>
                      </div>
                    )}
                  </>
                )}
              </OutgoingBubbleContext>
            </div>
          ) : null}
          {hasActions || reactions.length > 0 ? (
            <div
              {...stylex.props(
                s0.cornerStack,
                outgoing && s0.outgoingCornerStack,
              )}
            >
              {hasActions ? (
                <div
                  {...stylex.props(
                    s0.messageActions,
                    (bubbleHovered || pickerOpen) && s0.actionsVisible,
                  )}
                >
                  {onReact === undefined ? null : (
                    <MessageReactions
                      reactions={reactions}
                      onReact={onReact}
                      disabled={reactionPending}
                      onOpenChange={setPickerOpen}
                    />
                  )}
                  {copyText === undefined ? null : (
                    <CopyMessageAction text={copyText} />
                  )}
                  {onReply === undefined ? null : (
                    <Tooltip content="Reply to message">
                      <button
                        {...stylex.props(s0.messageAction)}
                        type="button"
                        aria-label="Reply to message"
                        onClick={onReply}
                      >
                        <Icon name="reply" size={14} tone="inherit" />
                      </button>
                    </Tooltip>
                  )}
                </div>
              ) : null}
              {reactions.length > 0 ? (
                <div
                  {...stylex.props(
                    s0.reactionBadges,
                    outgoing && s0.outgoingBadges,
                  )}
                  aria-label="Message reactions"
                >
                  {reactions.map((reaction) => (
                    <button
                      key={reaction.emoji}
                      type="button"
                      {...stylex.props(
                        s0.reactionBadge,
                        !outgoing && s0.senderReaction,
                        !outgoing &&
                          reactionColor !== undefined &&
                          s0.bubbleColor(reactionColor),
                        !outgoing &&
                          hasDarkMessageForeground(reactionColor) &&
                          s0.warmDarkContent,
                      )}
                      aria-label={`${reaction.emoji}, ${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}${reaction.self ? ", including you" : ""}`}
                      aria-pressed={reaction.self}
                      disabled={onReact === undefined || reactionPending}
                      onClick={() => onReact?.(reaction.emoji)}
                    >
                      <span {...stylex.props(s0.emojiGlyph)}>
                        {reaction.emoji}
                      </span>
                      {reaction.count > 1 ? (
                        <span {...stylex.props(s0.reactionCount)}>
                          {reaction.count}
                        </span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {hasFooter ? (
            <div {...stylex.props(s0.footerStack)}>
              {sending === undefined ? null : (
                <div
                  {...stylex.props(
                    s0.messageFooter,
                    s0.sendingFooter,
                    footerOnly && s0.leadingFooter,
                    outgoing && s0.outgoingMessageFooter,
                  )}
                  role="status"
                  data-outer-message-sending=""
                >
                  <ProgressBar
                    value={sending.percent}
                    label={`Sending ${sending.fileName}`}
                  />
                  <IconButton
                    icon="close"
                    label={`Stop sending ${sending.fileName}`}
                    size="compact"
                    round
                    onPress={sending.onStop}
                  />
                </div>
              )}
              {failure === undefined ? null : (
                <div
                  {...stylex.props(
                    s0.messageFooter,
                    footerOnly && s0.leadingFooter,
                    outgoing && s0.outgoingMessageFooter,
                  )}
                  role="status"
                  data-outer-message-failure=""
                >
                  <span
                    {...stylex.props(s0.failureStatus)}
                    title={failure.detail}
                  >
                    {failure.status}
                  </span>
                </div>
              )}
              {failure?.note === undefined ? null : (
                <div
                  {...stylex.props(
                    s0.messageFooter,
                    s0.stackedFooter,
                    outgoing && s0.outgoingMessageFooter,
                  )}
                  role={failure.note.tone === "critical" ? "alert" : "status"}
                  data-outer-message-note={failure.note.tone}
                >
                  <span
                    {...stylex.props(
                      s0.stateNote,
                      outgoing && s0.outgoingStateNote,
                    )}
                  >
                    <span
                      {...stylex.props(s0.stateNoteMark)}
                      aria-hidden="true"
                    >
                      <Icon
                        name="alert"
                        size={12}
                        tone={
                          failure.note.tone === "critical"
                            ? "critical"
                            : "subtle"
                        }
                      />
                    </span>
                    <Text
                      size="caption"
                      tone={
                        failure.note.tone === "critical" ? "critical" : "muted"
                      }
                    >
                      {failure.note.text}
                    </Text>
                  </span>
                </div>
              )}
              {showThreadLine ? (
                <div
                  {...stylex.props(
                    s0.messageFooter,
                    footerOnly && s0.leadingFooter,
                    failure !== undefined && s0.stackedFooter,
                    outgoing && s0.outgoingMessageFooter,
                  )}
                >
                  {showTime && outgoing ? (
                    <MessageTime
                      sentAt={sentAt}
                      visible={timeVisible}
                      placement="inline-end"
                      receipt={receipt}
                    />
                  ) : null}
                  {forwarded === undefined ? null : (
                    <button
                      {...stylex.props(s0.replyCount, s0.taskLink)}
                      type="button"
                      onClick={forwarded.onOpen}
                      data-outer-message-forwarded=""
                    >
                      <Icon name="forward" size={14} tone="inherit" />
                      <span {...stylex.props(s0.taskLinkLabel)}>
                        {forwarded.label}
                      </span>
                    </button>
                  )}
                  {showReplies ? (
                    <button
                      {...stylex.props(s0.replyCount, s0.taskLink)}
                      type="button"
                      onClick={openReplies}
                    >
                      <Icon name="reply" size={14} tone="inherit" />
                      {replyCount === 0
                        ? "View thread"
                        : replyCount === 1
                          ? "1 reply"
                          : `${replyCount} replies`}
                    </button>
                  ) : null}
                  {showTime && !outgoing ? (
                    <MessageTime
                      sentAt={sentAt}
                      visible={timeVisible}
                      placement="inline"
                    />
                  ) : null}
                </div>
              ) : null}
              {tasks.length === 0 ? null : (
                <div
                  {...stylex.props(
                    s0.messageFooter,
                    s0.taskFooter,
                    tasksBesideBubble && s0.taskFooterBesideBubble,
                    footerOnly && s0.leadingFooter,
                    (showThreadLine || failure !== undefined) &&
                      s0.stackedFooter,
                    outgoing && s0.outgoingMessageFooter,
                    outgoing && tasksBesideBubble && s0.outgoingTaskFooter,
                  )}
                >
                  <span
                    {...stylex.props(s0.taskChipFooter)}
                    data-outer-message-task-link=""
                  >
                    <TaskRows
                      tasks={tasks}
                      attached={!footerOnly}
                      trailing={
                        showTime && !showThreadLine ? (
                          <MessageTime
                            sentAt={sentAt}
                            visible={timeVisible}
                            placement="inline"
                            receipt={outgoing ? receipt : undefined}
                          />
                        ) : undefined
                      }
                    />
                  </span>
                </div>
              )}
            </div>
          ) : showTime ? (
            <MessageTime
              sentAt={sentAt}
              visible={timeVisible}
              placement={outgoing ? "end" : "start"}
              receipt={outgoing ? receipt : undefined}
            />
          ) : null}
        </div>
      </div>
    </article>
  )
}

/**
 * Messages that are each one card, such as the files of one message, side by
 * side and wrapping, as wide as the thread lets a message be. Each child is a
 * Message with inline set.
 */
export function MessageCardRow({
  children,
  outgoing = false,
  spacing,
}: {
  readonly children: ReactNode
  readonly outgoing?: boolean
  readonly spacing?: number
}) {
  return (
    <div
      {...stylex.props(
        s0.cardRow,
        outgoing && s0.outgoingCardRow,
        spacing !== undefined && s0.spacing(spacing),
      )}
      data-outer-message-card-row=""
    >
      {children}
    </div>
  )
}
