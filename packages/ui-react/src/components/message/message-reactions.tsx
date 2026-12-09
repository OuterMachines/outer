import { styles as s } from "#components/message/message.stylex"
import { Icon } from "#components/icon/icon"
import { Tooltip } from "@astryxdesign/core/Tooltip"
import { usePopover } from "@astryxdesign/core/Popover"
import * as stylex from "@stylexjs/stylex"
import { useState } from "react"

export type MessageReaction = {
  readonly emoji: string
  readonly count: number
  readonly self: boolean
}

const quickReactions = ["👍", "❤️", "🙌", "😂", "😢", "😮"]
const moreReactions = [
  "😀",
  "😃",
  "😁",
  "😄",
  "😆",
  "🥹",
  "😊",
  "😇",
  "🙂",
  "🙃",
  "😉",
  "😍",
  "🥰",
  "😘",
  "😋",
  "😎",
  "🤩",
  "🥳",
  "😏",
  "😌",
  "🤗",
  "🫡",
  "🤭",
  "🫢",
  "🤫",
  "🫠",
  "😴",
  "😯",
  "😥",
  "😭",
  "😤",
  "😡",
  "😱",
  "🥺",
  "👀",
  "🤝",
  "👏",
  "👐",
  "🫶",
  "🙏",
  "💪",
  "🤞",
  "✌️",
  "🤙",
  "👋",
  "💯",
  "✨",
  "⭐",
  "🔥",
  "🎉",
  "🚀",
  "✅",
  "💙",
  "💚",
  "💜",
  "💖",
]

export function MessageReactions({
  reactions = [],
  onReact,
  disabled,
  onOpenChange,
}: {
  readonly reactions?: ReadonlyArray<MessageReaction>
  readonly onReact: (emoji: string) => void
  readonly disabled?: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const popover = usePopover({
    dialogLabel: "React to message",
    hasSurface: false,
    hasCloseButton: false,
    isModal: false,
    xstyle: s.reactionPopover,
    onShow: () => {
      setExpanded(false)
      onOpenChange(true)
    },
    onHide: () => onOpenChange(false),
  })
  const choice = (emoji: string) => (
    <button
      key={emoji}
      {...stylex.props(s.emojiChoice)}
      type="button"
      aria-label={`React with ${emoji}`}
      aria-pressed={reactions.some(
        (reaction) => reaction.emoji === emoji && reaction.self,
      )}
      onClick={() => {
        onReact(emoji)
        popover.hide()
      }}
    >
      <span {...stylex.props(s.emojiGlyph)}>{emoji}</span>
    </button>
  )
  return (
    <>
      <Tooltip content="React to message">
        <button
          {...stylex.props(s.messageAction)}
          ref={popover.triggerRef}
          type="button"
          disabled={disabled}
          aria-label="React to message"
          aria-haspopup="dialog"
          aria-expanded={popover.isOpen}
          aria-controls={popover.id}
          onClick={popover.toggle}
        >
          <Icon name="react" size={14} tone="inherit" />
        </button>
      </Tooltip>
      {popover.render(
        <>
          <div {...stylex.props(s.quickReactions)}>
            {quickReactions.map(choice)}
            <Tooltip content={expanded ? "Fewer emojis" : "More emojis"}>
              <button
                {...stylex.props(s.emojiChoice, s.expandReactions)}
                type="button"
                aria-label={expanded ? "Fewer emojis" : "More emojis"}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <Icon
                  name={expanded ? "minus" : "plus"}
                  size={20}
                  tone="inherit"
                />
              </button>
            </Tooltip>
          </div>
          {expanded ? (
            <div {...stylex.props(s.emojiGrid)} aria-label="More reactions">
              {moreReactions.map(choice)}
            </div>
          ) : null}
        </>,
        { placement: "below", alignment: "start", offset: 8 },
      )}
    </>
  )
}
