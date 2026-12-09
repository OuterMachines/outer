import { styles as s0 } from "#components/root-row/root-row.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import {
  PopupMenu,
  type PopupMenuItem,
} from "#components/popup-menu/popup-menu"
import { RunningIcon } from "#icons/running/running"
import { type UiIconName } from "#icons/types"
import { OuterLogo } from "#icons/outer-logo/outer-logo"
import { type ReactNode, useState } from "react"
import { usePluginImageSource } from "#components/plugin-image-origin/plugin-image-origin"

export type RootRowStatus =
  | "running"
  | "finished"
  | "waiting"
  | "up_to_date"
  | "stopped"
  | "finishing"
  | "done"
  | "watching"
  | "failed"
  | "canceled"
  | "expired"

const statusIcon = (status: RootRowStatus): UiIconName =>
  status === "running" || status === "finishing"
    ? "running"
    : status === "finished" || status === "up_to_date" || status === "done"
      ? "check"
      : status === "failed"
        ? "alert"
        : status === "canceled" || status === "stopped"
          ? "close"
          : "clock"

const nearBlack = "clamp(0, (0.4 - l) * 1000, 1)"
const tileFill = (color: string) =>
  `light-dark(oklch(from ${color} calc(min(l, 0.64) + ${nearBlack} * (1 - min(l, 0.64))) calc(c * (1 - ${nearBlack})) h), oklch(from ${color} min(l, 0.66) c h))`
const tileGlyph = (color: string) =>
  `light-dark(oklch(from ${color} calc(1 - ${nearBlack} * (1 - l)) calc(c * ${nearBlack}) h), white)`

export function RootRow({
  title,
  detail,
  elapsed,
  status = "running",
  icon,
  iconColor,
  image,
  badge,
  pending = false,
  dimmed = false,
  onPress,
  menu,
}: {
  readonly title: string
  readonly detail: string
  readonly elapsed: string
  readonly status?: RootRowStatus
  readonly icon?: UiIconName
  readonly iconColor?: string
  readonly image?: string
  readonly badge?: ReactNode
  readonly pending?: boolean
  readonly dimmed?: boolean
  readonly onPress?: () => void
  readonly menu?: {
    readonly label: string
    readonly items: ReadonlyArray<PopupMenuItem>
  }
}) {
  const [failedImage, setFailedImage] = useState<string>()
  const [menuOpen, setMenuOpen] = useState(false)
  const resolvedImage = usePluginImageSource(image)
  const imageSource = resolvedImage !== failedImage ? resolvedImage : undefined
  const showsImage = !pending && image !== "outer" && imageSource !== undefined
  const failed = icon === undefined && status === "failed"
  const tinted = !failed && !showsImage && iconColor !== undefined
  const content = (
    <>
      <span
        {...stylex.props(
          s0.tile,
          tinted && s0.tileFill(tileFill(iconColor), tileGlyph(iconColor)),
          failed && s0.tileFailed,
          showsImage && s0.tileImage,
          dimmed && s0.dimmed,
        )}
      >
        {pending ? (
          <RunningIcon size={14} tone="inherit" />
        ) : image === "outer" ? (
          <OuterLogo size={16} color="currentColor" />
        ) : imageSource === undefined ? (
          <Icon name={icon ?? statusIcon(status)} size={14} tone="inherit" />
        ) : (
          <img
            {...stylex.props(s0.image)}
            src={imageSource}
            alt=""
            draggable={false}
            onError={() => setFailedImage(imageSource)}
          />
        )}
      </span>
      <span {...stylex.props(s0.copy, dimmed && s0.dimmed)}>
        <span
          {...stylex.props(
            s0.heading,
            menu !== undefined &&
              (badge === undefined
                ? s0.headingBesideMenu
                : s0.headingBesideTouchMenu),
            menuOpen && badge === undefined && s0.headingBesideOpenMenu,
          )}
        >
          <span {...stylex.props(s0.title)}>{title}</span>
          {badge === undefined ? null : (
            <span
              {...stylex.props(
                s0.badge,
                menu !== undefined && s0.badgeUnderMenu,
                menuOpen && s0.badgeUnderOpenMenu,
              )}
            >
              {badge}
            </span>
          )}
        </span>
        <span {...stylex.props(s0.meta)}>
          <span {...stylex.props(s0.detail)}>{detail}</span>
          {elapsed === "" ? null : (
            <span {...stylex.props(s0.elapsed)}>{elapsed}</span>
          )}
        </span>
      </span>
    </>
  )
  const label = [title, detail, elapsed]
    .filter((part) => part !== undefined && part !== "")
    .join(", ")
  const row =
    onPress === undefined ? (
      <div {...stylex.props(s0.row, s0.still)}>{content}</div>
    ) : (
      <button
        {...stylex.props(
          s0.row,
          menu !== undefined && s0.rowWithMenu,
          menuOpen && s0.rowWithOpenMenu,
        )}
        type="button"
        aria-label={label}
        data-outer-tasktree-status={status}
        onClick={onPress}
      >
        {content}
      </button>
    )
  if (menu === undefined) return row
  return (
    <div {...stylex.props(s0.menuRow, stylex.defaultMarker())}>
      {row}
      <span {...stylex.props(s0.menuTrigger, menuOpen && s0.menuTriggerOpen)}>
        <PopupMenu
          label={menu.label}
          triggerLabel="More"
          triggerIcon="more"
          items={menu.items}
          presentation="row"
          onOpenChange={setMenuOpen}
        />
      </span>
    </div>
  )
}

export function RootRowsLoading({
  label,
  count = 3,
}: {
  readonly label: string
  readonly count?: number
}) {
  return (
    <div
      role="status"
      aria-label={label}
      aria-busy="true"
      {...stylex.props(s0.loading)}
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          {...stylex.props(s0.row, s0.still, s0.placeholder)}
        >
          <span {...stylex.props(s0.tile)} />
          <span {...stylex.props(s0.copy)}>
            <span {...stylex.props(s0.bar, s0.barTitle)} />
            <span {...stylex.props(s0.bar, s0.barDetail)} />
          </span>
        </div>
      ))}
    </div>
  )
}
