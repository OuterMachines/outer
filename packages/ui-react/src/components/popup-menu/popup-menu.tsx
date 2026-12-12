import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/icon-button/icon-button.stylex"
import { styles as s2 } from "#components/popup-menu/popup-menu.stylex"
import { styles as s3 } from "#components/button/button.stylex"
import { styles as menu } from "#internal/presentation/menu.stylex"
import { type UiIconName } from "#icons/types"
import { ContextMenu, ContextMenuItem } from "@astryxdesign/core/ContextMenu"
import { usePopover } from "@astryxdesign/core/Popover"
import { Tooltip as AstryxTooltip } from "@astryxdesign/core/Tooltip"
import * as stylex from "@stylexjs/stylex"
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

type MenuAction = {
  readonly id: string
  readonly label: string
  readonly icon: UiIconName
  readonly onPress?: () => void
}

type PopupMenuConfirm = {
  readonly title: string
  readonly detail: string
  readonly action: string
  readonly dismiss: string
}

export type PopupMenuItem = MenuAction & {
  readonly confirm?: PopupMenuConfirm
}

export type PointerMenuItem = MenuAction & { readonly confirm?: never }

export type PopupMenuProps = {
  readonly label: string
  readonly triggerLabel?: string
  readonly triggerIcon: UiIconName
  readonly items: ReadonlyArray<PopupMenuItem>
  readonly triggerContent?: ReactNode
  readonly presentation?: "default" | "profile" | "compact" | "row" | "native"
  readonly disabled?: boolean
  readonly onOpenChange?: (open: boolean) => void
}

export function PopupMenu({
  label,
  triggerLabel = label,
  triggerIcon,
  items,
  triggerContent,
  presentation = "default",
  disabled,
  onOpenChange,
}: PopupMenuProps) {
  const [confirming, setConfirming] = useState<PopupMenuItem>()
  const popover = usePopover({
    role: "none",
    onShow: () => onOpenChange?.(true),
    onHide: () => {
      setConfirming(undefined)
      onOpenChange?.(false)
    },
    hasCloseButton: false,
    hasSurface: false,
    xstyle: [
      menu.surface,
      s2.popover,
      presentation === "profile" && s2.profilePopover,
    ],
  })

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]',
      ),
    )
    if (options.length === 0) return
    event.preventDefault()
    const currentIndex = options.findIndex(
      (option) => option === document.activeElement,
    )
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? options.length - 1
          : event.key === "ArrowDown"
            ? (currentIndex + 1 + options.length) % options.length
            : (currentIndex - 1 + options.length) % options.length
    options[nextIndex]?.focus()
  }

  return (
    <>
      <AstryxTooltip content={triggerLabel}>
        <button
          ref={popover.triggerRef}
          {...stylex.props(
            presentation !== "profile" && s0.button,
            presentation !== "profile" && presentation !== "native" && s0.ghost,
            presentation !== "profile" &&
              (presentation !== "native" || triggerContent === undefined) &&
              s1.iconButton,
            presentation === "default" && s1.round,
            (presentation === "compact" || presentation === "row") &&
              s1.smallButton,
            presentation === "native" && s3.native,
            presentation === "native" &&
              triggerContent === undefined &&
              s2.nativeTrigger,
            presentation === "profile" && s2.profileTrigger,
          )}
          type="button"
          disabled={disabled}
          aria-label={triggerLabel}
          aria-haspopup="menu"
          aria-expanded={popover.isOpen}
          aria-controls={popover.id}
          onClick={popover.toggle}
        >
          {triggerContent ?? (
            <Icon
              name={triggerIcon}
              size={
                presentation === "compact" || presentation === "native"
                  ? 14
                  : presentation === "row"
                    ? 16
                    : 18
              }
              tone="inherit"
            />
          )}
        </button>
      </AstryxTooltip>
      {popover.render(
        confirming?.confirm === undefined ? (
          <div
            {...stylex.props(s2.menu)}
            role="menu"
            aria-label={label}
            onKeyDown={moveFocus}
          >
            {items.map((item) => (
              <button
                key={item.id}
                {...stylex.props(
                  menu.item,
                  presentation === "profile" && s2.profileItem,
                )}
                type="button"
                role="menuitem"
                onClick={() => {
                  if (item.confirm !== undefined) {
                    setConfirming(item)
                    return
                  }
                  flushSync(() => popover.hide())
                  item.onPress?.()
                }}
              >
                <span {...stylex.props(menu.itemIcon)}>
                  <Icon name={item.icon} size={14} tone="inherit" />
                </span>
                <span {...stylex.props(s2.itemLabel)}>{item.label}</span>
              </button>
            ))}
          </div>
        ) : (
          <div
            ref={(element) => element?.focus()}
            {...stylex.props(s2.confirm)}
            role="alertdialog"
            aria-label={confirming.confirm.title}
            tabIndex={-1}
          >
            <div {...stylex.props(s2.confirmText)}>
              <span {...stylex.props(s2.confirmTitle)}>
                {confirming.confirm.title}
              </span>
              <span {...stylex.props(s2.confirmDetail)}>
                {confirming.confirm.detail}
              </span>
            </div>
            <div {...stylex.props(s2.confirmActions)}>
              <Button variant="ghost" onPress={popover.hide}>
                {confirming.confirm.dismiss}
              </Button>
              <Button
                variant="solid"
                tone="critical"
                onPress={() => {
                  flushSync(() => popover.hide())
                  confirming.onPress?.()
                }}
              >
                {confirming.confirm.action}
              </Button>
            </div>
          </div>
        ),
        {
          placement: presentation === "default" ? "above" : "below",
          alignment:
            presentation === "profile" ||
            presentation === "row" ||
            presentation === "native"
              ? "end"
              : "start",
          offset: presentation === "profile" ? 12 : 4,
        },
      )}
    </>
  )
}

const HELD_PRESS_MS = 500
const HELD_PRESS_SLOP_PX = 10

type HeldPress = { readonly x: number; readonly y: number; readonly at: number }

const firstTouch = (event: TouchEvent) =>
  event.touches.length === 1 ? event.touches[0] : undefined

function useHeldPressKeepsMenu() {
  const press = useRef<HeldPress | undefined>(undefined)
  return useCallback((element: HTMLDivElement | null) => {
    if (element === null) return undefined
    const start = (event: TouchEvent) => {
      const touch = firstTouch(event)
      press.current =
        touch === undefined
          ? undefined
          : { x: touch.clientX, y: touch.clientY, at: event.timeStamp }
    }
    const move = (event: TouchEvent) => {
      const touch = firstTouch(event)
      const held = press.current
      if (
        held !== undefined &&
        (touch === undefined ||
          Math.abs(touch.clientX - held.x) > HELD_PRESS_SLOP_PX ||
          Math.abs(touch.clientY - held.y) > HELD_PRESS_SLOP_PX)
      )
        press.current = undefined
    }
    const end = (event: TouchEvent) => {
      const held = press.current
      press.current = undefined
      if (held !== undefined && event.timeStamp - held.at >= HELD_PRESS_MS)
        event.preventDefault()
    }
    const cancel = () => {
      press.current = undefined
    }
    element.addEventListener("touchstart", start, { passive: true })
    element.addEventListener("touchmove", move, { passive: true })
    element.addEventListener("touchend", end)
    element.addEventListener("touchcancel", cancel)
    return () => {
      element.removeEventListener("touchstart", start)
      element.removeEventListener("touchmove", move)
      element.removeEventListener("touchend", end)
      element.removeEventListener("touchcancel", cancel)
    }
  }, [])
}

export function PointerMenu({
  label,
  items,
  triggerXstyle,
  children,
}: {
  readonly label: string
  readonly items: ReadonlyArray<PointerMenuItem> | undefined
  readonly triggerXstyle?: stylex.StyleXStyles
  readonly children: ReactNode
}) {
  const keepMenuAfterHeldPress = useHeldPressKeepsMenu()
  if (items === undefined || items.length === 0) return children
  return (
    <ContextMenu
      ref={keepMenuAfterHeldPress}
      label={label}
      xstyle={menu.surface}
      triggerXstyle={triggerXstyle}
      menuContent={items.map((item) => (
        <ContextMenuItem
          key={item.id}
          icon={
            <span {...stylex.props(menu.itemIcon)}>
              <Icon name={item.icon} size={14} tone="inherit" />
            </span>
          }
          label={item.label}
          onClick={item.onPress}
          xstyle={menu.item}
        />
      ))}
    >
      {children}
    </ContextMenu>
  )
}
