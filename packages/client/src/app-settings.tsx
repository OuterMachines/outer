import { DeveloperSettingsPage } from "#developer-settings"
import { AdministrationSettingsPage } from "#admin-settings"
import { KeyboardShortcutsSettingsPage } from "#keyboard-shortcuts-settings"
import { AgentsPage } from "#agents-settings"
import { ManagedControl, ManagedSettingsPages } from "#managed-control"
import { AccountsSettingsPage } from "#accounts-settings"
import { UsageSettingsPage } from "#usage-settings"
import { VaultSettingsPage } from "#vault-settings"
import type { ResourceState } from "@outer/constellation"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { useState } from "react"
import {
  Button,
  ChoiceInput,
  IconButton,
  OuterThemeRegion,
  OuterUpdatesFleetStrip,
  OuterUpdatesProgressButton,
  ProgressBar,
  SettingsAccountCard,
  SettingsAccountCardSkeleton,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsRow,
  type SettingsRowControl,
  SettingsSkeleton,
  TextInput,
} from "@outer/ui-react"

import {
  APP_SETTINGS_SECTION_COPY,
  type AppSettingsGeneralPatch,
  type AppSettingsPageSection,
  type AppSettingsRecord,
  type AppSettingsUpdateChannel,
  type AppSettingsUpdates,
  type OuterAppSettingsSurfaceInput,
} from "#internal/app-settings-contract"
import {
  AppSettingsGeneralUpdateAction,
  AppSettingsResetDataAction,
  AppSettingsSignOutAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import {
  multiComputerUpdateButtonLabel,
  multiComputerUpdateDescription,
  useOuterUpdatesController,
} from "#outer-updates"

const UPDATE_CHANNELS: ReadonlyArray<AppSettingsUpdateChannel> = [
  "stable",
  "beta",
]
const UPDATE_CHANNEL_LABEL = {
  stable: "Stable",
  beta: "Nightly",
  local: "Local",
} satisfies Readonly<Record<AppSettingsUpdateChannel, string>>
const LAUNCH_AT_LOGIN_UNAVAILABLE_LABEL = {
  browser: "Desktop app only",
  "development-build": "Not in dev builds",
  "unsupported-platform": "Not on this system",
} satisfies Readonly<
  Record<
    NonNullable<AppSettingsRecord["launchAtLoginUnavailable"]> | "browser",
    string
  >
>

export const updateStatusLine = (updates: AppSettingsUpdates): string => {
  const next =
    updates.availableVersion === undefined
      ? "A new version"
      : `Version ${updates.availableVersion}`
  if (updates.restarting === true) return "Restarting to install the update…"
  switch (updates.status) {
    case "unavailable":
      return "This build doesn't update itself."
    case "idle":
      return "Check whether a newer version is out."
    case "checking":
      return "Checking for updates…"
    case "up-to-date":
      return "You're up to date."
    case "available":
      return `${next} is available.`
    case "downloading":
      return updates.downloadPercent === undefined ||
        updates.downloadPercent <= 0
        ? "Downloading the update…"
        : updates.downloadPercent >= 100
          ? "Preparing the update…"
          : `Downloading the update… ${Math.round(updates.downloadPercent)}%`
    case "downloaded":
      return `${next} will install when Outer restarts.`
    case "check-failed":
      return "Couldn't check for updates."
    case "download-failed":
      return "Couldn't download the update."
    case "install-failed":
      return "Couldn't install the update."
    default:
      return updates.status satisfies never
  }
}

const ReleaseServerRow = ({
  address,
  busy,
  refused,
  patch,
}: {
  readonly address: string
  readonly busy: boolean
  readonly refused: boolean
  readonly patch: (value: AppSettingsGeneralPatch) => void
}) => {
  const [draft, setDraft] = useState<string>()
  const [shown, setShown] = useState(address)
  const [submitted, setSubmitted] = useState<string>()
  if (shown !== address) {
    setShown(address)
    setDraft(undefined)
    setSubmitted(undefined)
  }
  const value = draft ?? address
  const commit = () => {
    const next = value.trim()
    if (next === "" || next === address || next === submitted) return
    setSubmitted(next)
    patch({ releaseServerAddress: next })
  }
  return (
    <TextInput
      presentation="settings-page"
      label="Release server"
      description={
        refused && submitted !== undefined
          ? "Use https://, or http:// to this computer or a Tailscale address."
          : "Where Local builds and their plugins come from."
      }
      placeholder="http://127.0.0.1:47100/"
      value={value}
      disabled={busy}
      onValueChange={setDraft}
      onCommit={commit}
    />
  )
}

const UpdatesSettingsGroup = ({
  record,
  field,
  busy,
  refused,
  patch,
}: {
  readonly record: AppSettingsRecord
  readonly field: string | undefined
  readonly busy: boolean
  readonly refused: boolean
  readonly patch: (value: AppSettingsGeneralPatch) => void
}) => {
  const controller = useOuterUpdatesController()
  const updates = record.updates
  if (updates === undefined) return null
  const {
    summary,
    busy: actionBusy,
    error,
    openModal,
    checkAll,
    updateAll,
    restartThisComputer,
    dialog,
  } = controller
  const thisReady =
    updates.status === "available" ||
    updates.status === "downloaded" ||
    updates.status === "download-failed" ||
    updates.status === "install-failed"
  const singleRestartReady =
    updates.status === "downloaded" || updates.status === "install-failed"
  const downloadPercent =
    updates.status === "downloading" &&
    updates.downloadPercent !== undefined &&
    updates.downloadPercent > 0 &&
    updates.downloadPercent < 100
      ? updates.downloadPercent
      : undefined
  const anyRunning = summary.inProgressItems.length > 0
  const pending =
    actionBusy ||
    updates.restarting === true ||
    updates.status === "checking" ||
    updates.status === "downloading"
  const multi = summary.multiComputer
  const hasDue = multi ? summary.dueItems.length > 0 : thisReady
  const showFleetStrip =
    multi &&
    (summary.dueItems.length > 0 ||
      anyRunning ||
      summary.failedItems.length > 0)
  const editable = (field: "installUpdatesAutomatically" | "updateChannel") =>
    record.editableFields === undefined || record.editableFields.includes(field)
  const updateChannels = record.updateChannels ?? UPDATE_CHANNELS
  const rowControl = (): SettingsRowControl => {
    if (updates.status === "unavailable" && !multi)
      return { kind: "value", value: "" }
    if (multi && anyRunning) {
      return {
        kind: "custom",
        node: (
          <OuterUpdatesProgressButton
            percent={summary.aggregatePercent}
            indeterminate={summary.aggregatePercent <= 8}
            label="View update progress"
            onPress={openModal}
          />
        ),
      }
    }
    if (!multi && downloadPercent !== undefined) {
      return {
        kind: "custom",
        node: (
          <ProgressBar value={downloadPercent} label="Downloading the update" />
        ),
      }
    }
    if (multi && hasDue) {
      return {
        kind: "custom",
        node: (
          <Button
            variant="solid"
            size="settings"
            disabled={actionBusy}
            loading={actionBusy}
            onPress={openModal}
          >
            {multiComputerUpdateButtonLabel(summary)}
          </Button>
        ),
      }
    }
    return {
      kind: "custom",
      node: (
        <Button
          variant={hasDue ? "solid" : "native"}
          size="settings"
          disabled={pending}
          loading={pending}
          onPress={() => {
            if (!hasDue) {
              checkAll()
              return
            }
            if (singleRestartReady) restartThisComputer()
            else updateAll()
          }}
        >
          {singleRestartReady
            ? "Restart"
            : hasDue
              ? "Update"
              : "Check for updates"}
        </Button>
      ),
    }
  }
  return (
    <>
      <SettingsGroup label="Updates" variant="page">
        {updates.status !== "unavailable" &&
        editable("installUpdatesAutomatically") ? (
          <ManagedControl reason={record.managed?.updates}>
            <SettingsRow
              variant="page"
              highlighted={field === "install-updates-automatically"}
              title="Automatic updates"
              description="Download new versions in the background and install them when Outer quits."
              control={{
                kind: "switch",
                checked: record.general.installUpdatesAutomatically,
                disabled: busy,
                onChange: (checked) =>
                  patch({ installUpdatesAutomatically: checked }),
              }}
            />
          </ManagedControl>
        ) : null}
        <SettingsRow
          variant="page"
          highlighted={field === "check-for-updates"}
          title={`Version ${updates.currentVersion}`}
          wrapDescription={multi}
          actions={
            hasDue &&
            !pending &&
            !anyRunning &&
            (updates.status !== "unavailable" || multi) ? (
              <IconButton
                icon="refresh"
                label="Check for updates"
                native
                round
                size="compact"
                onPress={checkAll}
              />
            ) : undefined
          }
          description={
            error ??
            (multi
              ? multiComputerUpdateDescription(summary)
              : updateStatusLine(updates))
          }
          control={rowControl()}
          footer={
            showFleetStrip ? (
              <OuterUpdatesFleetStrip
                computers={summary.items}
                onOpen={openModal}
              />
            ) : undefined
          }
        />
        {updates.status !== "unavailable" && editable("updateChannel") ? (
          <ManagedControl reason={record.managed?.updates}>
            <ChoiceInput
              presentation="settings-page"
              label="Update channel"
              description="Choose which releases this app receives."
              highlighted={field === "update-channel"}
              value={record.general.updateChannel}
              choices={updateChannels.map((value) => ({
                value,
                label: UPDATE_CHANNEL_LABEL[value],
              }))}
              disabled={busy || pending}
              onValueChange={(value) => {
                const choice = updateChannels.find((option) => option === value)
                if (choice) patch({ updateChannel: choice })
              }}
            />
          </ManagedControl>
        ) : null}
        {updates.status !== "unavailable" &&
        record.general.updateChannel === "local" &&
        record.releaseServer !== undefined ? (
          <ManagedControl reason={record.managed?.releaseServer}>
            <ReleaseServerRow
              address={record.releaseServer.address}
              busy={busy || pending}
              refused={refused}
              patch={patch}
            />
          </ManagedControl>
        ) : null}
      </SettingsGroup>
      {dialog}
    </>
  )
}

const ResetDataSettingsGroup = ({
  resetData,
  field,
}: {
  readonly resetData: NonNullable<AppSettingsRecord["resetData"]>
  readonly field: string | undefined
}) => {
  const reset = useAction(AppSettingsResetDataAction)
  const pending = reset.state.active.length > 0 || reset.state.queued.length > 0
  return (
    <SettingsGroup label="Data" variant="page">
      <SettingsRow
        variant="page"
        highlighted={field === "reset-data"}
        title="Reset data"
        description={
          reset.state.latest._tag === "expected-failure"
            ? "Outer could not start the reset. Please try again."
            : "Delete Outer's Spaces, Tasks, settings and sign-ins on this computer, and start again like a new install."
        }
        control={
          resetData.unavailable === undefined
            ? {
                kind: "custom",
                node: (
                  <Button
                    variant="native"
                    tone="critical"
                    size="settings"
                    disabled={pending}
                    loading={pending}
                    onPress={() => reset.execute({ version: 1 })}
                  >
                    Reset
                  </Button>
                ),
              }
            : {
                kind: "value",
                value: LAUNCH_AT_LOGIN_UNAVAILABLE_LABEL[resetData.unavailable],
              }
        }
      />
    </SettingsGroup>
  )
}

const GeneralSettingsPage = ({
  section,
  record,
  field,
}: {
  readonly section: AppSettingsPageSection
  readonly record: AppSettingsRecord
  readonly field: string | undefined
}) => {
  const update = useAction(AppSettingsGeneralUpdateAction)
  const signOut = useAction(AppSettingsSignOutAction)
  const signingOut =
    signOut.state.active.length > 0 || signOut.state.queued.length > 0
  const patch = (value: AppSettingsGeneralPatch) =>
    update.execute({ version: 1, patch: value })
  const general = record.general
  const control = (
    field: keyof AppSettingsRecord["general"],
    value: SettingsRowControl,
  ): SettingsRowControl =>
    record.editableFields === undefined || record.editableFields.includes(field)
      ? value
      : {
          kind: "value",
          value:
            field === "launchAtLogin"
              ? LAUNCH_AT_LOGIN_UNAVAILABLE_LABEL[
                  record.launchAtLoginUnavailable ?? "browser"
                ]
              : field === "menuBar"
                ? general.menuBar === undefined
                  ? "Desktop app only"
                  : "Not on this system"
                : "Not available yet",
        }
  const copy = APP_SETTINGS_SECTION_COPY[section]
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      {update.state.latest._tag === "expected-failure" ? (
        <p role="alert">The setting could not be saved. Please try again.</p>
      ) : null}
      {signOut.state.latest._tag === "expected-failure" ? (
        <p role="alert">Outer could not sign you out. Please try again.</p>
      ) : null}
      <SettingsAccountCard
        name={record.account.name}
        description={record.account.description}
        control={
          <Button
            variant="native"
            size="settings"
            disabled={signingOut}
            loading={signingOut}
            onPress={() => signOut.execute({ version: 1 })}
          >
            Sign out
          </Button>
        }
      />
      <SettingsGroup label="Startup" variant="page">
        <SettingsRow
          variant="page"
          highlighted={field === "launch-at-login"}
          title="Launch at login"
          description="Open Outer automatically when you sign in."
          control={control("launchAtLogin", {
            kind: "switch",
            checked: general.launchAtLogin,
            onChange: (checked) => patch({ launchAtLogin: checked }),
          })}
        />
        <SettingsRow
          variant="page"
          highlighted={field === "menu-bar"}
          title="Show in menu bar"
          description="Keep Outer in the menu bar after you close its windows. When off, closing the last window quits Outer."
          control={control("menuBar", {
            kind: "switch",
            checked: general.menuBar === true,
            onChange: (checked) => patch({ menuBar: checked }),
          })}
        />
      </SettingsGroup>
      <UpdatesSettingsGroup
        record={record}
        field={field}
        busy={update.state.active.length > 0 || update.state.queued.length > 0}
        refused={update.state.latest._tag === "expected-failure"}
        patch={patch}
      />
      {record.resetData === undefined ? null : (
        <ResetDataSettingsGroup resetData={record.resetData} field={field} />
      )}
    </SettingsPage>
  )
}

const GeneralSettingsSkeleton = ({
  section,
}: {
  readonly section: AppSettingsPageSection
}) => {
  const copy = APP_SETTINGS_SECTION_COPY[section]
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      <SettingsSkeleton label="Loading settings">
        <SettingsAccountCardSkeleton />
        <SettingsGroupSkeleton
          rows={[{ control: "switch" }, { control: "switch" }]}
        />
        <SettingsGroupSkeleton
          rows={[
            { control: "switch" },
            { control: "button" },
            { control: "select" },
          ]}
        />
        <SettingsGroupSkeleton rows={[{ control: "switch" }]} />
      </SettingsSkeleton>
    </SettingsPage>
  )
}

const PendingSettingsPage = ({
  section,
}: {
  readonly section: AppSettingsPageSection
}) => {
  const copy = APP_SETTINGS_SECTION_COPY[section]
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      <SettingsGroup label="Coming soon" variant="page">
        <SettingsRow
          variant="page"
          title="Nothing to configure yet"
          description="This section arrives with Gateway-backed settings."
          control={{ kind: "value", value: "Soon" }}
        />
      </SettingsGroup>
    </SettingsPage>
  )
}

export const OuterAppSettingsPresentation = ({
  state,
  section,
  field,
}: {
  readonly state: ResourceState<
    typeof OuterAppSettingsResource.value,
    typeof OuterAppSettingsResource.failure
  >
  readonly section: AppSettingsPageSection
  readonly field: string | undefined
}) => {
  switch (state.status) {
    case "ready":
    case "refreshing":
      if (section === "developer")
        return (
          <DeveloperSettingsPage
            settings={state.value.developer}
            field={field}
          />
        )
      return section === "general" || section === "settings" ? (
        <GeneralSettingsPage
          section={section}
          record={state.value}
          field={field}
        />
      ) : (
        <PendingSettingsPage section={section} />
      )
    case "disabled":
    case "failed":
      return (
        <OuterThemeRegion as="main" surface="canvas" aria-label="Settings">
          <p role="alert" aria-label="Settings unavailable">
            Settings unavailable
          </p>
        </OuterThemeRegion>
      )
    case "pending":
      if (section === "developer")
        return (
          <SettingsPage {...APP_SETTINGS_SECTION_COPY.developer}>
            <SettingsSkeleton label="Loading developer settings">
              <SettingsGroupSkeleton rows={[{ control: "switch" }]} />
            </SettingsSkeleton>
          </SettingsPage>
        )
      return <GeneralSettingsSkeleton section={section} />
    default:
      return state satisfies never
  }
}

const LocalAppSettings = ({
  input,
}: {
  readonly input: OuterAppSettingsSurfaceInput
}) => {
  const state = useResource(OuterAppSettingsResource, { version: 1 })
  return (
    <OuterAppSettingsPresentation
      state={state}
      section={input.section}
      field={input.field}
    />
  )
}

export const OuterAppSettings = ({
  input,
}: {
  readonly input: OuterAppSettingsSurfaceInput
}) => (
  <ManagedSettingsPages>
    {input.section === "voice" ||
    input.section === "agent-runtimes" ||
    input.section === "providers" ? (
      <AgentsPage agentId={input.agent} />
    ) : input.section === "admin-settings" ? (
      <AdministrationSettingsPage field={input.field} />
    ) : input.section === "accounts" ? (
      <AccountsSettingsPage />
    ) : input.section === "usage" ? (
      <UsageSettingsPage />
    ) : input.section === "vault" ? (
      <VaultSettingsPage />
    ) : input.section === "keyboard" ? (
      <KeyboardShortcutsSettingsPage field={input.field} />
    ) : input.section === "general" ||
      input.section === "settings" ||
      input.section === "developer" ? (
      <LocalAppSettings input={input} />
    ) : (
      <PendingSettingsPage section={input.section} />
    )}
  </ManagedSettingsPages>
)
