import { styles as fs } from "#components/form-dialog/form-dialog.stylex"
import { styles as s } from "#components/folder-sync-dialog/folder-sync-dialog.stylex"
import * as stylex from "@stylexjs/stylex"
import { useState } from "react"
import { Button } from "#components/button/button"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
} from "#components/form-dialog/form-dialog"
import { Icon } from "#components/icon/icon"

export type FolderSyncAuthority =
  | { readonly kind: "lead" }
  | { readonly kind: "computer"; readonly computerId: string }
  | { readonly kind: "remote" }

export type FolderSyncState =
  | "in_sync"
  | "syncing"
  | "ahead_local"
  | "behind_lead"
  | "dirty_conflict"
  | "diverged_conflict"
  | "missing_path"
  | "paused"
  | "error"

export interface SyncedComputerFolder {
  readonly computerId: string
  readonly computerName?: string | undefined
  readonly localPath: string
  readonly syncPolicy: "auto" | "paused"
  readonly syncState: FolderSyncState
  readonly stateDetail: string | null
  readonly conflictPaths: ReadonlyArray<string>
  readonly lastSyncedAt: string | null
}

export interface FolderSyncInspection {
  readonly computerId: string
  readonly localPath: string
  readonly status:
    | "empty_or_new"
    | "existing_matching_repo"
    | "existing_plain_folder"
    | "refused"
  readonly resolvedPath: string
  readonly message: string
  readonly fileCount?: number | undefined
  readonly estimatedBytes?: number | undefined
}

const syncStateLabel = (state: FolderSyncState): string => {
  switch (state) {
    case "in_sync":
      return "Up to date"
    case "syncing":
      return "Syncing…"
    case "ahead_local":
      return "Uploading changes…"
    case "behind_lead":
      return "Downloading updates…"
    case "dirty_conflict":
      return "Uncommitted edits pause sync"
    case "diverged_conflict":
      return "Needs attention"
    case "missing_path":
      return "Folder missing"
    case "paused":
      return "Paused"
    case "error":
      return "Sync error"
    default:
      return "Syncing…"
  }
}

const syncStateTone = (
  state: FolderSyncState,
): "positive" | "attention" | "critical" | "neutral" => {
  switch (state) {
    case "in_sync":
      return "positive"
    case "dirty_conflict":
    case "diverged_conflict":
    case "missing_path":
      return "attention"
    case "error":
      return "critical"
    default:
      return "neutral"
  }
}

const formatSyncedTime = (iso: string | null): string | undefined => {
  if (iso === null) return undefined
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return undefined
  return `Last synced ${date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`
}

export function FolderSyncDialog({
  folderName,
  folderKind,
  isVcs,
  owned,
  authority,
  directSource,
  localComputerId,
  computers,
  syncedFolders,
  loading,
  busy,
  switchingMode = false,
  binding = false,
  syncingComputerId,
  updatingComputerId,
  unbindingComputerId,
  error,
  folderPicker,
  pickedFolder,
  pickingFolder,
  inspection,
  inspecting,
  revealLabel,
  onClose,
  onRefresh,
  onChooseFolder,
  onInspect,
  onAddSyncedFolder,
  onStopSyncing,
  onTogglePaused,
  onSyncNow,
  onRevealPath,
  onSwitchToSynced,
  onSwitchToDirect,
}: {
  readonly folderName: string
  readonly folderKind: string
  readonly isVcs: boolean
  readonly owned: boolean
  readonly authority: FolderSyncAuthority
  readonly directSource?: {
    readonly computerId: string
    readonly path: string
  }
  readonly localComputerId: string
  readonly computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
    readonly thisComputer: boolean
  }>
  readonly syncedFolders: ReadonlyArray<SyncedComputerFolder>
  readonly loading: boolean
  readonly busy: boolean
  readonly switchingMode?: boolean | undefined
  readonly binding?: boolean | undefined
  readonly syncingComputerId?: string | undefined
  readonly updatingComputerId?: string | undefined
  readonly unbindingComputerId?: string | undefined
  readonly error?: string | undefined
  readonly folderPicker: boolean
  readonly pickedFolder?: string | undefined
  readonly pickingFolder: boolean
  readonly inspection?: FolderSyncInspection | undefined
  readonly inspecting: boolean
  readonly revealLabel?: string | undefined
  readonly onClose: () => void
  readonly onRefresh: () => void
  readonly onChooseFolder: () => void
  readonly onInspect: (input: {
    readonly computerId: string
    readonly localPath: string
  }) => void
  readonly onAddSyncedFolder: (input: {
    readonly computerId: string
    readonly localPath: string
    readonly allowNonEmptyPlain?: boolean
  }) => void
  readonly onStopSyncing: (input: { readonly computerId: string }) => void
  readonly onTogglePaused: (input: {
    readonly computerId: string
    readonly paused: boolean
  }) => void
  readonly onSyncNow: (input: {
    readonly computerId: string
    readonly confirmMassDelete?: boolean
  }) => void
  readonly onRevealPath?: ((path: string) => void) | undefined
  readonly onSwitchToSynced: () => void
  readonly onSwitchToDirect: (input: {
    readonly computerId: string
    readonly localPath: string
  }) => void
}) {
  const [selectedComputerId, setSelectedComputerId] = useState<string>()
  const [pathDraft, setPathDraft] = useState<{
    readonly picked?: string | undefined
    readonly value: string
  }>()
  const [confirmUnbind, setConfirmUnbind] = useState<string>()
  const [switchingDirect, setSwitchingDirect] = useState(false)
  const [directTargetComputerId, setDirectTargetComputerId] = useState<string>()

  const localPath =
    pathDraft?.picked === pickedFolder
      ? (pathDraft?.value ?? pickedFolder ?? "")
      : (pickedFolder ?? "")
  const trimmedPath = localPath.trim()

  const computerNameOf = (computerId: string) => {
    const known = computers.find((c) => c.computerId === computerId)
    if (known !== undefined) return known.name || known.computerId
    const synced = syncedFolders.find((m) => m.computerId === computerId)
    if (synced?.computerName !== undefined) return synced.computerName
    return computerId
  }

  const targetComputer =
    computers.find((c) => c.computerId === selectedComputerId) ??
    computers.find((c) => c.thisComputer) ??
    computers[0]
  const targetComputerId = targetComputer?.computerId ?? localComputerId

  const matchingInspection =
    inspection !== undefined &&
    inspection.computerId === targetComputerId &&
    inspection.localPath === trimmedPath
      ? inspection
      : undefined

  const directCandidates = syncedFolders
  const selectedDirectCandidate =
    directCandidates.find((c) => c.computerId === directTargetComputerId) ??
    directCandidates[0]

  const isLeadSynced = authority.kind === "lead"
  const isDirect = authority.kind === "computer"
  const isRemote = authority.kind === "remote"

  const computerChoices = computers.map((item) => ({
    value: item.computerId,
    label: item.thisComputer
      ? `${item.name || item.computerId} (This computer)`
      : item.name || item.computerId,
  }))

  const anyBusy = busy || pickingFolder || inspecting

  return (
    <FormDialog
      title={`Sync settings — ${folderName}`}
      description={`${folderKind} · Manage how this folder stays in sync across your computers.`}
      busy={anyBusy}
      ready
      submitLabel="Done"
      cancelButton={false}
      error={error}
      secondaryAction={
        <Button
          variant="ghost"
          size="card"
          onPress={onRefresh}
          disabled={anyBusy || loading}
        >
          Refresh
        </Button>
      }
      onClose={onClose}
      onSubmit={onClose}
    >
      <FormDialogField label="Sync mode">
        <div {...stylex.props(s.card)}>
          <div {...stylex.props(s.rowHeader)}>
            <span {...stylex.props(s.titleGroup)}>
              <Icon
                name={isLeadSynced ? "cloud" : isDirect ? "laptop" : "branch"}
                size={16}
                tone="inherit"
              />
              <span {...stylex.props(s.name)}>
                {isLeadSynced
                  ? "Synced across your computers"
                  : isDirect
                    ? `Direct on ${computerNameOf(authority.computerId)}`
                    : "Git remote"}
              </span>
            </span>
            <span
              {...stylex.props(
                s.pill,
                isLeadSynced ? s.pillPositive : undefined,
              )}
            >
              {isLeadSynced ? "Synced" : isDirect ? "Direct" : "Remote"}
            </span>
          </div>
          <p {...stylex.props(s.detail)}>
            {isLeadSynced
              ? "Outer holds the canonical copy so Tasks can work and merge anytime, even while any laptop is offline."
              : isDirect
                ? `Only ${computerNameOf(authority.computerId)} holds this folder. Tasks on other computers cannot merge while it is offline.`
                : "Synced directly through its configured Git remote."}
          </p>
          {isDirect && directSource !== undefined ? (
            <span {...stylex.props(s.path)}>{directSource.path}</span>
          ) : null}
          {isDirect && owned ? (
            <div {...stylex.props(s.actions)}>
              <Button
                variant="native"
                size="settings"
                loading={switchingMode}
                disabled={anyBusy}
                onPress={onSwitchToSynced}
              >
                Switch to Synced across computers
              </Button>
            </div>
          ) : null}
          {isLeadSynced && owned && directCandidates.length > 0 ? (
            switchingDirect ? (
              <div {...stylex.props(s.confirmRow)}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <FormDialogSelect
                    label="Direct computer"
                    value={selectedDirectCandidate?.computerId ?? ""}
                    onValueChange={setDirectTargetComputerId}
                    disabled={anyBusy}
                    choices={directCandidates.map((entry) => ({
                      value: entry.computerId,
                      label: `${computerNameOf(entry.computerId)} — ${entry.localPath}`,
                    }))}
                  />
                </div>
                <div {...stylex.props(s.actions)}>
                  <Button
                    variant="ghost"
                    size="settings"
                    disabled={anyBusy}
                    onPress={() => setSwitchingDirect(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="native"
                    size="settings"
                    loading={switchingMode}
                    disabled={anyBusy || selectedDirectCandidate === undefined}
                    onPress={() => {
                      if (selectedDirectCandidate === undefined) return
                      onSwitchToDirect({
                        computerId: selectedDirectCandidate.computerId,
                        localPath: selectedDirectCandidate.localPath,
                      })
                    }}
                  >
                    Switch to Direct
                  </Button>
                </div>
              </div>
            ) : (
              <div {...stylex.props(s.actions)}>
                <Button
                  variant="ghost"
                  size="settings"
                  disabled={anyBusy}
                  onPress={() => setSwitchingDirect(true)}
                >
                  Switch to direct on one computer…
                </Button>
              </div>
            )
          ) : null}
        </div>
      </FormDialogField>

      {isLeadSynced ? (
        <FormDialogField
          label="Synced folders on your computers"
          description={
            isVcs
              ? "Commits on the tracked branch sync automatically. Uncommitted edits stay safely on your computer and pause incoming sync until committed or stashed."
              : "Saved files sync automatically. Overlapping edits create a named conflict copy instead of overwriting your work."
          }
        >
          {loading && syncedFolders.length === 0 ? (
            <div {...stylex.props(s.card, s.empty)}>
              Loading synced folders…
            </div>
          ) : syncedFolders.length === 0 ? (
            <div {...stylex.props(s.card, s.empty)}>
              Not synced to a local folder on any computer yet. Tasks still use
              Outer’s copy directly, or you can connect a folder below.
            </div>
          ) : (
            syncedFolders.map((entry) => {
              const isLocal = entry.computerId === localComputerId
              const tone = syncStateTone(entry.syncState)
              const syncedTime = formatSyncedTime(entry.lastSyncedAt)
              const needsMassDeleteConfirm =
                entry.stateDetail !== null &&
                entry.stateDetail.toLowerCase().includes("confirmmassdelete")
              return (
                <div key={entry.computerId} {...stylex.props(s.card)}>
                  <div {...stylex.props(s.rowHeader)}>
                    <span {...stylex.props(s.titleGroup)}>
                      <Icon name="laptop" size={14} tone="inherit" />
                      <span {...stylex.props(s.name)}>
                        {computerNameOf(entry.computerId)}
                        {isLocal ? " (This computer)" : ""}
                      </span>
                    </span>
                    <span
                      {...stylex.props(
                        s.pill,
                        tone === "positive" && s.pillPositive,
                        tone === "attention" && s.pillAttention,
                        tone === "critical" && s.pillCritical,
                      )}
                    >
                      {syncStateLabel(entry.syncState)}
                    </span>
                  </div>
                  <span {...stylex.props(s.path)}>{entry.localPath}</span>
                  {syncedTime !== undefined ? (
                    <p {...stylex.props(s.detail)}>{syncedTime}</p>
                  ) : null}
                  {entry.stateDetail !== null ? (
                    <p {...stylex.props(s.detail)}>{entry.stateDetail}</p>
                  ) : null}
                  {entry.conflictPaths.length > 0 ? (
                    <ul {...stylex.props(s.conflictList)}>
                      {entry.conflictPaths.map((conflictPath) => (
                        <li key={conflictPath}>{conflictPath}</li>
                      ))}
                    </ul>
                  ) : null}
                  {confirmUnbind === entry.computerId ? (
                    <div {...stylex.props(s.confirmRow)}>
                      <p {...stylex.props(s.detail)}>
                        Stop syncing this folder? Keeps your local files and
                        your Outer folder.
                      </p>
                      <div {...stylex.props(s.actions)}>
                        <Button
                          variant="ghost"
                          size="settings"
                          disabled={anyBusy}
                          onPress={() => setConfirmUnbind(undefined)}
                        >
                          Keep syncing
                        </Button>
                        <Button
                          variant="native"
                          size="settings"
                          loading={unbindingComputerId === entry.computerId}
                          disabled={anyBusy}
                          onPress={() => {
                            onStopSyncing({ computerId: entry.computerId })
                          }}
                        >
                          Stop syncing
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div {...stylex.props(s.actions)}>
                      <Button
                        variant="ghost"
                        size="settings"
                        loading={syncingComputerId === entry.computerId}
                        disabled={anyBusy}
                        onPress={() =>
                          onSyncNow({ computerId: entry.computerId })
                        }
                      >
                        Sync now
                      </Button>
                      {needsMassDeleteConfirm ? (
                        <Button
                          variant="native"
                          size="settings"
                          loading={syncingComputerId === entry.computerId}
                          disabled={anyBusy}
                          onPress={() =>
                            onSyncNow({
                              computerId: entry.computerId,
                              confirmMassDelete: true,
                            })
                          }
                        >
                          Confirm deletion sync
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="settings"
                        loading={updatingComputerId === entry.computerId}
                        disabled={anyBusy}
                        onPress={() =>
                          onTogglePaused({
                            computerId: entry.computerId,
                            paused: entry.syncPolicy !== "paused",
                          })
                        }
                      >
                        {entry.syncPolicy === "paused" ? "Resume" : "Pause"}
                      </Button>
                      {isLocal &&
                      revealLabel !== undefined &&
                      onRevealPath !== undefined ? (
                        <Button
                          variant="ghost"
                          size="settings"
                          disabled={anyBusy}
                          onPress={() => onRevealPath(entry.localPath)}
                        >
                          {revealLabel}
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="settings"
                        disabled={anyBusy}
                        onPress={() => setConfirmUnbind(entry.computerId)}
                      >
                        Stop syncing
                      </Button>
                    </div>
                  )}
                </div>
              )
            })
          )}
        </FormDialogField>
      ) : null}

      {isLeadSynced && owned && computers.length > 0 ? (
        <FormDialogField
          label="Sync to a folder on a computer"
          description="Connect an empty folder, new path, or matching checkout on this computer or another paired computer."
        >
          <div {...stylex.props(s.card)}>
            <FormDialogSelect
              label="Computer"
              value={targetComputerId}
              onValueChange={setSelectedComputerId}
              disabled={anyBusy}
              choices={computerChoices}
            />
            <div {...stylex.props(fs.input, fs.inputGroup)}>
              <input
                {...stylex.props(fs.bareInput)}
                aria-label="Folder path"
                value={localPath}
                autoComplete="off"
                spellCheck={false}
                placeholder="/Users/you/Projects/my-folder"
                disabled={anyBusy}
                onChange={(event) =>
                  setPathDraft({
                    picked: pickedFolder,
                    value: event.currentTarget.value,
                  })
                }
              />
              {folderPicker && targetComputer?.thisComputer ? (
                <Button
                  variant="native"
                  size="settings"
                  onPress={onChooseFolder}
                  disabled={anyBusy}
                >
                  Choose…
                </Button>
              ) : null}
            </div>
            {matchingInspection !== undefined ? (
              <div
                {...stylex.props(
                  s.notice,
                  matchingInspection.status === "refused"
                    ? s.noticeCritical
                    : matchingInspection.status === "existing_plain_folder"
                      ? s.noticeAttention
                      : s.noticePositive,
                )}
              >
                {matchingInspection.message}
              </div>
            ) : null}
            <div {...stylex.props(s.actions)}>
              <Button
                variant="ghost"
                size="settings"
                loading={inspecting}
                disabled={anyBusy || trimmedPath === ""}
                onPress={() =>
                  onInspect({
                    computerId: targetComputerId,
                    localPath: trimmedPath,
                  })
                }
              >
                Check folder
              </Button>
              {matchingInspection !== undefined &&
              matchingInspection.status !== "refused" ? (
                <Button
                  variant="native"
                  size="settings"
                  loading={binding}
                  disabled={anyBusy}
                  onPress={() =>
                    onAddSyncedFolder({
                      computerId: targetComputerId,
                      localPath: trimmedPath,
                      ...(matchingInspection.status === "existing_plain_folder"
                        ? { allowNonEmptyPlain: true }
                        : {}),
                    })
                  }
                >
                  {matchingInspection.status === "existing_plain_folder"
                    ? "Merge & sync folder"
                    : matchingInspection.status === "existing_matching_repo"
                      ? "Sync existing repository"
                      : "Sync folder"}
                </Button>
              ) : null}
            </div>
          </div>
        </FormDialogField>
      ) : null}

      {isRemote ? (
        <p {...stylex.props(s.detail)}>
          Remote folders fetch directly from their configured Git remote when
          Tasks run.
        </p>
      ) : null}
    </FormDialog>
  )
}
