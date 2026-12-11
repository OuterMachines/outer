import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"
import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { styles as s } from "#components/outer-updates-dialog/outer-updates-dialog.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useId } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { ProgressBar } from "#components/progress-bar/progress-bar"
import { RunningIcon } from "#icons/running/running"

export type OuterUpdateComputerKind = "laptop" | "desktop" | "cloud" | "gpu"

export type OuterUpdateComputerStatus =
  | "available"
  | "checking"
  | "requested"
  | "downloading"
  | "preparing"
  | "restarting"
  | "downloaded"
  | "failed"
  | "current"
  | "offline"
  | "unavailable"

export type OuterUpdateComputerItem = {
  readonly id: string
  readonly name: string
  readonly kind: OuterUpdateComputerKind
  readonly thisComputer: boolean
  readonly host?: boolean
  readonly platform: string
  readonly currentVersion?: string
  readonly targetVersion?: string
  readonly status: OuterUpdateComputerStatus
  readonly downloadPercent?: number
  readonly note?: string
  readonly noteTone?: "subtle" | "attention" | "critical"
  readonly actionLabel?: string
  readonly actionDisabled?: boolean
}

const COMPUTER_ICON = {
  laptop: "laptop",
  desktop: "tablet",
  cloud: "cloud",
  gpu: "chip",
} satisfies Readonly<
  Record<OuterUpdateComputerKind, "laptop" | "tablet" | "cloud" | "chip">
>

const isActionable = (computer: OuterUpdateComputerItem) =>
  (computer.status === "available" || computer.status === "failed") &&
  computer.actionDisabled !== true

const isInProgress = (computer: OuterUpdateComputerItem) =>
  computer.status === "checking" ||
  computer.status === "requested" ||
  computer.status === "downloading" ||
  computer.status === "preparing" ||
  computer.status === "restarting"

const needsAttention = (computer: OuterUpdateComputerItem) =>
  isActionable(computer) || computer.status === "downloaded"

const computerProgressOf = (computer: OuterUpdateComputerItem): number => {
  switch (computer.status) {
    case "current":
    case "downloaded":
      return 100
    case "preparing":
      return 95
    case "restarting":
      return 90
    case "downloading":
      return Math.min(99, Math.max(4, computer.downloadPercent ?? 12))
    case "requested":
    case "checking":
      return 8
    case "available":
    case "failed":
    case "offline":
    case "unavailable":
      return 0
    default:
      return computer.status satisfies never
  }
}

export const outerUpdatesAggregatePercent = (
  computers: ReadonlyArray<OuterUpdateComputerItem>,
): number => {
  const online = computers.filter(
    (computer) =>
      computer.status !== "offline" && computer.status !== "unavailable",
  )
  if (online.length === 0) return 0
  const total = online.reduce(
    (sum, computer) => sum + computerProgressOf(computer),
    0,
  )
  return Math.round(total / online.length)
}

const versionMetaOf = (
  computer: OuterUpdateComputerItem,
): string | undefined => {
  if (computer.status === "current") {
    return computer.currentVersion === undefined
      ? undefined
      : `Outer ${computer.currentVersion}`
  }
  if (
    computer.currentVersion !== undefined &&
    computer.targetVersion !== undefined &&
    computer.currentVersion !== computer.targetVersion
  ) {
    return `${computer.currentVersion} → ${computer.targetVersion}`
  }
  if (computer.currentVersion !== undefined) {
    return `Outer ${computer.currentVersion}`
  }
  return computer.targetVersion === undefined
    ? undefined
    : `Outer ${computer.targetVersion}`
}

function ComputerUpdateStatusControl({
  computer,
  busy,
  onUpdateComputer,
  onRestartThisComputer,
}: {
  readonly computer: OuterUpdateComputerItem
  readonly busy: boolean
  readonly onUpdateComputer: (computerId: string) => void
  readonly onRestartThisComputer?: () => void
}) {
  switch (computer.status) {
    case "current":
      return (
        <span {...stylex.props(s.pill, s.pillPositive)}>
          <Icon name="check" size={12} tone="inherit" />
          <span>Up to date</span>
        </span>
      )
    case "offline":
      return <span {...stylex.props(s.pill)}>Offline</span>
    case "unavailable":
      return <span {...stylex.props(s.pill)}>Manual update</span>
    case "checking":
      return (
        <div {...stylex.props(s.progressColumn)}>
          <span {...stylex.props(s.progressCaption)}>
            <RunningIcon size={12} tone="inherit" />
            <span>Checking…</span>
          </span>
          <ProgressBar
            indeterminate
            width={112}
            label={`Checking ${computer.name} for updates`}
          />
        </div>
      )
    case "requested":
      return (
        <div {...stylex.props(s.progressColumn)}>
          <span {...stylex.props(s.progressCaption)}>
            <RunningIcon size={12} tone="inherit" />
            <span>Asking…</span>
          </span>
          <ProgressBar
            indeterminate
            width={112}
            label={`Asking ${computer.name} to update`}
          />
        </div>
      )
    case "downloading": {
      const percent = computer.downloadPercent
      const knownPercent = percent !== undefined && percent > 0 && percent < 100
      return (
        <div {...stylex.props(s.progressColumn)}>
          <span {...stylex.props(s.progressCaption, s.progressCaptionStrong)}>
            {knownPercent
              ? `Downloading ${Math.round(percent)}%`
              : "Downloading…"}
          </span>
          <ProgressBar
            value={knownPercent ? percent : 0}
            indeterminate={!knownPercent}
            width={112}
            label={`Downloading update on ${computer.name}`}
          />
        </div>
      )
    }
    case "preparing":
      return (
        <div {...stylex.props(s.progressColumn)}>
          <span {...stylex.props(s.progressCaption, s.progressCaptionStrong)}>
            <RunningIcon size={12} tone="inherit" />
            <span>Preparing…</span>
          </span>
          <ProgressBar
            value={100}
            width={112}
            label={`Preparing update on ${computer.name}`}
          />
        </div>
      )
    case "restarting":
      return (
        <div {...stylex.props(s.progressColumn)}>
          <span {...stylex.props(s.progressCaption, s.progressCaptionAccent)}>
            <RunningIcon size={12} tone="inherit" />
            <span>Restarting…</span>
          </span>
          <ProgressBar
            indeterminate
            width={112}
            label={`Restarting ${computer.name}`}
          />
        </div>
      )
    case "downloaded":
      return (
        <>
          <span {...stylex.props(s.pill, s.pillAccent)}>Ready</span>
          {computer.thisComputer && onRestartThisComputer !== undefined ? (
            <Button
              size="settings"
              variant="native"
              disabled={busy}
              onPress={onRestartThisComputer}
            >
              Restart
            </Button>
          ) : null}
        </>
      )
    case "failed":
      return (
        <>
          <span {...stylex.props(s.pill, s.pillCritical)}>
            <Icon name="alert" size={12} tone="inherit" />
            <span>Failed</span>
          </span>
          {computer.actionDisabled === true ? null : (
            <Button
              size="settings"
              variant="native"
              disabled={busy}
              onPress={() => onUpdateComputer(computer.id)}
            >
              {computer.actionLabel ?? "Retry"}
            </Button>
          )}
        </>
      )
    case "available":
      return computer.actionDisabled === true ? (
        <span {...stylex.props(s.pill, s.pillAttention)}>Needs update</span>
      ) : (
        <Button
          size="settings"
          variant="native"
          disabled={busy}
          onPress={() => onUpdateComputer(computer.id)}
        >
          {computer.actionLabel ?? "Update"}
        </Button>
      )
    default:
      return computer.status satisfies never
  }
}

export function OuterUpdatesDialog({
  open,
  targetVersion,
  computers,
  busy = false,
  checking = false,
  error,
  onClose,
  onCheckAll,
  onUpdateComputer,
  onUpdateAll,
  onRestartThisComputer,
}: {
  readonly open: boolean
  readonly targetVersion?: string
  readonly computers: ReadonlyArray<OuterUpdateComputerItem>
  readonly busy?: boolean
  readonly checking?: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onCheckAll?: () => void
  readonly onUpdateComputer: (computerId: string) => void
  readonly onUpdateAll: () => void
  readonly onRestartThisComputer?: () => void
}) {
  const id = useId()
  const [bodyRef, bodyEdges] = useScrollEdges<HTMLDivElement>()
  const thisComputer = computers.find((computer) => computer.thisComputer)
  const thisDownloaded = thisComputer?.status === "downloaded"
  const actionable = computers.filter(isActionable)
  const inProgress = computers.filter(isInProgress)
  const failed = computers.filter((computer) => computer.status === "failed")
  const offline = computers.filter((computer) => computer.status === "offline")
  const online = computers.filter(
    (computer) =>
      computer.status !== "offline" && computer.status !== "unavailable",
  )
  const readyCount = online.filter(
    (computer) =>
      computer.status === "current" || computer.status === "downloaded",
  ).length
  const dueCount = computers.filter(needsAttention).length
  const anyRunning = inProgress.length > 0
  const allDone = dueCount === 0 && !anyRunning
  const aggregatePercent = outerUpdatesAggregatePercent(computers)
  const showAggregateBar = anyRunning || (readyCount > 0 && failed.length > 0)
  const versionSuffix =
    targetVersion === undefined ? "" : ` to ${targetVersion}`
  const title = allDone
    ? targetVersion === undefined
      ? "Outer is up to date"
      : `Outer ${targetVersion} is up to date`
    : anyRunning
      ? `Updating Outer${versionSuffix}`
      : `Update Outer${versionSuffix}`
  const description = allDone
    ? offline.length > 0
      ? "Every online computer is up to date."
      : `All ${computers.length} ${computers.length === 1 ? "computer is" : "computers are"} running the newest Outer.`
    : anyRunning
      ? "Each computer downloads and restarts on its own. You can close this window and keep working."
      : `${dueCount} ${dueCount === 1 ? "computer has" : "computers have"} an update. Paired computers update on their own; this computer restarts only when you’re ready.`
  const onlyOthersActionable =
    thisDownloaded &&
    actionable.length > 0 &&
    actionable.every((computer) => !computer.thisComputer)
  const updateAllLabel = onlyOthersActionable
    ? actionable.length === 1
      ? `Update ${actionable[0]?.name ?? "other computer"}`
      : `Update ${actionable.length} other computers`
    : actionable.length > 1
      ? `Update all (${actionable.length})`
      : actionable.length === 1
        ? `Update ${actionable[0]?.name ?? "computer"}`
        : "Update"
  const othersStillPending = computers.some(
    (computer) =>
      !computer.thisComputer &&
      (isActionable(computer) || isInProgress(computer)),
  )

  return (
    <Dialog
      isOpen={open}
      onOpenChange={(nextOpen: boolean) => {
        if (!nextOpen) onClose()
      }}
      purpose="info"
      padding={0}
      width={520}
      maxHeight="min(680px, calc(100dvh - 48px))"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.shell)} aria-busy={busy || undefined}>
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={`${id}-title`} {...stylex.props(s.title)}>
              {title}
            </h2>
            <p id={`${id}-description`} {...stylex.props(s.description)}>
              {description}
            </p>
          </div>
          <div {...stylex.props(s.headerActions)}>
            {onCheckAll !== undefined && !anyRunning ? (
              <IconButton
                icon="refresh"
                label={checking ? "Checking for updates" : "Check for updates"}
                native
                round
                size="compact"
                disabled={busy || checking}
                onPress={onCheckAll}
              />
            ) : null}
            <IconButton
              icon="close"
              label="Close updates"
              round
              material
              onPress={onClose}
            />
          </div>
        </header>

        <div ref={bodyRef} {...stylex.props(s.body, scrollEdgeFade(bodyEdges))}>
          {showAggregateBar ? (
            <div {...stylex.props(s.summaryCard)}>
              <div {...stylex.props(s.summaryHeader)}>
                <span {...stylex.props(s.summaryTitle)}>
                  {anyRunning
                    ? `Updating ${inProgress.length} ${inProgress.length === 1 ? "computer" : "computers"}…`
                    : `${readyCount} of ${online.length} ${online.length === 1 ? "computer" : "computers"} ready`}
                </span>
                <span {...stylex.props(s.summaryPercent)}>
                  {aggregatePercent}%
                </span>
              </div>
              <ProgressBar
                value={aggregatePercent}
                fullWidth
                tone={
                  failed.length > 0 && !anyRunning
                    ? "critical"
                    : allDone
                      ? "positive"
                      : "accent"
                }
                label="Overall update progress"
              />
            </div>
          ) : null}

          <div {...stylex.props(s.listCard)}>
            {computers.map((computer) => {
              const meta = [
                computer.host ? "Host" : undefined,
                computer.platform,
                versionMetaOf(computer),
              ]
                .filter((part) => part !== undefined && part !== "")
                .join(" · ")
              return (
                <div
                  key={computer.id}
                  {...stylex.props(
                    s.row,
                    computer.status === "offline" && s.rowOffline,
                  )}
                >
                  <div {...stylex.props(s.rowLeft)}>
                    <span {...stylex.props(s.iconTile)} aria-hidden="true">
                      <Icon
                        name={COMPUTER_ICON[computer.kind]}
                        size={16}
                        tone="inherit"
                      />
                    </span>
                    <div {...stylex.props(s.rowCopy)}>
                      <div {...stylex.props(s.nameLine)}>
                        <span {...stylex.props(s.name)}>{computer.name}</span>
                        {computer.thisComputer ? (
                          <span {...stylex.props(s.thisBadge)}>
                            This computer
                          </span>
                        ) : null}
                      </div>
                      <span {...stylex.props(s.meta)}>{meta}</span>
                      {computer.note === undefined ? null : (
                        <p
                          {...stylex.props(
                            s.note,
                            computer.noteTone === "attention" &&
                              s.noteAttention,
                            computer.noteTone === "critical" && s.noteCritical,
                          )}
                        >
                          {computer.note}
                        </p>
                      )}
                    </div>
                  </div>
                  <div {...stylex.props(s.rowRight)}>
                    <ComputerUpdateStatusControl
                      computer={computer}
                      busy={busy}
                      onUpdateComputer={onUpdateComputer}
                      onRestartThisComputer={onRestartThisComputer}
                    />
                  </div>
                </div>
              )
            })}
          </div>

          {thisDownloaded &&
          othersStillPending &&
          thisComputer !== undefined ? (
            <div {...stylex.props(s.notice)}>
              <span {...stylex.props(s.noticeIcon)} aria-hidden="true">
                <Icon name="download" size={14} tone="inherit" />
              </span>
              <span>
                <span {...stylex.props(s.noticeStrong)}>
                  {thisComputer.name} is ready to restart.
                </span>{" "}
                {anyRunning
                  ? "Other computers will keep updating on their own if you restart now."
                  : "Start the other computers below, or restart this computer now."}
              </span>
            </div>
          ) : null}

          {error === undefined ? null : (
            <p role="alert" {...stylex.props(s.error)}>
              {error}
            </p>
          )}
        </div>

        <footer {...stylex.props(s.footer)}>
          {anyRunning ? (
            <span {...stylex.props(s.footerHint)}>
              Safe to close — updates continue
            </span>
          ) : null}
          <div {...stylex.props(s.footerActions)}>
            {allDone ? (
              <Button size="card" variant="solid" onPress={onClose}>
                Done
              </Button>
            ) : anyRunning ? (
              <>
                <Button size="card" onPress={onClose}>
                  Run in background
                </Button>
                {thisDownloaded && onRestartThisComputer !== undefined ? (
                  <Button
                    size="card"
                    variant="solid"
                    disabled={busy}
                    onPress={onRestartThisComputer}
                  >
                    Restart this computer
                  </Button>
                ) : null}
              </>
            ) : actionable.length === 0 &&
              thisDownloaded &&
              onRestartThisComputer !== undefined ? (
              <>
                <Button size="card" onPress={onClose}>
                  Later
                </Button>
                <Button
                  size="card"
                  variant="solid"
                  disabled={busy}
                  onPress={onRestartThisComputer}
                >
                  Restart this computer
                </Button>
              </>
            ) : (
              <>
                <Button size="card" onPress={onClose}>
                  Cancel
                </Button>
                {thisDownloaded &&
                actionable.length > 0 &&
                onRestartThisComputer !== undefined ? (
                  <Button
                    size="card"
                    disabled={busy}
                    onPress={onRestartThisComputer}
                  >
                    Restart this computer only
                  </Button>
                ) : null}
                {actionable.length > 0 ? (
                  <Button
                    size="card"
                    variant="solid"
                    disabled={busy}
                    loading={busy}
                    onPress={onUpdateAll}
                  >
                    {updateAllLabel}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </footer>
      </div>
    </Dialog>
  )
}

const fleetChipDetailOf = (computer: OuterUpdateComputerItem): string => {
  switch (computer.status) {
    case "current":
      return "Up to date"
    case "downloading":
      return computer.downloadPercent !== undefined &&
        computer.downloadPercent > 0 &&
        computer.downloadPercent < 100
        ? `${Math.round(computer.downloadPercent)}%`
        : "Downloading…"
    case "requested":
      return "Starting…"
    case "checking":
      return "Checking…"
    case "preparing":
      return "Preparing…"
    case "restarting":
      return "Restarting…"
    case "downloaded":
      return "Ready to restart"
    case "failed":
      return "Failed"
    case "offline":
      return "Offline"
    case "unavailable":
      return "Manual"
    case "available":
      return computer.currentVersion !== undefined &&
        computer.targetVersion !== undefined &&
        computer.currentVersion !== computer.targetVersion
        ? `${computer.currentVersion} → ${computer.targetVersion}`
        : "Update available"
    default:
      return computer.status satisfies never
  }
}

export function OuterUpdatesFleetStrip({
  computers,
  onOpen,
}: {
  readonly computers: ReadonlyArray<OuterUpdateComputerItem>
  readonly onOpen: () => void
}) {
  if (computers.length < 2) return null
  return (
    <div {...stylex.props(s.fleetStrip)}>
      {computers.map((computer) => (
        <button
          key={computer.id}
          type="button"
          onClick={onOpen}
          {...stylex.props(
            s.fleetChip,
            computer.status === "current" && s.pillPositive,
            computer.status === "failed" && s.pillCritical,
            (computer.status === "downloaded" || isInProgress(computer)) &&
              s.pillAccent,
            computer.noteTone === "attention" &&
              computer.status === "available" &&
              s.pillAttention,
          )}
        >
          <Icon name={COMPUTER_ICON[computer.kind]} size={12} tone="inherit" />
          <span>{computer.thisComputer ? "This computer" : computer.name}</span>
          <span aria-hidden="true" {...stylex.props(s.fleetChipDetail)}>
            ·
          </span>
          <span {...stylex.props(s.fleetChipDetail)}>
            {fleetChipDetailOf(computer)}
          </span>
        </button>
      ))}
    </div>
  )
}

export function OuterUpdatesProgressButton({
  percent,
  indeterminate = false,
  label,
  onPress,
}: {
  readonly percent: number
  readonly indeterminate?: boolean
  readonly label: string
  readonly onPress: () => void
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      {...stylex.props(s.progressTrigger)}
    >
      <ProgressBar
        value={percent}
        indeterminate={indeterminate}
        width={64}
        label={label}
      />
      <span>{indeterminate ? "Updating… · View" : `${percent}% · View`}</span>
    </button>
  )
}
