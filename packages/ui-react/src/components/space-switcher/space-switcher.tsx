import { Avatar } from "#components/avatar/avatar"
import { ShortcutHint } from "#components/shortcut-hint/shortcut-hint"
import { styles as s } from "#components/space-switcher/space-switcher.stylex"
import * as stylex from "@stylexjs/stylex"

export type SpaceSwitcherItem = {
  readonly id: string
  readonly label: string
  readonly avatar?: string
  readonly shortcut?: string
}

export type SpaceSwitcherProps = {
  readonly items: ReadonlyArray<SpaceSwitcherItem>
  readonly selectedItemId: string | undefined
  readonly onCommit: (itemId: string) => void
  readonly onCancel: () => void
}

const keepSelectedInView = (element: HTMLDivElement | null) =>
  element?.scrollIntoView?.({ block: "nearest" })

export function SpaceSwitcher({
  items,
  selectedItemId,
  onCommit,
  onCancel,
}: SpaceSwitcherProps) {
  if (selectedItemId === undefined || items.length === 0) return null
  const listenWhileOpen = () => {
    const commit = (event: KeyboardEvent) => {
      if (event.key !== "Control") return
      event.preventDefault()
      onCommit(selectedItemId)
    }
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      onCancel()
    }
    window.addEventListener("keyup", commit)
    window.addEventListener("keydown", cancel)
    window.addEventListener("blur", onCancel)
    return () => {
      window.removeEventListener("keyup", commit)
      window.removeEventListener("keydown", cancel)
      window.removeEventListener("blur", onCancel)
    }
  }
  return (
    <div
      ref={listenWhileOpen}
      {...stylex.props(s.layer)}
      data-testid="outer-space-switcher"
    >
      <div
        {...stylex.props(s.panel)}
        role="listbox"
        aria-label="Switch Space"
        aria-activedescendant={`space-switcher-${selectedItemId}`}
      >
        <div {...stylex.props(s.header)}>
          <span>Spaces</span>
          <span>Release Ctrl</span>
        </div>
        <div {...stylex.props(s.rows)}>
          {items.map((item) => {
            const selected = item.id === selectedItemId
            return (
              <div
                key={item.id}
                id={`space-switcher-${item.id}`}
                ref={selected ? keepSelectedInView : undefined}
                {...stylex.props(s.row, selected && s.rowSelected)}
                role="option"
                aria-selected={selected}
              >
                <span {...stylex.props(s.avatarSlot)}>
                  <Avatar
                    name={item.label}
                    src={item.avatar}
                    size="navigation"
                    decorative
                  />
                </span>
                <span {...stylex.props(s.label)}>{item.label}</span>
                {item.shortcut === undefined ? null : (
                  <span {...stylex.props(s.shortcut)}>
                    <ShortcutHint keys={item.shortcut} />
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
