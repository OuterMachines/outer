import { useAction, useResource } from "@outer/constellation/react-dom"
import { compareReleaseVersions } from "@outer/gate/contracts/computer-pairing"
import {
  OuterUpdatesDialog,
  outerUpdatesAggregatePercent,
  type NavigationRailAction,
  type OuterUpdateComputerItem,
} from "@outer/ui-react"
import type { Types } from "effect"
import { useState } from "react"
import { computerOuterApartSentence } from "#internal/computer-outer-apart"
import type { AppSettingsUpdates } from "#internal/app-settings-contract"
import {
  AppSettingsUpdatesRunAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import type {
  ComputerRecord,
  ComputersRecord,
} from "#internal/computers-contract"
import {
  ComputersPairingAction,
  OuterComputersResource,
} from "#internal/computers"

const isActionableItem = (item: OuterUpdateComputerItem) =>
  (item.status === "available" || item.status === "failed") &&
  item.actionDisabled !== true

const isInProgressItem = (item: OuterUpdateComputerItem) =>
  item.status === "checking" ||
  item.status === "requested" ||
  item.status === "downloading" ||
  item.status === "preparing" ||
  item.status === "restarting"

const needsAttentionItem = (item: OuterUpdateComputerItem) =>
  isActionableItem(item) || item.status === "downloaded"

const newestVersionOf = (
  updates: AppSettingsUpdates | undefined,
  computers: ReadonlyArray<ComputerRecord>,
): string | undefined => {
  let newest: string | undefined
  const consider = (candidate: string | undefined) => {
    if (candidate === undefined || candidate === "") return
    if (newest === undefined || compareReleaseVersions(candidate, newest) > 0)
      newest = candidate
  }
  consider(updates?.availableVersion)
  consider(updates?.currentVersion)
  for (const computer of computers) {
    consider(computer.update?.version)
    consider(computer.update?.currentVersion)
  }
  return newest
}

const makeItem = (input: {
  readonly computer: ComputerRecord
  readonly thisComputer: boolean
  readonly host: boolean
  readonly status: OuterUpdateComputerItem["status"]
  readonly currentVersion?: string
  readonly targetVersion?: string
  readonly downloadPercent?: number
  readonly note?: string
  readonly noteTone?: OuterUpdateComputerItem["noteTone"]
  readonly actionLabel?: string
  readonly actionDisabled?: boolean
}): OuterUpdateComputerItem => {
  const item: Types.Mutable<OuterUpdateComputerItem> = {
    id: input.computer.id,
    name: input.computer.name,
    kind: input.computer.kind,
    thisComputer: input.thisComputer,
    host: input.host,
    platform: input.computer.detail,
    status: input.status,
  }
  if (input.currentVersion !== undefined)
    item.currentVersion = input.currentVersion
  if (input.targetVersion !== undefined)
    item.targetVersion = input.targetVersion
  if (input.downloadPercent !== undefined)
    item.downloadPercent = input.downloadPercent
  if (input.note !== undefined) item.note = input.note
  if (input.noteTone !== undefined) item.noteTone = input.noteTone
  if (input.actionLabel !== undefined) item.actionLabel = input.actionLabel
  if (input.actionDisabled !== undefined)
    item.actionDisabled = input.actionDisabled
  return item
}

const thisComputerItemOf = (
  computer: ComputerRecord,
  updates: AppSettingsUpdates | undefined,
  host: boolean,
  targetVersion: string | undefined,
): OuterUpdateComputerItem => {
  if (updates === undefined) return gatewayComputerItemOf(computer, true, host)
  const currentVersion = updates.currentVersion
  const nextVersion =
    updates.availableVersion ??
    (computer.update?.status === "available"
      ? computer.update.version
      : targetVersion)
  if (updates.restarting === true)
    return makeItem({
      computer,
      thisComputer: true,
      host,
      currentVersion,
      targetVersion: nextVersion,
      status: "restarting",
    })
  switch (updates.status) {
    case "checking":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        status: "checking",
      })
    case "downloading": {
      const percent = updates.downloadPercent
      if (percent !== undefined && percent >= 100)
        return makeItem({
          computer,
          thisComputer: true,
          host,
          currentVersion,
          targetVersion: nextVersion,
          status: "preparing",
        })
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        targetVersion: nextVersion,
        status: "downloading",
        downloadPercent: percent,
      })
    }
    case "downloaded":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        targetVersion: nextVersion,
        status: "downloaded",
        note: "Downloaded and ready · installs when Outer restarts.",
      })
    case "install-failed":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        targetVersion: nextVersion,
        status: "failed",
        note: "Couldn't install the update. Try restarting again.",
        noteTone: "critical",
        actionLabel: "Restart",
      })
    case "download-failed":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        targetVersion: nextVersion,
        status: "failed",
        note: "Couldn't download the update.",
        noteTone: "critical",
      })
    case "available":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        targetVersion: nextVersion,
        status: "available",
      })
    case "unavailable":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        status: "unavailable",
        note: "This build doesn't update itself.",
      })
    case "check-failed":
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        status: "failed",
        note: "Couldn't check for updates.",
        noteTone: "critical",
        actionLabel: "Retry",
      })
    case "idle":
    case "up-to-date": {
      if (computer.heldForUpdate)
        return makeItem({
          computer,
          thisComputer: true,
          host,
          currentVersion,
          targetVersion: nextVersion,
          status: "available",
          note: "Update Outer on this computer to read changes saved from your host.",
          noteTone: "attention",
        })
      const gatewayNewer =
        computer.update !== undefined &&
        compareReleaseVersions(computer.update.version, currentVersion) > 0
      if (gatewayNewer && computer.update?.status === "available")
        return makeItem({
          computer,
          thisComputer: true,
          host,
          currentVersion,
          targetVersion: computer.update.version,
          status: "available",
        })
      if (gatewayNewer && computer.update?.status === "running")
        return makeItem({
          computer,
          thisComputer: true,
          host,
          currentVersion,
          targetVersion: computer.update.version,
          status:
            computer.update.phase === "downloading"
              ? "downloading"
              : "requested",
          downloadPercent: computer.update.downloadPercent,
        })
      if (gatewayNewer && computer.update?.status === "failed")
        return makeItem({
          computer,
          thisComputer: true,
          host,
          currentVersion,
          targetVersion: computer.update.version,
          status: "failed",
          note: "Its last update did not finish.",
          noteTone: "critical",
        })
      return makeItem({
        computer,
        thisComputer: true,
        host,
        currentVersion,
        status: "current",
      })
    }
    default:
      return updates.status satisfies never
  }
}

const gatewayComputerItemOf = (
  computer: ComputerRecord,
  thisComputer: boolean,
  host: boolean,
): OuterUpdateComputerItem => {
  const currentVersion = computer.update?.currentVersion
  const targetVersion = computer.update?.version
  const shared = {
    computer,
    thisComputer,
    host,
    currentVersion,
    targetVersion,
  }
  if (computer.readiness === "updating" || computer.readiness === "starting")
    return makeItem({
      ...shared,
      status: "restarting",
      note:
        computer.readiness === "starting"
          ? "Starting up…"
          : "Finishing update…",
    })
  if (computer.readiness === "unreachable" || computer.status === "offline")
    return makeItem({
      ...shared,
      status: "offline",
      note: "Unreachable right now — update when it reconnects.",
    })
  if (computer.heldForUpdate)
    return makeItem({
      ...shared,
      status:
        computer.update?.status === "running" ? "restarting" : "available",
      note: "Update Outer on this computer to read changes saved from your host.",
      noteTone: "attention",
    })
  if (computer.outerApart !== undefined) {
    const sentence = computerOuterApartSentence({
      state: computer.outerApart.state,
      name: computer.name,
    })
    switch (computer.outerApart.state) {
      case "updating":
      case "this_updating":
        return makeItem({ ...shared, status: "restarting", note: sentence })
      case "refused":
        return makeItem({
          ...shared,
          status: "failed",
          note: sentence,
          noteTone: "attention",
          actionLabel: "Ask again",
        })
      case "unanswered":
        return makeItem({
          ...shared,
          status: "available",
          note: sentence,
          noteTone: "attention",
          actionDisabled: true,
        })
      case "this_older":
        return makeItem({
          ...shared,
          status: "current",
          note: sentence,
          noteTone: "attention",
        })
      default:
        return computer.outerApart.state satisfies never
    }
  }
  const update = computer.update
  if (update === undefined || update.status === "unknown")
    return makeItem({
      ...shared,
      status: "unavailable",
      note: update?.detail,
    })
  switch (update.status) {
    case "current":
      return makeItem({ ...shared, status: "current" })
    case "checking":
      return makeItem({ ...shared, status: "checking" })
    case "running": {
      if (update.phase === "downloading") {
        const percent = update.downloadPercent
        if (percent !== undefined && percent >= 100)
          return makeItem({ ...shared, status: "preparing" })
        return makeItem({
          ...shared,
          status: "downloading",
          downloadPercent: percent,
        })
      }
      if (update.phase === "downloaded")
        return makeItem({ ...shared, status: "restarting" })
      return makeItem({ ...shared, status: "requested" })
    }
    case "available":
      return makeItem({ ...shared, status: "available" })
    case "failed":
      return makeItem({
        ...shared,
        status: "failed",
        note: "Its last update did not finish.",
        noteTone: "critical",
      })
    default:
      return update.status satisfies never
  }
}

type OuterUpdatesSummary = {
  readonly items: ReadonlyArray<OuterUpdateComputerItem>
  readonly multiComputer: boolean
  readonly targetVersion: string | undefined
  readonly dueItems: ReadonlyArray<OuterUpdateComputerItem>
  readonly actionableItems: ReadonlyArray<OuterUpdateComputerItem>
  readonly inProgressItems: ReadonlyArray<OuterUpdateComputerItem>
  readonly failedItems: ReadonlyArray<OuterUpdateComputerItem>
  readonly offlineItems: ReadonlyArray<OuterUpdateComputerItem>
  readonly thisDownloaded: boolean
  readonly thisInstallFailed: boolean
  readonly othersActionableCount: number
  readonly aggregatePercent: number
  readonly checking: boolean
}

const projectOuterUpdates = (
  updates: AppSettingsUpdates | undefined,
  record: ComputersRecord | undefined,
): OuterUpdatesSummary => {
  const computers = record?.computers ?? []
  const targetVersion = newestVersionOf(updates, computers)
  const acting = record?.lead?.on === true ? record.lead.acting : null
  const items: ReadonlyArray<OuterUpdateComputerItem> =
    computers.length > 0
      ? computers.map((computer) =>
          computer.removable
            ? gatewayComputerItemOf(computer, false, acting === computer.id)
            : thisComputerItemOf(
                computer,
                updates,
                acting === computer.id,
                targetVersion,
              ),
        )
      : updates === undefined
        ? []
        : [
            thisComputerItemOf(
              {
                id: "this-computer",
                name: "This computer",
                names: ["This computer"],
                kind: "laptop",
                status: "available",
                detail: "Desktop",
                removable: false,
              },
              updates,
              false,
              targetVersion,
            ),
          ]
  const dueItems = items.filter(needsAttentionItem)
  const actionableItems = items.filter(isActionableItem)
  const inProgressItems = items.filter(isInProgressItem)
  const failedItems = items.filter((item) => item.status === "failed")
  const offlineItems = items.filter((item) => item.status === "offline")
  const othersActionableCount = actionableItems.filter(
    (item) => !item.thisComputer,
  ).length
  const thisDownloaded = updates?.status === "downloaded"
  const thisInstallFailed = updates?.status === "install-failed"
  const checking =
    updates?.status === "checking" ||
    items.some((item) => item.status === "checking")
  return {
    items,
    multiComputer: items.length > 1,
    targetVersion,
    dueItems,
    actionableItems,
    inProgressItems,
    failedItems,
    offlineItems,
    thisDownloaded,
    thisInstallFailed,
    othersActionableCount,
    aggregatePercent: outerUpdatesAggregatePercent(items),
    checking,
  }
}

const formatComputerNames = (
  items: ReadonlyArray<OuterUpdateComputerItem>,
): string => {
  const names = items.map((item) =>
    item.thisComputer ? "This computer" : item.name,
  )
  if (names.length <= 1) return names[0] ?? ""
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`
}

export const multiComputerUpdateButtonLabel = (
  summary: OuterUpdatesSummary,
): string => {
  if (summary.inProgressItems.length > 0)
    return `Updating (${summary.inProgressItems.length})…`
  if (summary.dueItems.length === 0) return "Check for updates"
  if (summary.actionableItems.length === 0 && summary.thisDownloaded)
    return "Restart"
  if (summary.dueItems.length === 1) {
    const only = summary.dueItems[0]
    return only === undefined
      ? "Update…"
      : only.thisComputer
        ? "Update…"
        : `Update ${only.name}…`
  }
  return `Update all (${summary.dueItems.length})…`
}

export const multiComputerUpdateDescription = (
  summary: OuterUpdatesSummary,
): string => {
  const version =
    summary.targetVersion === undefined
      ? "a newer Outer"
      : `Outer ${summary.targetVersion}`
  if (summary.checking && summary.inProgressItems.length === 0)
    return "Checking your computers for a newer Outer…"
  if (summary.inProgressItems.length > 0) {
    const online = summary.items.filter(
      (item) => item.status !== "offline" && item.status !== "unavailable",
    )
    const readyCount = online.filter(
      (item) => item.status === "current" || item.status === "downloaded",
    ).length
    return `Updating ${summary.inProgressItems.length} ${summary.inProgressItems.length === 1 ? "computer" : "computers"} to ${version} · ${readyCount} of ${online.length} ready.`
  }
  if (summary.failedItems.length > 0)
    return `${formatComputerNames(summary.failedItems)} couldn't finish updating. Open updates to retry.`
  if (summary.dueItems.length === 0) {
    if (summary.offlineItems.length > 0)
      return `Every online computer is up to date. ${summary.offlineItems.length} offline.`
    return `All ${summary.items.length} computers are up to date.`
  }
  if (summary.thisDownloaded && summary.othersActionableCount > 0) {
    const others = summary.actionableItems.filter((item) => !item.thisComputer)
    return `Ready to restart on this computer; ${formatComputerNames(others)} also ${others.length === 1 ? "has" : "have"} ${version}.`
  }
  if (summary.thisDownloaded)
    return `Version ${summary.targetVersion ?? ""} will install when Outer restarts. Other computers are up to date.`.trim()
  return `${version[0]?.toUpperCase() ?? ""}${version.slice(1)} is available for ${formatComputerNames(summary.dueItems)}.`
}

export const useOuterUpdatesController = () => {
  const settings = useResource(OuterAppSettingsResource, { version: 1 })
  const computers = useResource(OuterComputersResource, {
    version: 1,
    overviewOnly: true,
  })
  const run = useAction(AppSettingsUpdatesRunAction)
  const pairing = useAction(ComputersPairingAction)
  const [open, setOpen] = useState(false)
  const [seenRun, setSeenRun] = useState<unknown>(run.state.latest)
  const [seenPairing, setSeenPairing] = useState<unknown>(pairing.state.latest)
  const updates =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value.updates
      : undefined
  const computersRecord =
    computers.status === "ready" || computers.status === "refreshing"
      ? computers.value
      : undefined
  const summary = projectOuterUpdates(updates, computersRecord)
  const runBusy = run.state.active.length > 0 || run.state.queued.length > 0
  const pairingBusy =
    pairing.state.active.length > 0 || pairing.state.queued.length > 0
  const busy = runBusy || pairingBusy
  const runError =
    run.state.latest !== seenRun && run.state.latest._tag === "expected-failure"
      ? "The update could not be started. Please try again."
      : undefined
  const pairingError =
    pairing.state.latest !== seenPairing &&
    pairing.state.latest._tag === "expected-failure"
      ? pairing.state.latest.presentation.label
      : undefined
  const error = runError ?? pairingError

  const resetErrors = () => {
    setSeenRun(run.state.latest)
    setSeenPairing(pairing.state.latest)
  }

  const openModal = () => {
    resetErrors()
    setOpen(true)
  }

  const closeModal = () => {
    setOpen(false)
  }

  const checkAll = () => {
    resetErrors()
    if (updates !== undefined && updates.status !== "unavailable")
      run.execute({ version: 1, step: "check" })
    if (summary.multiComputer)
      pairing.execute({ version: 1, command: { _tag: "check-outer-all" } })
  }

  const restartThisComputer = () => {
    resetErrors()
    run.execute({ version: 1, step: "install" })
  }

  const startThisComputerDownload = (computerId: string) => {
    if (
      updates !== undefined &&
      (updates.status === "available" ||
        updates.status === "download-failed" ||
        updates.status === "install-failed")
    ) {
      run.execute({ version: 1, step: "install" })
      return
    }
    if (updates !== undefined && updates.status === "check-failed") {
      run.execute({ version: 1, step: "check" })
      return
    }
    pairing.execute({
      version: 1,
      command: { _tag: "update-outer", computerId },
    })
  }

  const updateComputer = (computerId: string) => {
    resetErrors()
    const item = summary.items.find((candidate) => candidate.id === computerId)
    if (item === undefined) return
    if (item.thisComputer) {
      startThisComputerDownload(computerId)
      return
    }
    pairing.execute({
      version: 1,
      command: { _tag: "update-outer", computerId },
    })
  }

  const updateAll = () => {
    resetErrors()
    const thisActionable = summary.actionableItems.find(
      (item) => item.thisComputer,
    )
    if (thisActionable !== undefined) {
      startThisComputerDownload(thisActionable.id)
    }
    if (summary.othersActionableCount > 0) {
      pairing.execute({
        version: 1,
        command: { _tag: "update-outer-all", includeThisComputer: false },
      })
    }
  }

  const dialog = (
    <OuterUpdatesDialog
      open={open}
      targetVersion={summary.targetVersion}
      computers={summary.items}
      busy={busy}
      checking={summary.checking}
      error={error}
      onClose={closeModal}
      onCheckAll={checkAll}
      onUpdateComputer={updateComputer}
      onUpdateAll={updateAll}
      onRestartThisComputer={
        updates !== undefined &&
        (updates.status === "downloaded" || updates.status === "install-failed")
          ? restartThisComputer
          : undefined
      }
    />
  )

  return {
    updates,
    summary,
    busy,
    error,
    openModal,
    checkAll,
    updateComputer,
    updateAll,
    restartThisComputer,
    dialog,
  }
}

type OuterUpdatesRailState = {
  readonly action: NavigationRailAction | undefined
  readonly dialog: React.JSX.Element
}

export const useOuterUpdatesRailAction = (): OuterUpdatesRailState => {
  const controller = useOuterUpdatesController()
  const { updates, summary, busy, openModal, restartThisComputer, dialog } =
    controller
  if (!summary.multiComputer) {
    if (
      updates === undefined ||
      (updates.status !== "downloaded" && updates.status !== "install-failed")
    ) {
      return { action: undefined, dialog }
    }
    return {
      action: {
        icon: "download",
        description:
          updates.availableVersion === undefined
            ? "Restart Outer to install the update"
            : `Restart Outer to install version ${updates.availableVersion}`,
        busy: updates.restarting === true || busy,
        onPress: restartThisComputer,
      },
      dialog,
    }
  }
  const activeCount = summary.inProgressItems.length
  const dueCount = summary.dueItems.length
  if (activeCount === 0 && dueCount === 0) {
    return { action: undefined, dialog }
  }
  const restartingOnly = updates?.restarting === true && activeCount === 1
  const versionSuffix =
    summary.targetVersion === undefined ? "" : ` to ${summary.targetVersion}`
  const description =
    activeCount > 0
      ? `Updating ${activeCount} ${activeCount === 1 ? "computer" : "computers"} (${summary.aggregatePercent}%) — View progress`
      : dueCount > 1
        ? `Update ${dueCount} computers${versionSuffix}`
        : summary.thisDownloaded || summary.thisInstallFailed
          ? summary.targetVersion === undefined
            ? "Restart Outer to install the update"
            : `Restart Outer to install version ${summary.targetVersion}`
          : `Update ${summary.dueItems[0]?.name ?? "computer"}${versionSuffix}`
  return {
    action: {
      icon: "download",
      description,
      busy: activeCount > 0 || updates?.restarting === true,
      disabled: restartingOnly,
      badge: activeCount > 0 ? activeCount : dueCount,
      onPress: openModal,
    },
    dialog,
  }
}
