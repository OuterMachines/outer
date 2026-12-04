import * as stylex from "@stylexjs/stylex"
import { styles as s0 } from "#components/space-thread-pane/space-thread-pane.stylex"
import { styles as s1 } from "#components/space-thread-pane/space-thread-skeleton.stylex"
import { styles as s2 } from "#components/settings-panel/settings-panel.stylex"

const PLACEHOLDER_MESSAGES = [
  { outgoing: false, width: "46%", lines: 2 },
  { outgoing: true, width: "28%", lines: 1 },
  { outgoing: false, width: "62%", lines: 3 },
  { outgoing: false, width: "34%", lines: 1 },
  { outgoing: true, width: "40%", lines: 2 },
] as const

export function ComposerSkeleton() {
  return (
    <div {...stylex.props(s1.composerField)} aria-hidden="true">
      <span {...stylex.props(s1.block, s1.control)} />
      <span {...stylex.props(s1.draftSlot)}>
        <span {...stylex.props(s1.block, s1.draft)} />
      </span>
      <span {...stylex.props(s1.block, s1.control)} />
    </div>
  )
}

export function SpacePanelRowsSkeleton({ label }: { readonly label: string }) {
  return (
    <div
      {...stylex.props(s1.panelRows, s1.skeleton)}
      role="status"
      aria-label={label}
      aria-busy="true"
    >
      <span {...stylex.props(s1.block, s1.panelRow)} />
      <span {...stylex.props(s1.block, s1.panelRow)} />
      <span {...stylex.props(s1.block, s1.panelRow)} />
    </div>
  )
}

/**
 * The loading stand-in for a Space's conversation. Give it the width of the
 * Space panel while that panel is open so the conversation column it draws
 * matches the one the loaded Space will have.
 */
export function SpaceThreadSkeleton({
  label,
  panelWidth,
}: {
  readonly label: string
  readonly panelWidth?: number
}) {
  return (
    <div
      {...stylex.props(s0.pane, s1.skeleton)}
      role="status"
      aria-label={label}
      aria-busy="true"
    >
      <div {...stylex.props(s0.column)} aria-hidden="true">
        <div {...stylex.props(s1.transcript)}>
          <div {...stylex.props(s1.messages, s0.conversationWidth)}>
            {PLACEHOLDER_MESSAGES.map((message, index) => (
              <span
                key={index}
                {...stylex.props(
                  s1.block,
                  s1.bubble,
                  message.outgoing && s1.outgoing,
                  s1.bubbleSize(message.width, message.lines),
                )}
              />
            ))}
          </div>
        </div>
        <div {...stylex.props(s0.header)}>
          <div {...stylex.props(s1.identity)}>
            <span {...stylex.props(s1.block, s1.avatar)} />
            <span {...stylex.props(s1.block, s1.name)} />
          </div>
        </div>
        <div {...stylex.props(s0.composer, s0.conversationWidth)}>
          <ComposerSkeleton />
        </div>
      </div>
      {panelWidth === undefined ? null : (
        <div {...stylex.props(s0.panel)} aria-hidden="true">
          <div {...stylex.props(s2.panel, s2.sized(panelWidth))}>
            <div {...stylex.props(s1.panelHeader)}>
              <span {...stylex.props(s1.block, s1.control)} />
              <span {...stylex.props(s1.block, s1.control)} />
            </div>
            <div {...stylex.props(s1.panelIdentity)}>
              <span {...stylex.props(s1.block, s1.panelAvatar)} />
              <span {...stylex.props(s1.block, s1.panelName)} />
            </div>
            <span {...stylex.props(s1.block, s1.panelSegments)} />
            <div {...stylex.props(s1.panelRows)}>
              <span {...stylex.props(s1.block, s1.panelRow)} />
              <span {...stylex.props(s1.block, s1.panelRow)} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
