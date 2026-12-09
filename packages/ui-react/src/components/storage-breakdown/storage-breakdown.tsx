import { styles as s0 } from "#components/storage-breakdown/storage-breakdown.stylex"
import * as stylex from "@stylexjs/stylex"
import { useState } from "react"
import { Disclosure } from "#components/disclosure/disclosure"
import { IconButton } from "#components/icon-button/icon-button"
import { SettingsGroup } from "#components/settings-group/settings-group"
import {
  SettingsGroupSkeleton,
  SettingsSkeleton,
  SettingsSkeletonBar,
} from "#components/settings-skeleton/settings-skeleton"
import { Text } from "#components/text/text"

export type StorageBreakdownSectionId =
  | "tasks"
  | "spaces"
  | "runtime"
  | "caches"

export interface StorageBreakdownPart {
  readonly label: string
  readonly detail?: string
  readonly bytes: number
}

export interface StorageBreakdownSection {
  readonly id: StorageBreakdownSectionId
  readonly label: string
  readonly summary: string
  readonly bytes: number
  readonly parts: ReadonlyArray<StorageBreakdownPart>
}

export type StorageBreakdownState =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "measured"
      readonly totalBytes: number
      readonly measuredAt: string
      readonly sections: ReadonlyArray<StorageBreakdownSection>
    }

const UNITS = ["bytes", "KB", "MB", "GB", "TB"] as const

export const formatStorageBytes = (bytes: number) => {
  if (bytes < 1000) return bytes === 1 ? "1 byte" : `${bytes} bytes`
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000
    unit += 1
  }
  const digits = value >= 100 ? 0 : 1
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}

const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
})

const SHADES = [1, 0.8, 0.64, 0.52, 0.42, 0.34]

const shadeOf = (index: number) =>
  SHADES[Math.min(index, SHADES.length - 1)] ?? 0.34

const shareLabel = (bytes: number, total: number) => {
  const share = total > 0 ? bytes / total : 0
  return share > 0 && share < 0.01 ? "Under 1%" : percent.format(share)
}

const measuredLabel = (instant: string, now: number) => {
  const parsed = Date.parse(instant)
  if (Number.isNaN(parsed)) return "Measured just now."
  const minutes = Math.max(0, Math.floor((now - parsed) / 60_000))
  if (minutes < 1) return "Measured just now."
  if (minutes < 60)
    return `Measured ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago.`
  const hours = Math.floor(minutes / 60)
  return `Measured ${hours} ${hours === 1 ? "hour" : "hours"} ago.`
}

const Swatch = ({
  id,
  shade = 1,
}: {
  readonly id: StorageBreakdownSectionId
  readonly shade?: number
}) => (
  <span
    aria-hidden="true"
    {...stylex.props(s0.swatch, s0[id], shade < 1 && s0.shade(shade))}
  />
)

const StorageSection = ({
  section,
  total,
}: {
  readonly section: StorageBreakdownSection
  readonly total: number
}) => {
  const [open, setOpen] = useState(false)
  return (
    <div {...stylex.props(s0.section)}>
      <div {...stylex.props(s0.sectionHeader)}>
        <Swatch id={section.id} />
        <span {...stylex.props(s0.grow)}>
          <Text size="label" strong>
            {section.label}
          </Text>
        </span>
        <span {...stylex.props(s0.figure)}>
          <Text size="label">{formatStorageBytes(section.bytes)}</Text>
        </span>
      </div>
      <Text size="caption" tone="subtle">
        {total > 0
          ? `${shareLabel(section.bytes, total)} of the space used. ${section.summary}`
          : section.summary}
      </Text>
      {section.parts.length === 0 ? null : (
        <Disclosure
          label="Details"
          variant="plain"
          open={open}
          onOpenChange={setOpen}
        >
          <div {...stylex.props(s0.details)}>
            <div {...stylex.props(s0.bar, s0.thinBar)} aria-hidden="true">
              {section.parts.map((entry, index) => (
                <span
                  key={`${entry.label}:${entry.detail ?? ""}:${index}`}
                  {...stylex.props(
                    s0.segment(
                      section.bytes > 0 ? entry.bytes / section.bytes : 0,
                    ),
                    s0[section.id],
                    index > 0 && s0.shade(shadeOf(index)),
                  )}
                />
              ))}
            </div>
            <ul {...stylex.props(s0.parts)}>
              {section.parts.map((entry, index) => (
                <li
                  key={`${entry.label}:${entry.detail ?? ""}:${index}`}
                  {...stylex.props(s0.part)}
                >
                  <Swatch id={section.id} shade={shadeOf(index)} />
                  <span {...stylex.props(s0.partLabel)}>
                    <Text size="caption">{entry.label}</Text>
                    {entry.detail === undefined ? null : (
                      <Text size="caption" tone="subtle">
                        {` · ${entry.detail}`}
                      </Text>
                    )}
                  </span>
                  <span {...stylex.props(s0.figure)}>
                    <Text size="caption" tone="muted">
                      {formatStorageBytes(entry.bytes)}
                    </Text>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Disclosure>
      )}
    </div>
  )
}

const SKELETON_LEGEND = ["56px", "48px", "104px", "88px"] as const
const SKELETON_SECTIONS = [
  { title: "64px", summary: "72%" },
  { title: "56px", summary: "58%" },
] as const

function StorageBreakdownSkeletonBody() {
  return (
    <div>
      <div {...stylex.props(s0.summary)}>
        <div {...stylex.props(s0.skeletonTotal)}>
          <SettingsSkeletonBar width="88px" height={8} />
          <SettingsSkeletonBar width="96px" height={20} />
        </div>
        <SettingsSkeletonBar width="100%" height={8} />
        <div {...stylex.props(s0.legend)}>
          {SKELETON_LEGEND.map((width) => (
            <span key={width} {...stylex.props(s0.legendItem)}>
              <SettingsSkeletonBar width="10px" height={10} />
              <SettingsSkeletonBar width={width} height={8} />
            </span>
          ))}
        </div>
        <SettingsSkeletonBar width="54%" height={7} />
      </div>
      {SKELETON_SECTIONS.map((section) => (
        <div key={section.title} {...stylex.props(s0.section)}>
          <div {...stylex.props(s0.sectionHeader)}>
            <SettingsSkeletonBar width="10px" height={10} />
            <span {...stylex.props(s0.grow)}>
              <SettingsSkeletonBar width={section.title} height={10} />
            </span>
            <SettingsSkeletonBar width="48px" height={10} />
          </div>
          <SettingsSkeletonBar width={section.summary} height={8} />
        </div>
      ))}
    </div>
  )
}

export function StorageBreakdownSkeleton() {
  return (
    <SettingsGroupSkeleton>
      <StorageBreakdownSkeletonBody />
    </SettingsGroupSkeleton>
  )
}

export function StorageBreakdown({
  label,
  state,
  refreshing,
  onRefresh,
}: {
  readonly label: string
  readonly state: StorageBreakdownState
  readonly refreshing: boolean
  readonly onRefresh: () => void
}) {
  const [now] = useState(() => Date.now())
  const action = (
    <IconButton
      icon="refresh"
      label={refreshing ? "Measuring storage" : "Refresh storage"}
      size="compact"
      disabled={refreshing || state.kind === "loading"}
      onPress={onRefresh}
    />
  )
  if (state.kind === "loading")
    return (
      <SettingsGroup label={label} variant="page" action={action}>
        <SettingsSkeleton label="Measuring how much space Outer takes on this computer">
          <StorageBreakdownSkeletonBody />
        </SettingsSkeleton>
      </SettingsGroup>
    )
  if (state.kind === "unavailable")
    return (
      <SettingsGroup label={label} variant="page" action={action}>
        <div {...stylex.props(s0.message)} role="alert">
          <Text size="caption" tone="subtle">
            {state.message}
          </Text>
        </div>
      </SettingsGroup>
    )
  const total = state.totalBytes
  return (
    <SettingsGroup label={label} variant="page" action={action}>
      <div {...stylex.props(s0.summary)}>
        <div {...stylex.props(s0.total)}>
          <Text size="micro" tone="subtle">
            Disk space used
          </Text>
          <span {...stylex.props(s0.totalValue)}>
            <Text size="title" strong>
              {formatStorageBytes(total)}
            </Text>
          </span>
        </div>
        <div {...stylex.props(s0.bar)} aria-hidden="true">
          {state.sections.map((section) => (
            <span
              key={section.id}
              {...stylex.props(
                s0.segment(total > 0 ? section.bytes / total : 0),
                s0[section.id],
              )}
            />
          ))}
        </div>
        <ul {...stylex.props(s0.legend)}>
          {state.sections.map((section) => (
            <li key={section.id} {...stylex.props(s0.legendItem)}>
              <Swatch id={section.id} />
              <Text size="caption">{section.label}</Text>
              <Text size="caption" tone="subtle">
                {formatStorageBytes(section.bytes)}
              </Text>
            </li>
          ))}
        </ul>
        <Text size="micro" tone="subtle">
          {`${measuredLabel(state.measuredAt, now)} A file cloned from another counts in full, so removing it can free less.`}
        </Text>
      </div>
      {state.sections.map((section) => (
        <StorageSection key={section.id} section={section} total={total} />
      ))}
    </SettingsGroup>
  )
}
