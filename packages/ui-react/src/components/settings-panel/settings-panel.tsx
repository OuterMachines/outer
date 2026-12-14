import { styles as s0 } from "#components/settings-panel/settings-panel.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useState } from "react"
import { Avatar } from "#components/avatar/avatar"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import {
  observeSectionMoves,
  SECTION_HOLDS,
  SECTION_LABEL,
  SECTION_MOTION,
  sectionMotionKeys,
} from "#components/settings-panel/section-motion"
import { IconButton } from "#components/icon-button/icon-button"
import { SearchField } from "#components/search-field/search-field"
import { type UiIconName } from "#icons/types"
import { Text } from "#components/text/text"
import {
  SegmentedControl,
  type SegmentedControlSegment,
} from "#components/segmented-control/segmented-control"

export function SettingsPanel({
  label,
  title,
  onClose,
  action,
  identity,
  children,
  footer,
  width,
  segments,
  back,
  settings,
}: {
  readonly label: string
  readonly title: string
  readonly width?: number
  /** Replaces the title with a switcher between the panel's views. */
  readonly segments?: {
    readonly items: ReadonlyArray<SegmentedControlSegment>
    readonly selected: string
    readonly onSelect: (id: string) => void
  }
  readonly onClose: () => void
  readonly settings?: {
    readonly selected: boolean
    readonly onPress: () => void
  }
  /** A drilled-in view: the leading control returns instead of closing. */
  readonly back?: { readonly label: string; readonly onPress: () => void }
  readonly action?: { readonly label: string; readonly onPress: () => void }
  readonly identity?: {
    readonly name: string
    readonly description?: string
    readonly avatar?: string
    readonly avatarControl?: ReactNode
    readonly profileControl?: ReactNode
    readonly onPress?: () => void
  }
  readonly children: ReactNode
  readonly footer?: { readonly label: string; readonly value: string }
}) {
  const IdentityContainer = identity?.onPress ? "button" : "div"
  return (
    <aside
      {...stylex.props(
        p0.floatingCard,
        s0.panel,
        width !== undefined && s0.sized(width),
      )}
      aria-label={label}
    >
      <header {...stylex.props(s0.header)}>
        <span
          {...stylex.props(s0.headerDragLayer)}
          aria-hidden="true"
          data-outer-window-drag-layer="settings-panel-header"
        />
        {back !== undefined ? (
          <IconButton
            icon="back"
            label={back.label}
            round
            material
            onPress={back.onPress}
          />
        ) : settings !== undefined ? (
          <IconButton
            icon="settings"
            label="Settings"
            pressed={settings.selected}
            onPress={settings.onPress}
            round
            material
          />
        ) : action !== undefined ? (
          <Button variant="ghost" onPress={action.onPress}>
            {action.label}
          </Button>
        ) : (
          <span {...stylex.props(s0.headerSpacer)} aria-hidden="true" />
        )}
        <div {...stylex.props(s0.headerTitle)}>
          {identity !== undefined ? null : segments === undefined ? (
            <Text size="caption" strong truncate>
              {title}
            </Text>
          ) : (
            <SegmentedControl
              label={title}
              segments={segments.items}
              selected={segments.selected}
              onSelect={segments.onSelect}
            />
          )}
        </div>
        <IconButton
          icon="close"
          label="Close"
          round
          material
          onPress={onClose}
        />
      </header>
      {identity === undefined ? null : (
        <IdentityContainer
          {...stylex.props(s0.identity, !identity.onPress && s0.staticIdentity)}
          type={identity.onPress ? "button" : undefined}
          onClick={identity.onPress}
        >
          {identity.profileControl ?? identity.avatarControl ?? (
            <Avatar
              name={identity.name}
              src={identity.avatar}
              size="profile"
              decorative
            />
          )}
          {identity.profileControl !== undefined &&
          identity.description === undefined ? null : (
            <span {...stylex.props(s0.identityCopy)}>
              {identity.profileControl === undefined ? (
                <span {...stylex.props(s0.identityName)}>{identity.name}</span>
              ) : null}
              {identity.description === undefined ? null : (
                <Text size="body" tone="subtle">
                  {identity.description}
                </Text>
              )}
            </span>
          )}
          {identity.onPress ? (
            <Icon name="chevron" size={14} tone="subtle" />
          ) : null}
        </IdentityContainer>
      )}
      {identity !== undefined && segments !== undefined ? (
        <div {...stylex.props(s0.segments)}>
          <SegmentedControl
            label={title}
            segments={segments.items}
            selected={segments.selected}
            onSelect={segments.onSelect}
            presentation="icons"
          />
        </div>
      ) : null}
      <div {...stylex.props(s0.body)}>{children}</div>
      {footer === undefined ? null : (
        <footer {...stylex.props(s0.footer)}>
          <span {...stylex.props(s0.footerDot)} aria-hidden="true" />
          <span {...stylex.props(s0.footerLabel)}>
            <Text size="micro" tone="muted" truncate>
              {footer.label}
            </Text>
          </span>
          <Text size="micro" strong>
            {footer.value}
          </Text>
        </footer>
      )}
    </aside>
  )
}

export function SettingsPanelSurface({
  label,
  width,
  children,
}: {
  readonly label: string
  readonly width?: number
  readonly children: ReactNode
}) {
  return (
    <aside
      {...stylex.props(
        p0.floatingCard,
        s0.panel,
        s0.surface,
        width !== undefined && s0.sized(width),
      )}
      aria-label={label}
    >
      {children}
    </aside>
  )
}

export type SettingsPanelSearchAction = {
  readonly icon: UiIconName
  readonly label: string
  readonly onPress: () => void
}

export function SettingsPanelSearch({
  label,
  value,
  onValueChange,
  action,
}: {
  readonly label: string
  readonly value: string
  readonly onValueChange: (value: string) => void
  readonly action?: SettingsPanelSearchAction
}) {
  return (
    <div {...stylex.props(s0.search)}>
      <div {...stylex.props(s0.searchField)}>
        <SearchField
          presentation="glass"
          label={label}
          value={value}
          onValueChange={onValueChange}
        />
      </div>
      {action === undefined ? null : (
        <IconButton
          icon={action.icon}
          label={action.label}
          round
          material
          onPress={action.onPress}
        />
      )}
    </div>
  )
}

export type SettingsPanelSectionItem = {
  readonly id: string
  readonly content: ReactNode
}

const observeSections = observeSectionMoves(
  (stylex.props(s0.travelling).className ?? "")
    .split(" ")
    .filter((name) => name !== ""),
)

export function SettingsPanelSections({
  children,
}: {
  readonly children: ReactNode
}) {
  return (
    <div ref={observeSections} {...stylex.props(s0.sections)}>
      {children}
    </div>
  )
}

const rowsReached = new WeakSet<Element>()
const reachedEnd =
  (onReachEnd: () => void) => (element: HTMLElement | null) => {
    if (element === null) return undefined
    const observer = new IntersectionObserver((entries) => {
      if (
        rowsReached.has(element) ||
        !entries.some((entry) => entry.isIntersecting)
      )
        return
      rowsReached.add(element)
      onReachEnd()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }

export function SettingsPanelSection({
  label,
  hint,
  defaultOpen = true,
  onOpenChange,
  items,
  count,
  onReachEnd,
}: {
  readonly label: string
  readonly hint?: string
  readonly defaultOpen?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly items: ReadonlyArray<SettingsPanelSectionItem>
  readonly count?: number
  readonly onReachEnd?: () => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section
      {...stylex.props(s0.section)}
      aria-label={label}
      {...{
        [SECTION_LABEL]: label,
        [SECTION_HOLDS]: items.map((item) => item.id).join(" "),
      }}
    >
      <button
        type="button"
        {...stylex.props(s0.sectionHeader, stylex.defaultMarker())}
        {...{ [SECTION_MOTION]: sectionMotionKeys.heading(label) }}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          onOpenChange?.(!open)
        }}
      >
        <span>{label}</span>
        <span {...stylex.props(s0.sectionCount)}>{count ?? items.length}</span>
        <span
          {...stylex.props(s0.sectionChevron, !open && s0.sectionChevronShown)}
        >
          <Icon
            name={open ? "chevron-down" : "chevron"}
            size={12}
            tone="inherit"
          />
        </span>
      </button>
      {!open ? null : items.length === 0 && hint !== undefined ? (
        <p
          {...stylex.props(s0.sectionHint)}
          {...{ [SECTION_MOTION]: sectionMotionKeys.hint(label) }}
        >
          {hint}
        </p>
      ) : (
        items.map((item, index) => (
          <div
            key={item.id}
            ref={
              onReachEnd !== undefined && index === items.length - 1
                ? reachedEnd(onReachEnd)
                : undefined
            }
            {...{ [SECTION_MOTION]: sectionMotionKeys.item(item.id) }}
          >
            {item.content}
          </div>
        ))
      )}
    </section>
  )
}
