import { AdministrationSettingsPage } from "#admin-settings"
import { KeyboardShortcutsSettingsPage } from "#keyboard-shortcuts-settings"
import { AgentsPage } from "#agents-settings"
import { ManagedControl, ManagedSettingsPages } from "#managed-control"
import { AccountsSettingsPage } from "#accounts-settings"
import { UsageSettingsPage } from "#usage-settings"
import { VaultSettingsPage } from "#vault-settings"
import type { ResourceState } from "@outer/constellation"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { Effect } from "effect"
import { useRef, useState } from "react"
import {
  Button,
  ChoiceInput,
  IconButton,
  OuterThemeRegion,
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
  AppSettingsUpdatesRunAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import {
  ComputersPairingAction,
  OuterComputersResource,
} from "#internal/computers"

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

export const useAppUpdateInstall = ():
  | {
      readonly icon: "download"
      readonly description: string
      readonly busy: boolean
      readonly onPress: () => void
    }
  | undefined => {
  const settings = useResource(OuterAppSettingsResource, { version: 1 })
  const run = useAction(AppSettingsUpdatesRunAction)
  const updates =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value.updates
      : undefined
  if (
    updates === undefined ||
    (updates.status !== "downloaded" && updates.status !== "install-failed")
  )
    return undefined
  return {
    icon: "download",
    description:
      updates.availableVersion === undefined
        ? "Restart Outer to install the update"
        : `Restart Outer to install version ${updates.availableVersion}`,
    busy:
      updates.restarting === true ||
      run.state.active.length > 0 ||
      run.state.queued.length > 0,
    onPress: () => run.execute({ version: 1, step: "install" }),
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
  const run = useAction(AppSettingsUpdatesRunAction)
  const pairing = useAction(ComputersPairingAction)
  const computers = useResource(OuterComputersResource, { version: 1 })
  const [installAfter, setInstallAfter] = useState<unknown>()
  const installed = useRef<unknown>(undefined)
  const othersPending =
    pairing.state.active.length > 0 || pairing.state.queued.length > 0
  if (
    installAfter !== undefined &&
    pairing.state.latest !== installAfter &&
    !othersPending
  ) {
    const asked = pairing.state.latest
    setInstallAfter(undefined)
    Effect.runFork(
      Effect.yieldNow.pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (installed.current === asked) return
            installed.current = asked
            run.execute({ version: 1, step: "install" })
          }),
        ),
      ),
    )
  }
  const updates = record.updates
  if (updates === undefined) return null
  const othersDue =
    computers.status === "ready" || computers.status === "refreshing"
      ? computers.value.computers.filter(
          (computer) =>
            computer.removable &&
            (computer.update?.status === "available" ||
              computer.update?.status === "failed"),
        ).length
      : 0
  const thisReady =
    updates.status === "available" ||
    updates.status === "downloaded" ||
    updates.status === "download-failed" ||
    updates.status === "install-failed"
  const updateReady = thisReady || othersDue > 0
  const restartReady =
    othersDue === 0 &&
    (updates.status === "downloaded" || updates.status === "install-failed")
  const downloadPercent =
    updates.status === "downloading" &&
    updates.downloadPercent !== undefined &&
    updates.downloadPercent > 0 &&
    updates.downloadPercent < 100
      ? updates.downloadPercent
      : undefined
  const pending =
    run.state.active.length > 0 ||
    run.state.queued.length > 0 ||
    othersPending ||
    installAfter !== undefined ||
    updates.restarting === true ||
    updates.status === "checking" ||
    updates.status === "downloading"
  const startUpdate = () => {
    if (othersDue === 0) {
      run.execute({ version: 1, step: "install" })
      return
    }
    if (thisReady) setInstallAfter(pairing.state.latest)
    pairing.execute({
      version: 1,
      command: { _tag: "update-outer-all", includeThisComputer: false },
    })
  }
  const editable = (field: "installUpdatesAutomatically" | "updateChannel") =>
    record.editableFields === undefined || record.editableFields.includes(field)
  const updateChannels = record.updateChannels ?? UPDATE_CHANNELS
  return (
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
        actions={
          updateReady && !pending && updates.status !== "unavailable" ? (
            <IconButton
              icon="refresh"
              label="Check for updates"
              native
              round
              size="compact"
              onPress={() => run.execute({ version: 1, step: "check" })}
            />
          ) : undefined
        }
        description={
          run.state.latest._tag === "expected-failure"
            ? "The update could not be started. Please try again."
            : pairing.state.latest._tag === "expected-failure"
              ? pairing.state.latest.presentation.label
              : othersDue === 0
                ? updateStatusLine(updates)
                : `${updateStatusLine(updates)} ${othersDue} other ${othersDue === 1 ? "computer has" : "computers have"} a newer Outer.`
        }
        control={
          updates.status === "unavailable"
            ? { kind: "value", value: "" }
            : {
                kind: "custom",
                node:
                  downloadPercent === undefined ? (
                    <Button
                      variant="native"
                      size="settings"
                      disabled={pending}
                      loading={pending}
                      onPress={() =>
                        updateReady
                          ? startUpdate()
                          : run.execute({ version: 1, step: "check" })
                      }
                    >
                      {restartReady
                        ? "Restart"
                        : updateReady
                          ? "Update"
                          : "Check for updates"}
                    </Button>
                  ) : (
                    <ProgressBar
                      value={downloadPercent}
                      label="Downloading the update"
                    />
                  ),
              }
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
      return <GeneralSettingsSkeleton section={section} />
    default:
      return state satisfies never
  }
}

const GeneralAppSettings = ({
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
    ) : input.section === "general" || input.section === "settings" ? (
      <GeneralAppSettings input={input} />
    ) : (
      <PendingSettingsPage section={input.section} />
    )}
  </ManagedSettingsPages>
)
