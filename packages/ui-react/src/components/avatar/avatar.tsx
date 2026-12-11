import { styles as primitives } from "#internal/presentation/primitives.stylex"
import { styles as s0 } from "#components/avatar/avatar.stylex"
import * as stylex from "@stylexjs/stylex"
import { messageForegroundColor } from "@outer/design-contract"
import { OUTER_LOGO_URL, OuterLogo } from "#icons/outer-logo/outer-logo"

const firstLetter = (word: string) => Array.from(word)[0] ?? ""

const initialsOf = (name: string) => {
  const words = name.trim().split(/\s+/u)
  const first = words[0] ?? ""
  const last = words.length > 1 ? (words.at(-1) ?? "") : ""
  return `${firstLetter(first)}${firstLetter(last)}`.toLocaleUpperCase()
}

export function Avatar({
  name,
  src,
  size = "navigation",
  color,
  decorative = false,
  initials = false,
  selected = false,
  clear = false,
}: {
  readonly name: string
  readonly src?: string
  readonly size?:
    | "chip"
    | "small"
    | "mark"
    | "navigation"
    | "rail"
    | "message"
    | "author"
    | "large"
    | "identity"
    | "groupLarge"
    | "groupSmall"
    | "profile"
    | "profileCompact"
    | "pinned"
  readonly color?: string
  readonly decorative?: boolean
  readonly initials?: boolean
  readonly selected?: boolean
  readonly clear?: boolean
}) {
  const rail = size === "rail"
  const railImage = rail && src !== undefined && src !== OUTER_LOGO_URL
  const props = stylex.props(
    s0.avatar,
    src !== undefined && s0.avatarImage,
    src !== undefined && clear && s0.avatarClear,
    src === undefined &&
      color !== undefined &&
      s0.avatarColor(color, messageForegroundColor(color)),
    size === "chip" && s0.avatarChip,
    size === "small" && s0.avatarSmall,
    size === "mark" && s0.avatarMark,
    rail && s0.avatarRail,
    rail && !railImage && primitives.glassChip,
    rail && color !== undefined && s0.railTint(color),
    rail && selected && s0.railSelected,
    size === "message" && s0.avatarMessage,
    size === "author" && s0.avatarAuthor,
    size === "large" && s0.avatarLarge,
    size === "identity" && s0.avatarIdentity,
    size === "groupLarge" && s0.avatarGroupLarge,
    size === "groupSmall" && s0.avatarGroupSmall,
    size === "profile" && s0.avatarProfile,
    size === "profileCompact" && s0.avatarProfileCompact,
    size === "pinned" && s0.avatarPinned,
  )
  if (railImage)
    return (
      <span {...stylex.props(s0.railImage)}>
        <img {...props} src={src} alt={decorative ? "" : name} />
        <span {...stylex.props(primitives.glassChip, s0.railSheen)} />
      </span>
    )
  return src === undefined || src === OUTER_LOGO_URL ? (
    <span
      {...props}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
    >
      {src === OUTER_LOGO_URL ? (
        <OuterLogo size="100%" />
      ) : initials ? (
        initialsOf(name)
      ) : (
        firstLetter(name)
      )}
    </span>
  ) : (
    <img {...props} src={src} alt={decorative ? "" : name} />
  )
}
