import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import {
  Markdown,
  type MarkdownAppLinkResolver,
  type MarkdownImageResolver,
} from "#components/markdown/markdown"
import { styles as s0 } from "#components/space-thread-pane/space-thread-pane.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { lexer } from "marked"
import { type MouseEvent, type ReactNode, useCallback, useState } from "react"

export type SpaceDocumentLink = {
  readonly title: string
  readonly onOpen: () => void
}

export type SpaceDocumentQuoteAction = {
  readonly id: string
  readonly label: string
  readonly onQuote: (text: string) => void
}

type HeldQuote = {
  readonly text: string
  readonly top: number
  readonly left: number
}

const outlineOf = (body: string) =>
  lexer(body, { gfm: true, breaks: false }).flatMap((token) =>
    token.type === "heading"
      ? [
          {
            depth: Math.min(3, Number(token.depth)),
            text: String(token.text),
          },
        ]
      : [],
  )

const OUTLINE_DEPTH = [s0.outlineDepth1, s0.outlineDepth2, s0.outlineDepth3]

const scrollerOf = (element: HTMLElement) => {
  for (
    let parent = element.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent)
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      parent.scrollHeight > parent.clientHeight
    )
      return parent
  }
  return undefined
}

const jumpBelowHeader = (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) return
  const scroller = scrollerOf(element)
  if (scroller === undefined) {
    element.scrollIntoView({ block: "start", behavior: "smooth" })
    return
  }
  const clearance = Number.parseFloat(getComputedStyle(scroller).paddingTop)
  scroller.scrollTo({
    top:
      scroller.scrollTop +
      element.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      (Number.isFinite(clearance) ? clearance : 0),
    behavior: "smooth",
  })
}

export type SpacePluginViewHeading = {
  readonly nodeId: string
  readonly text: string
}

const MOUSE_BACK_BUTTON = 3
const MOUSE_FORWARD_BUTTON = 4

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement)

const useHistoryKeys = (onBack?: () => void, onForward?: () => void) =>
  useCallback(
    (element: HTMLElement | null) => {
      if (element === null) return undefined
      if (onBack === undefined && onForward === undefined) return undefined
      const owner = element.ownerDocument
      const step = (event: KeyboardEvent) => {
        if (
          event.defaultPrevented ||
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.shiftKey ||
          isEditable(event.target)
        )
          return
        const go =
          event.code === "BracketLeft"
            ? onBack
            : event.code === "BracketRight"
              ? onForward
              : undefined
        if (go === undefined) return
        event.preventDefault()
        go()
      }
      owner.addEventListener("keydown", step)
      return () => owner.removeEventListener("keydown", step)
    },
    [onBack, onForward],
  )

export function SpaceDocumentPage({
  icon,
  title,
  meta,
  body,
  trail = [],
  subDocuments = [],
  onBack,
  onForward,
  resolveAppLink,
  resolveImage,
  quoteLabel = "Quote",
  onQuote,
  quoteActions,
}: {
  readonly icon?: string
  readonly title: string
  readonly meta?: ReactNode
  readonly body: string
  readonly trail?: ReadonlyArray<SpaceDocumentLink>
  readonly subDocuments?: ReadonlyArray<SpaceDocumentLink>
  readonly onBack?: () => void
  readonly onForward?: () => void
  readonly resolveAppLink?: MarkdownAppLinkResolver
  readonly resolveImage?: MarkdownImageResolver
  readonly quoteLabel?: string
  readonly onQuote?: (text: string) => void
  readonly quoteActions?: ReadonlyArray<SpaceDocumentQuoteAction>
}) {
  const resolvedQuoteActions: ReadonlyArray<SpaceDocumentQuoteAction> =
    quoteActions !== undefined
      ? quoteActions
      : onQuote === undefined
        ? []
        : [{ id: "quote", label: quoteLabel, onQuote }]
  const held = useHeldQuote(resolvedQuoteActions)
  const article = held.body
  const outline = outlineOf(body)
  const travelled = onBack !== undefined || onForward !== undefined
  const listenForHistoryKeys = useHistoryKeys(onBack, onForward)
  const stepWithMouse = (event: MouseEvent) => {
    const go =
      event.button === MOUSE_BACK_BUTTON
        ? onBack
        : event.button === MOUSE_FORWARD_BUTTON
          ? onForward
          : undefined
    if (go === undefined) return
    event.preventDefault()
    go()
  }
  const jumpTo = (index: number) => {
    const headings = article?.firstElementChild?.querySelectorAll(
      [":scope >", ":scope > [data-markdown-static-block] >"]
        .flatMap((parent) =>
          ["h1", "h2", "h3"].map((tag) => `${parent} ${tag}`),
        )
        .join(", "),
    )
    jumpBelowHeader(headings?.[index])
  }
  return (
    <article
      {...stylex.props(s0.documentPage)}
      ref={held.watchSelection}
      aria-label={title}
      onMouseUp={stepWithMouse}
    >
      {outline.length > 1 ? (
        <nav {...stylex.props(s0.outline)} aria-label={`${title} outline`}>
          <div {...stylex.props(s0.outlineColumn)}>
            {outline.map((heading, index) => (
              <button
                key={index}
                type="button"
                {...stylex.props(
                  s0.outlineEntry,
                  OUTLINE_DEPTH[heading.depth - 1],
                )}
                aria-label={heading.text}
                title={heading.text}
                onClick={() => jumpTo(index)}
              />
            ))}
          </div>
        </nav>
      ) : null}
      {trail.length === 0 && !travelled ? null : (
        <nav
          {...stylex.props(s0.documentTrail)}
          ref={listenForHistoryKeys}
          aria-label="Documents above"
        >
          <span {...stylex.props(s0.documentTrailHistory)}>
            <IconButton
              icon="back"
              label="Back"
              size="compact"
              disabled={onBack === undefined}
              onPress={onBack}
            />
            <IconButton
              icon="chevron"
              label="Forward"
              size="compact"
              disabled={onForward === undefined}
              onPress={onForward}
            />
          </span>
          {trail.map((link, index) => (
            <span key={index} {...stylex.props(s0.documentTrailStep)}>
              <button
                type="button"
                {...stylex.props(s0.documentTrailLink)}
                onClick={link.onOpen}
              >
                {link.title}
              </button>
              <span aria-hidden="true">/</span>
            </span>
          ))}
          <span {...stylex.props(s0.documentTrailCurrent)} aria-current="page">
            {title}
          </span>
        </nav>
      )}
      {icon === undefined ? null : (
        <div {...stylex.props(s0.documentIcon)} aria-hidden="true">
          {icon}
        </div>
      )}
      <h1 {...stylex.props(s0.documentTitle)}>{title}</h1>
      {meta === undefined ? null : (
        <div {...stylex.props(s0.documentMeta)}>{meta}</div>
      )}
      <div
        ref={held.setBody}
        {...stylex.props(s0.documentBody)}
        onPointerUp={held.holdSelection}
        onKeyUp={held.holdSelection}
      >
        <Markdown
          source={body}
          variant="document"
          resolveAppLink={resolveAppLink}
          resolveImage={resolveImage}
        />
      </div>
      {subDocuments.length === 0 ? null : (
        <nav
          {...stylex.props(s0.documentChildren)}
          aria-label="Documents inside"
        >
          {subDocuments.map((link, index) => (
            <button
              key={index}
              type="button"
              {...stylex.props(s0.documentChild)}
              onClick={link.onOpen}
            >
              <Icon name="file" size={18} tone="inherit" />
              <span>{link.title}</span>
            </button>
          ))}
        </nav>
      )}
      {held.actions}
    </article>
  )
}

function useHeldQuote(actions: ReadonlyArray<SpaceDocumentQuoteAction>) {
  const [page, setPage] = useState<HTMLElement | null>(null)
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const [quote, setQuote] = useState<HeldQuote>()
  const canQuote = actions.length > 0
  const holdSelection = useCallback(() => {
    if (page === null || body === null || !canQuote) return
    const selection = window.getSelection()
    if (selection === null || selection.isCollapsed) {
      setQuote(undefined)
      return
    }
    const range = selection.getRangeAt(0)
    const text = selection.toString().trim()
    if (text.length === 0 || !body.contains(range.commonAncestorContainer)) {
      setQuote(undefined)
      return
    }
    const rect = range.getBoundingClientRect()
    const box = page.getBoundingClientRect()
    setQuote({
      text,
      top: Math.max(0, rect.top - box.top - 40),
      left: Math.min(
        Math.max(140, rect.left - box.left + rect.width / 2),
        Math.max(140, box.width - 140),
      ),
    })
  }, [page, body, canQuote])
  const watchSelection = useCallback((element: HTMLElement | null) => {
    setPage(element)
    if (element === null) return undefined
    const owner = element.ownerDocument
    const clearCollapsed = () => {
      const selection = owner.getSelection()
      if (selection === null || selection.isCollapsed) setQuote(undefined)
    }
    owner.addEventListener("selectionchange", clearCollapsed)
    return () => owner.removeEventListener("selectionchange", clearCollapsed)
  }, [])
  return {
    body,
    setBody,
    watchSelection,
    holdSelection,
    actions:
      quote === undefined ? null : (
        <HeldQuoteActions
          quote={quote}
          actions={actions}
          onDone={() => setQuote(undefined)}
        />
      ),
  }
}

function HeldQuoteActions({
  quote,
  actions,
  onDone,
}: {
  readonly quote: HeldQuote
  readonly actions: ReadonlyArray<SpaceDocumentQuoteAction>
  readonly onDone: () => void
}) {
  if (actions.length === 0) return null
  if (actions.length === 1)
    return (
      <button
        type="button"
        {...stylex.props(
          p0.button,
          p0.glass,
          p0.glassFloating,
          p0.glassPressable,
          s0.composerPill,
          s0.quoteButton,
          s0.quoteAt(quote.top, quote.left),
        )}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          window.getSelection()?.removeAllRanges()
          onDone()
          actions[0]?.onQuote(quote.text)
        }}
      >
        <Icon name="reply" size={14} tone="inherit" />
        {actions[0]?.label}
      </button>
    )
  return (
    <div
      role="group"
      aria-label="Quote selection"
      {...stylex.props(
        p0.glass,
        p0.glassFloating,
        s0.quoteGroup,
        s0.quoteAt(quote.top, quote.left),
      )}
    >
      {actions.map((action, index) => (
        <span
          key={action.id}
          style={{ display: "inline-flex", alignItems: "center", gap: 2 }}
        >
          {index === 0 ? null : (
            <span aria-hidden="true" {...stylex.props(s0.quoteGroupDivider)} />
          )}
          <button
            type="button"
            {...stylex.props(s0.quoteGroupButton)}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              window.getSelection()?.removeAllRanges()
              onDone()
              action.onQuote(quote.text)
            }}
          >
            <Icon name="reply" size={14} tone="inherit" />
            {action.label}
          </button>
        </span>
      ))}
    </div>
  )
}

export function SpacePluginViewPage({
  label,
  description,
  headings = [],
  above,
  quoteActions = [],
  children,
}: {
  readonly label: string
  readonly description?: string
  readonly headings?: ReadonlyArray<SpacePluginViewHeading>
  readonly above?: { readonly label: string; readonly onOpen: () => void }
  readonly quoteActions?: ReadonlyArray<SpaceDocumentQuoteAction>
  readonly children: ReactNode
}) {
  const held = useHeldQuote(quoteActions)
  const body = held.body
  const jumpTo = (nodeId: string) =>
    jumpBelowHeader(
      Array.from(body?.querySelectorAll("[data-ui-document-node]") ?? []).find(
        (element) => element.getAttribute("data-ui-document-node") === nodeId,
      ),
    )
  return (
    <article
      {...stylex.props(s0.documentPage, s0.pluginViewPage)}
      ref={held.watchSelection}
      aria-label={label}
    >
      {headings.length > 1 ? (
        <nav {...stylex.props(s0.outline)} aria-label={`${label} outline`}>
          <div {...stylex.props(s0.outlineColumn)}>
            {headings.map((heading) => (
              <button
                key={heading.nodeId}
                type="button"
                {...stylex.props(s0.outlineEntry, s0.outlineDepth1)}
                aria-label={heading.text}
                title={heading.text}
                onClick={() => jumpTo(heading.nodeId)}
              />
            ))}
          </div>
        </nav>
      ) : null}
      {above === undefined ? null : (
        <nav
          {...stylex.props(s0.documentTrail, s0.pluginViewTrail)}
          aria-label="Pages above"
        >
          <button
            type="button"
            {...stylex.props(s0.documentTrailLink, s0.pluginViewBack)}
            onClick={above.onOpen}
          >
            <Icon name="back" size={14} tone="inherit" />
            {above.label}
          </button>
        </nav>
      )}
      <h1 {...stylex.props(s0.pluginViewTitle)}>{label}</h1>
      {description === undefined ? null : (
        <p {...stylex.props(s0.pluginViewDescription)}>{description}</p>
      )}
      <div
        ref={held.setBody}
        {...stylex.props(s0.pluginViewBody)}
        onPointerUp={held.holdSelection}
        onKeyUp={held.holdSelection}
      >
        {children}
      </div>
      {held.actions}
    </article>
  )
}

export function SpaceDocumentLinkChip({
  title,
  onOpen,
}: {
  readonly title: string
  readonly onOpen?: () => void
}) {
  return onOpen === undefined ? (
    <span {...stylex.props(s0.documentLinkChip, s0.documentLinkMissing)}>
      {title}
    </span>
  ) : (
    <button
      type="button"
      {...stylex.props(s0.documentLinkChip)}
      onClick={onOpen}
    >
      <Icon name="file" size={14} tone="inherit" />
      {title}
    </button>
  )
}

export function MentionChip({
  name,
  self = false,
}: {
  readonly name: string
  readonly self?: boolean
}) {
  return (
    <span
      {...stylex.props(s0.mention, self && s0.mentionSelf)}
      data-mention-self={self ? "" : undefined}
    >
      @{name}
    </span>
  )
}
