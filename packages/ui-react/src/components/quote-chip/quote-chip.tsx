import { styles as s0 } from "#components/quote-chip/quote-chip.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { usePopover } from "@astryxdesign/core/Popover"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode } from "react"

export type QuoteChipItem = {
  readonly id: string
  readonly text: string
  readonly source?: string
  readonly kind?: "quote" | "comment"
  readonly groupTitle?: string
}

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim()

export function QuoteChip({
  text,
  source,
  kind = "quote",
  onRemove,
}: {
  readonly text: string
  readonly source?: string
  readonly kind?: "quote" | "comment"
  readonly onRemove: () => void
}) {
  const noun = kind === "comment" ? "Comment" : "Quote"
  const label = source === undefined ? noun : `${noun} from ${source}`
  return (
    <div {...stylex.props(s0.chip)} data-outer-quote-chip="">
      <span
        {...stylex.props(s0.mark, kind === "comment" && s0.markAccent)}
        aria-hidden="true"
      >
        <Icon
          name={kind === "comment" ? "inspect" : "quote"}
          size={14}
          tone="inherit"
        />
      </span>
      <Tooltip
        placement="above"
        delay={200}
        content={<span {...stylex.props(s0.full)}>{text}</span>}
      >
        <span
          {...stylex.props(s0.excerpt)}
          tabIndex={0}
          aria-label={`${label}: ${text}`}
        >
          {oneLine(text)}
        </span>
      </Tooltip>
      <IconButton
        icon="close"
        size="compact"
        label={`Remove ${label.toLowerCase()}`}
        onPress={onRemove}
      />
    </div>
  )
}

function GroupedQuoteChip({
  kind,
  items,
  onRemove,
  onClear,
}: {
  readonly kind: "quote" | "comment"
  readonly items: ReadonlyArray<QuoteChipItem>
  readonly onRemove: (id: string) => void
  readonly onClear?: (ids: ReadonlyArray<string>) => void
}) {
  const isComment = kind === "comment"
  const count = items.length
  const label = isComment
    ? `${String(count)} Comments`
    : `${String(count)} Quotes`
  const title =
    items.find((item) => item.groupTitle !== undefined)?.groupTitle ??
    (isComment ? "Element comments" : "Quoted excerpts")

  const popover = usePopover({
    role: "dialog",
    hasCloseButton: false,
    hasSurface: false,
    xstyle: [p0.floatingCard, s0.popoverSurface],
  })

  const clearAll = () => {
    popover.hide()
    const ids = items.map((item) => item.id)
    if (onClear !== undefined) onClear(ids)
    else for (const id of ids) onRemove(id)
  }

  return (
    <div {...stylex.props(s0.groupChip)} data-outer-quote-group={kind}>
      <button
        ref={popover.triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={popover.isOpen}
        aria-controls={popover.id}
        onClick={popover.toggle}
        {...stylex.props(s0.groupTrigger, isComment && s0.groupTriggerAccent)}
      >
        <span
          {...stylex.props(s0.mark, isComment && s0.markAccent)}
          aria-hidden="true"
        >
          <Icon
            name={isComment ? "inspect" : "quote"}
            size={14}
            tone="inherit"
          />
        </span>
        <span>{label}</span>
      </button>
      <IconButton
        icon="close"
        size="compact"
        label={`Remove all ${label.toLowerCase()}`}
        onPress={clearAll}
      />
      {popover.render(
        <div {...stylex.props(s0.popoverBody)} aria-label={title}>
          <div {...stylex.props(s0.popoverHeader)}>
            <span
              {...stylex.props(s0.mark, isComment && s0.markAccent)}
              aria-hidden="true"
            >
              <Icon
                name={isComment ? "inspect" : "quote"}
                size={14}
                tone="inherit"
              />
            </span>
            <span {...stylex.props(s0.popoverTitle)}>{title}</span>
            <span {...stylex.props(s0.popoverCount)}>{count}</span>
            <button
              type="button"
              onClick={clearAll}
              {...stylex.props(s0.popoverClear)}
            >
              Clear
            </button>
          </div>
          <div {...stylex.props(s0.popoverItems)}>
            {items.map((item) => (
              <div key={item.id} {...stylex.props(s0.popoverItem)}>
                <div {...stylex.props(s0.popoverItemContent)}>
                  {item.source !== undefined ? (
                    <span {...stylex.props(s0.popoverItemSource)}>
                      {item.source}
                    </span>
                  ) : null}
                  <span {...stylex.props(s0.popoverItemText)}>{item.text}</span>
                </div>
                <IconButton
                  icon="close"
                  size="compact"
                  label={`Remove ${isComment ? "comment" : "quote"}`}
                  onPress={() => onRemove(item.id)}
                />
              </div>
            ))}
          </div>
        </div>,
        { placement: "above" },
      )}
    </div>
  )
}

export function QuoteChips({
  children,
  items,
  onRemove,
  onClear,
}: {
  readonly children?: ReactNode
  readonly items?: ReadonlyArray<QuoteChipItem>
  readonly onRemove?: (id: string) => void
  readonly onClear?: (ids: ReadonlyArray<string>) => void
}) {
  if (items === undefined || onRemove === undefined) {
    return (
      <div
        {...stylex.props(s0.list)}
        role="group"
        aria-label="Quoted selections"
      >
        {children}
      </div>
    )
  }

  const comments = items.filter((item) => item.kind === "comment")
  const quotes = items.filter((item) => item.kind !== "comment")

  const renderGroup = (
    kind: "quote" | "comment",
    group: ReadonlyArray<QuoteChipItem>,
  ) => {
    if (group.length === 0) return null
    if (group.length === 1) {
      const only = group[0]
      if (only === undefined) return null
      return (
        <QuoteChip
          key={only.id}
          text={only.text}
          source={only.source}
          kind={kind}
          onRemove={() => onRemove(only.id)}
        />
      )
    }
    return (
      <GroupedQuoteChip
        key={kind}
        kind={kind}
        items={group}
        onRemove={onRemove}
        onClear={onClear}
      />
    )
  }

  return (
    <div {...stylex.props(s0.list)} role="group" aria-label="Quoted selections">
      {renderGroup("comment", comments)}
      {renderGroup("quote", quotes)}
    </div>
  )
}
