import type { OnboardingContinuation } from "#onboarding-continuation"
import type { OnboardingAccountHistory } from "#onboarding-host"
import { useAction, useResource } from "@outer/constellation/react-dom"
import type { ProcessorSetupEntry } from "@outer/gate/contracts/processor-setup"
import {
  normalizeProviderAuthToken,
  ProviderAuthTokenSchema,
} from "@outer/gate/contracts/users-auth"
import {
  AppLoadingScreen,
  AvatarInput,
  Button,
  ColorSwatchPicker,
  InstructionText,
  OnboardingAccentTheme,
  ProfileName,
  PluginMark,
  ProviderConnectionModal,
  SetupCheckbox,
  SetupList,
  SetupListFooter,
  SetupRow,
  SetupRowAction,
  SetupScreen,
  SetupProfile,
  SetupSection,
  SetupSummaryRow,
  SetupOrderRow,
  type SetupStatusTone,
  Stack,
  Text,
  TextInput,
} from "@outer/ui-react"
import { Effect, Schema } from "effect"
import { type ReactNode, useCallback, useState } from "react"

import { OUTER_IDENTITY_PALETTE } from "#internal/identity-palette"
import {
  MAIN_DEFAULT_NAME,
  OuterSetupMainResource,
  OuterSetupProcessorsResource,
  OuterSetupStateResource,
  SetupProcessorsAction,
  SetupSignInAction,
  type SetupSignInWatchInput,
  SetupSignInWatchResource,
} from "#internal/setup"
import {
  type SetupAgentOrder,
  type SetupPlugins,
  type SetupMainCommand,
  type SetupMainSpace,
  type SetupProcessorsCommand,
  type SetupProcessorsSnapshot,
  type SetupSignIn,
  type SetupSignInCommand,
  type SetupSpaceIdentityPatch,
} from "#internal/setup-contract"
import { DeviceCodeSignIn } from "#provider-connections"
import { readSpaceAvatar } from "#space-message-actions"
import { useOuterClientPreparedAppearance } from "#internal/application-appearance"
import { OuterSpaceThreadResource } from "#internal/space-thread"
import { OnboardingTransition } from "@outer/ui-react"
import { useOuterClientRouteAddressUnserved } from "#internal/route-presentation"
import { useOuterClientRouteSpace } from "#internal/route-projection"
import { OuterOnboardingConversation } from "#onboarding-conversation"
import {
  OnboardingAccountArriving,
  OnboardingSetupError,
  OuterOnboardingSetup,
} from "#onboarding-setup"

type SpaceIdentityPatch = SetupSpaceIdentityPatch

export function monogramFor(
  name: string,
  others: ReadonlyArray<string>,
): string {
  const capitals = name.match(/[A-Z]/gu) ?? []
  if (capitals.length >= 2) return `${capitals[0]}${capitals[1]}`
  const first = name.trim().charAt(0).toUpperCase() || "A"
  const clash = others.some(
    (other) => other !== name && other.trim().charAt(0).toUpperCase() === first,
  )
  const earlier = others.findIndex((other) => other === name)
  const firstHolder = others.findIndex(
    (other) => other.trim().charAt(0).toUpperCase() === first,
  )
  return clash && earlier > firstHolder
    ? `${first}${name.trim().slice(-1).toLowerCase()}`
    : first
}

export type ProcessorStatusLine = {
  readonly tone: SetupStatusTone
  readonly text: string
}

function installationStatusLine(
  entry: ProcessorSetupEntry,
): ProcessorStatusLine {
  const runnable = entry.runnable
  if (runnable.state === "ready")
    return {
      tone: "neutral",
      text: runnable.via === "local" ? "Found on this Mac" : "Installed",
    }
  if (runnable.state === "needs_install")
    return { tone: "neutral", text: "Not installed on this Mac" }
  if (runnable.state === "acquiring")
    return { tone: "neutral", text: "Downloading" }
  if (runnable.state === "unavailable")
    return { tone: "critical", text: runnable.summary ?? "Unavailable" }
  return { tone: "neutral", text: "Ready to set up" }
}

type HarnessDownloadState = {
  readonly pluginId: string
  readonly name: string
  readonly percent: number
  readonly detail: string
  readonly failure: string | null
  readonly retry: SetupProcessorsCommand
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

export function harnessDownload(
  entry: ProcessorSetupEntry,
): HarnessDownloadState | undefined {
  const download = entry.runnable.download
  if (download === undefined) return undefined
  const failed = download.phase === "failed"
  if (!failed && entry.runnable.state !== "acquiring") return undefined
  const installing =
    download.phase === "verifying" ||
    download.phase === "extracting" ||
    download.phase === "publishing"
  return {
    pluginId: entry.pluginId,
    name: entry.displayName,
    percent: installing
      ? 100
      : download.expectedBytes === null
        ? 0
        : (download.receivedBytes / Math.max(download.expectedBytes, 1)) * 100,
    detail: installing
      ? "Installing"
      : download.phase === "resolving"
        ? "Starting the download"
        : download.expectedBytes === null
          ? `${megabytes(download.receivedBytes)} downloaded`
          : `${megabytes(download.receivedBytes)} of ${megabytes(download.expectedBytes)}`,
    failure: failed
      ? (entry.runnable.summary ?? "The download stopped before it finished.")
      : null,
    retry: {
      kind: "retry_download",
      pluginId: entry.pluginId,
      packId: download.packId,
      entrypoint: download.entrypoint,
    },
  }
}

export function processorStatusLine(
  entry: ProcessorSetupEntry,
): ProcessorStatusLine {
  if (!entry.installed)
    return {
      tone: "neutral",
      text:
        entry.runnable.state === "ready" && entry.runnable.via === "local"
          ? "Found on this Mac · Add to Outer"
          : entry.source === "marketplace"
            ? "In the Marketplace · Not added yet"
            : "Not added yet",
    }
  const runnable = entry.runnable
  if (runnable.state === "needs_install")
    return {
      tone: "attention",
      text: runnable.summary ?? "Not installed on this Mac",
    }
  if (runnable.state === "acquiring")
    return { tone: "neutral", text: "Downloading" }
  if (runnable.state === "unavailable")
    return { tone: "critical", text: runnable.summary ?? "Unavailable" }
  const where =
    runnable.via === "built_in" ? "Built in" : (runnable.version ?? null)
  const signIn = entry.signIn
  if (signIn.state === "signed_in") {
    const place = signIn.via === "ambient" ? " on this Mac" : ""
    const how = signIn.method
      ? `${runnable.version ? signIn.method : `Uses your ${signIn.method}`}${place}`
      : signIn.connectedProviderIds.length === 1
        ? "1 account connected"
        : `${signIn.connectedProviderIds.length} accounts connected`
    return {
      tone: "positive",
      text: ["Ready", runnable.via === "built_in" ? null : where, how]
        .filter((part) => part !== null)
        .join(" · "),
    }
  }
  if (signIn.state === "accounts_found" && signIn.accountImport)
    return {
      tone: "neutral",
      text: [where, `${signIn.accountImport.label} found on this Mac`]
        .filter((part) => part !== null)
        .join(" · "),
    }
  if (signIn.state === "signed_out")
    return {
      tone: "attention",
      text: [
        where,
        signIn.method
          ? `Needs your ${signIn.method}`
          : signIn.connections.length > 0
            ? "Not connected"
            : "No accounts connected",
      ]
        .filter((part) => part !== null)
        .join(" · "),
    }
  return {
    tone: "neutral",
    text: where ?? (runnable.via === "local" ? "Found on this Mac" : "Ready"),
  }
}

export function processorReady(entry: ProcessorSetupEntry) {
  return (
    entry.installed &&
    entry.enabled &&
    entry.runnable.state === "ready" &&
    entry.signIn.state === "signed_in"
  )
}

const orderedSetupIds = (
  saved: ReadonlyArray<string>,
  available: ReadonlyArray<string>,
) => [
  ...new Set([...saved.filter((id) => available.includes(id)), ...available]),
]

const moveSetupItem = <A,>(
  items: ReadonlyArray<A>,
  index: number,
  direction: "up" | "down",
): ReadonlyArray<A> => {
  const destination = index + (direction === "up" ? -1 : 1)
  if (destination < 0 || destination >= items.length) return items
  const next = [...items]
  const item = next.splice(index, 1)[0]
  if (item !== undefined) next.splice(destination, 0, item)
  return next
}

function OuterObservedMessageAccentTheme({
  main,
}: {
  readonly main: SetupMainSpace
}) {
  const spaceThread = useResource(OuterSpaceThreadResource, {
    version: 1,
    space: main.slug,
  })
  const { theme } = useOuterClientPreparedAppearance()
  const colorId =
    spaceThread.status === "ready" || spaceThread.status === "refreshing"
      ? (spaceThread.value.space.color ?? main.color)
      : main.color
  const color = OUTER_IDENTITY_PALETTE.find(
    (entry) => entry.id === colorId,
  )?.value
  return color === undefined ? null : (
    <OnboardingAccentTheme color={color} theme={theme}>
      {null}
    </OnboardingAccentTheme>
  )
}

function OuterMessageAccentTheme() {
  const main = useResource(OuterSetupMainResource, {
    version: 1,
    identityOnly: true,
  })
  return main.status === "ready" || main.status === "refreshing" ? (
    <OuterObservedMessageAccentTheme main={main.value} />
  ) : null
}

export function OuterSetupGate({
  children,
  onSettled,
  conversationPreview = false,
  onboardingAccountHistory,
  onboardingContinuation,
}: {
  readonly children: ReactNode
  readonly onSettled?: (() => void) | undefined
  readonly conversationPreview?: boolean
  readonly onboardingContinuation?: OnboardingContinuation
  readonly onboardingAccountHistory?: OnboardingAccountHistory
}) {
  const state = useResource(OuterSetupStateResource, { version: 1 })
  const routeSpace = useOuterClientRouteSpace()
  const addressUnserved = useOuterClientRouteAddressUnserved()
  const [landed, setLanded] = useState(false)
  const settledSignal = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node !== null) onSettled?.()
    },
    [onSettled],
  )
  if (state.status === "pending")
    return <AppLoadingScreen label="Loading" testId="outer-client-setup-gate" />
  if (state.status === "failed")
    return (
      <>
        {onboardingContinuation ? null : <span hidden ref={settledSignal} />}
        <OnboardingSetupError
          accountHistory={onboardingAccountHistory}
          continuation={onboardingContinuation}
        />
      </>
    )
  const setup =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const arriving = setup?.status === "arriving"
  const setupPending = arriving || setup?.status === "pending"
  const arrivedMain = setup?.status === "arrived" ? setup.main : undefined
  const opening =
    arrivedMain !== undefined && (routeSpace === undefined || addressUnserved)
  if (arrivedMain !== undefined && !opening && !landed) setLanded(true)
  return (
    <>
      {onboardingContinuation && setupPending ? null : (
        <span hidden ref={settledSignal} />
      )}
      {arriving ? (
        <OnboardingAccountArriving
          accountHistory={onboardingAccountHistory}
          continuation={onboardingContinuation}
        />
      ) : setupPending ? (
        conversationPreview && !onboardingContinuation ? (
          <OuterOnboardingConversation />
        ) : (
          <OuterOnboardingSetup
            accountHistory={onboardingAccountHistory}
            continuation={onboardingContinuation}
          />
        )
      ) : (
        <>
          <OuterMessageAccentTheme />
          <OnboardingTransition leaving={opening && !landed}>
            {children}
          </OnboardingTransition>
        </>
      )}
    </>
  )
}

const IDLE_SIGN_IN_WATCH: SetupSignInWatchInput = {
  providerId: null,
  loginId: null,
  expiresAt: null,
}

const SIGN_IN_WATCH_FAILED = "Sign-in could not continue."

type AgentRuntimeControls = {
  readonly snapshot: SetupProcessorsSnapshot | undefined
  readonly loadFailed: boolean
  readonly pending: boolean
  readonly error: string | undefined
  readonly connectOutcome: SetupConnectOutcome
  readonly installationOutcome: "idle" | "pending" | "installed" | "failed"
  readonly signIn: SetupSignInView
  readonly onCommand: (command: SetupProcessorsCommand) => void
  readonly onSignIn: (command: SetupSignInCommand) => void
}

export function useAgentRuntimeControls(): AgentRuntimeControls {
  const [attempt, setAttempt] = useState(0)
  const [connectAfter, setConnectAfter] = useState<number | null>()
  const [installAfter, setInstallAfter] = useState<number | null>()
  const processorsAction = useAction(SetupProcessorsAction)
  const signInAction = useAction(SetupSignInAction)
  const processorsResource = useResource(OuterSetupProcessorsResource, {
    version: 1,
    attempt,
  })
  const processorsLatest = processorsAction.state.latest
  const signInLatest = signInAction.state.latest
  const started =
    signInLatest._tag === "succeeded" ? signInLatest.value : undefined
  const watchInput: SetupSignInWatchInput =
    started?.step?.state === "authorize"
      ? {
          providerId: started.providerId,
          loginId: started.step.loginId,
          expiresAt: started.step.expiresAt ?? null,
        }
      : IDLE_SIGN_IN_WATCH
  const watch = useResource(SetupSignInWatchResource, watchInput)
  const watched =
    watchInput.loginId !== null &&
    (watch.status === "ready" || watch.status === "refreshing")
      ? (watch.value ?? undefined)
      : undefined
  const [seen, setSeen] = useState<{
    readonly processors?: SetupProcessorsSnapshot
    readonly signIn?: SetupSignIn
    readonly resource?: SetupProcessorsSnapshot
  }>({})
  const [savedProcessors, setSavedProcessors] =
    useState<SetupProcessorsSnapshot>()
  if (
    processorsLatest._tag === "succeeded" &&
    processorsLatest.value !== seen.processors
  ) {
    setSeen((previous) => ({ ...previous, processors: processorsLatest.value }))
    setSavedProcessors(processorsLatest.value)
  }
  if (watched?.processors && watched !== seen.signIn) {
    setSeen((previous) => ({ ...previous, signIn: watched }))
    setSavedProcessors(watched.processors)
  }
  const published =
    processorsResource.status === "ready" ||
    processorsResource.status === "refreshing"
      ? processorsResource.value
      : undefined
  if (published?.plugins && published !== seen.resource) {
    setSeen((previous) => ({ ...previous, resource: published }))
    setSavedProcessors(published)
  }
  const snapshot: SetupProcessorsSnapshot | undefined =
    savedProcessors ??
    (processorsResource.status === "ready" ||
    processorsResource.status === "refreshing"
      ? processorsResource.value
      : undefined)
  const processorsError =
    processorsLatest._tag === "expected-failure"
      ? processorsLatest.presentation.label
      : undefined
  const processorsLatestId =
    "executionId" in processorsLatest ? processorsLatest.executionId : null
  const pending =
    processorsAction.state.active.length > 0 ||
    processorsAction.state.queued.length > 0
  const signIn: SetupSignInView = {
    result: watched ?? started,
    pending:
      signInAction.state.active.length > 0 ||
      signInAction.state.queued.length > 0,
    error:
      signInLatest._tag === "expected-failure"
        ? signInLatest.presentation.label
        : watchInput.loginId !== null && watch.status === "failed"
          ? SIGN_IN_WATCH_FAILED
          : undefined,
  }
  const connectSettled =
    connectAfter !== undefined &&
    processorsLatestId !== connectAfter &&
    !pending
  const connectOutcome: SetupConnectOutcome =
    connectAfter === undefined
      ? "idle"
      : !connectSettled
        ? "pending"
        : processorsLatest._tag === "succeeded"
          ? "connected"
          : "failed"
  return {
    snapshot,
    loadFailed: processorsResource.status === "failed",
    pending,
    error: connectSettled ? undefined : processorsError,
    connectOutcome,
    installationOutcome:
      installAfter === undefined
        ? "idle"
        : processorsLatestId === installAfter || pending
          ? "pending"
          : processorsLatest._tag === "succeeded"
            ? "installed"
            : "failed",
    signIn,
    onCommand: (command) => {
      if (processorsResource.status === "failed")
        setAttempt((value) => value + 1)
      setConnectAfter(
        command.kind === "connect_token" || command.kind === "connect_api_key"
          ? processorsLatestId
          : undefined,
      )
      if (command.kind === "download_plugins")
        setInstallAfter(processorsLatestId)
      processorsAction.execute(command)
    },
    onSignIn: signInAction.execute,
  }
}

function readyStatus(snapshot: SetupProcessorsSnapshot | undefined) {
  const ready = (snapshot?.status.processors ?? []).filter(
    processorReady,
  ).length
  return ready === 1
    ? "1 agent ready"
    : ready > 1
      ? `${ready} agents ready`
      : undefined
}

export function SetupAgentsStep(
  props: Parameters<typeof useSetupAgentsScreen>[0],
) {
  return useSetupAgentsScreen(props)
}

function useSetupAgentsScreen({
  snapshot,
  loadFailed,
  pending,
  error,
  connectOutcome = "idle",
  signIn = IDLE_SIGN_IN,
  onCommand,
  onSignIn = () => {},
  onContinue,
  onBack,
}: {
  readonly onBack?: () => void
  readonly snapshot: SetupProcessorsSnapshot | undefined
  readonly loadFailed: boolean
  readonly pending: boolean
  readonly error?: string
  readonly connectOutcome?: SetupConnectOutcome
  readonly signIn?: SetupSignInView
  readonly onCommand: (command: SetupProcessorsCommand) => void
  readonly onSignIn?: (command: SetupSignInCommand) => void
  readonly onContinue: () => void
}) {
  const entries = snapshot?.status.processors ?? []
  return (
    <SetupScreen
      title={
        snapshot?.plugins
          ? "Connect your agents"
          : "Select the agents you would like installed"
      }
      subtitle={
        snapshot?.plugins
          ? "Connect your accounts now, or come back to them later. Your plugins will keep downloading."
          : entries.some(
                (entry) =>
                  entry.runnable.state === "ready" &&
                  entry.runnable.via === "local",
              )
            ? "Outer found these on this Mac. Select the agents you want to use and connect your accounts."
            : "Choose an agent to set up. Outer could not find any installed agents on this Mac."
      }
      secondaryAction={{ label: "Back", disabled: !onBack, onPress: onBack }}
      primaryAction={{
        label: "Continue",
        onPress: onContinue,
        disabled:
          pending ||
          (!snapshot?.plugins && !entries.some((entry) => entry.enabled)),
      }}
      status={readyStatus(snapshot)}
      error={error}
    >
      <AgentRuntimesList
        onboarding
        snapshot={snapshot}
        loadFailed={loadFailed}
        pending={pending}
        connectOutcome={connectOutcome}
        signIn={signIn}
        onCommand={onCommand}
        onSignIn={onSignIn}
        hint={
          snapshot?.plugins
            ? "You can change your plugins in the marketplace."
            : "You can install or remove agents with plugins"
        }
      />
    </SetupScreen>
  )
}

export function agentStatusLine(entry: ProcessorSetupEntry): string {
  if (!entry.installed)
    return entry.runnable.state === "ready" && entry.runnable.via === "local"
      ? "Found on this Mac"
      : "Not added yet"
  const runnable = entry.runnable
  if (runnable.state === "needs_install")
    return runnable.summary ?? "Not installed on this Mac"
  if (runnable.state === "acquiring") return "Downloading"
  if (runnable.state === "unavailable") return runnable.summary ?? "Unavailable"
  const where =
    runnable.via === "built_in" ? "Built in" : (runnable.version ?? null)
  const signIn = entry.signIn
  const parts =
    signIn.state === "signed_in"
      ? [
          "Ready",
          signIn.method
            ? `Uses your ${signIn.method}${signIn.via === "ambient" ? " on this Mac" : ""}`
            : signIn.connectedProviderIds.length === 1
              ? "1 account connected"
              : `${signIn.connectedProviderIds.length} accounts connected`,
        ]
      : signIn.state === "accounts_found" && signIn.accountImport
        ? [`${signIn.accountImport.label} found on this Mac`]
        : signIn.state === "signed_out"
          ? [
              signIn.method
                ? `Needs your ${signIn.method}`
                : signIn.connections.length > 0
                  ? "Not connected"
                  : "No accounts connected",
            ]
          : [runnable.via === "local" ? "Found on this Mac" : "Ready"]
  return [...parts, where].filter((part) => part !== null).join(" · ")
}

function AgentRuntimesList({
  snapshot,
  loadFailed,
  pending,
  connectOutcome,
  signIn,
  onCommand,
  onSignIn,
  hint,
  onboarding = false,
}: {
  readonly onboarding?: boolean
  readonly snapshot: SetupProcessorsSnapshot | undefined
  readonly loadFailed: boolean
  readonly pending: boolean
  readonly connectOutcome: SetupConnectOutcome
  readonly signIn: SetupSignInView
  readonly onCommand: (command: SetupProcessorsCommand) => void
  readonly onSignIn: (command: SetupSignInCommand) => void
  readonly hint?: string
}) {
  const [showMarketplace, setShowMarketplace] = useState(false)
  const [initiallyDetectedIds, setInitiallyDetectedIds] =
    useState<ReadonlyArray<string>>()
  const [connecting, setConnecting] = useState<{
    readonly pluginId: string
    readonly revision: number
    readonly signInBaseline: { readonly result: SetupSignIn | undefined }
  }>()
  const entries = snapshot?.status.processors ?? []
  const connectingEntry = entries.find(
    (entry) => entry.pluginId === connecting?.pluginId,
  )
  const hiddenListings = entries.filter(
    (entry) => entry.source === "marketplace" && !entry.installed,
  )
  const detected = entries.filter(
    (entry) =>
      (entry.runnable.state === "ready" && entry.runnable.via === "local") ||
      entry.enabled,
  )
  if (snapshot !== undefined && initiallyDetectedIds === undefined)
    setInitiallyDetectedIds(detected.map((entry) => entry.pluginId))
  const initialIds =
    initiallyDetectedIds ?? detected.map((entry) => entry.pluginId)
  const visible =
    onboarding && snapshot?.plugins
      ? entries.filter((entry) =>
          snapshot.plugins?.selected.includes(entry.pluginId),
        )
      : showMarketplace
        ? entries
        : onboarding
          ? initialIds.length > 0
            ? entries.filter((entry) => initialIds.includes(entry.pluginId))
            : entries
          : entries.filter(
              (entry) => entry.source !== "marketplace" || entry.installed,
            )
  const names = entries.map((entry) => entry.displayName)
  const imported = snapshot?.imported
  if (snapshot === undefined)
    return (
      <Text tone={loadFailed ? "critical" : "subtle"}>
        {loadFailed ? "Your agents could not be loaded." : "Looking for agents"}
      </Text>
    )
  return (
    <>
      <SetupList label="Agents">
        {visible.map((entry) => {
          const status =
            onboarding &&
            (!entry.installed || entry.signIn.state === "unchecked")
              ? installationStatusLine(entry)
              : processorStatusLine(entry)
          const accountImport = entry.signIn.accountImport
          return (
            <SetupRow
              key={entry.pluginId}
              leading={
                onboarding && snapshot.plugins ? undefined : (
                  <SetupCheckbox
                    expandHitArea
                    label={`Use ${entry.displayName}`}
                    checked={entry.installed && entry.enabled}
                    disabled={pending}
                    onChange={(checked) =>
                      onCommand(
                        entry.installed
                          ? {
                              kind: "set_plugin_enabled",
                              pluginId: entry.pluginId,
                              enabled: checked,
                            }
                          : {
                              kind: "install_plugin",
                              pluginId: entry.pluginId,
                            },
                      )
                    }
                  />
                )
              }
              mark={
                <PluginMark
                  size={32}
                  monogram={monogramFor(entry.displayName, names)}
                />
              }
              title={entry.displayName}
              status={status}
              trailing={
                entry.installed &&
                entry.signIn.state !== "signed_in" &&
                entry.signIn.connections.length > 0 ? (
                  <SetupRowAction
                    variant="outline"
                    disabled={pending}
                    onPress={() => {
                      const preferred = entry.signIn.connections[0]
                      if (preferred?.method === "device_code")
                        onSignIn({
                          kind: "start_sign_in",
                          providerId: preferred.providerId,
                        })
                      setConnecting((previous) => ({
                        pluginId: entry.pluginId,
                        revision: (previous?.revision ?? 0) + 1,
                        signInBaseline: { result: signIn.result },
                      }))
                    }}
                  >
                    {connectLabel(entry)}
                  </SetupRowAction>
                ) : accountImport ? (
                  <SetupRowAction
                    variant="outline"
                    disabled={pending || !entry.installed}
                    onPress={() =>
                      onCommand({
                        kind: "import_accounts",
                        source: accountImport.source,
                      })
                    }
                  >
                    Import accounts
                  </SetupRowAction>
                ) : !entry.installed && !onboarding ? (
                  <SetupRowAction
                    variant="outline"
                    disabled={pending}
                    onPress={() =>
                      onCommand({
                        kind: "install_plugin",
                        pluginId: entry.pluginId,
                      })
                    }
                  >
                    Add
                  </SetupRowAction>
                ) : undefined
              }
            />
          )
        })}
      </SetupList>
      <SetupListFooter
        action={
          onboarding && snapshot.plugins
            ? undefined
            : onboarding
              ? visible.length < entries.length
                ? {
                    label: "Show all",
                    onPress: () => setShowMarketplace(true),
                  }
                : undefined
              : hiddenListings.length > 0 && !showMarketplace
                ? {
                    label: "Get more agents from the Marketplace",
                    icon: "plus",
                    onPress: () => setShowMarketplace(true),
                  }
                : undefined
        }
        hint={hint}
      />
      {connectingEntry ? (
        <SetupConnectSheet
          key={`${connectingEntry.pluginId}:${connecting?.revision}`}
          entry={connectingEntry}
          pending={pending}
          outcome={connectOutcome}
          signIn={signIn}
          signInBaseline={connecting?.signInBaseline}
          onConnect={onCommand}
          onSignIn={onSignIn}
          onClose={() => setConnecting(undefined)}
        />
      ) : null}
      {imported ? (
        <Text size="caption" tone="subtle">
          {imported.importedProviderIds.length === 0
            ? "No new accounts were imported."
            : `Imported ${imported.importedProviderIds.length === 1 ? "1 account" : `${imported.importedProviderIds.length} accounts`}.`}
        </Text>
      ) : null}
    </>
  )
}

export type SetupConnectOutcome = "idle" | "pending" | "connected" | "failed"

export type SetupSignInView = {
  readonly result: SetupSignIn | undefined
  readonly pending: boolean
  readonly error: string | undefined
}

const IDLE_SIGN_IN: SetupSignInView = {
  result: undefined,
  pending: false,
  error: undefined,
}

function connectLabel(entry: ProcessorSetupEntry) {
  const preferred = entry.signIn.connections[0]
  return preferred?.method === "device_code"
    ? `Connect ${preferred.providerName}`
    : `Connect ${entry.displayName}`
}

type SetupConnection = ProcessorSetupEntry["signIn"]["connections"][number]

const CONNECT_TOKEN_FAILED =
  "That token was not accepted. Copy the whole token and try again."
const CONNECT_API_KEY_FAILED =
  "That API key was not accepted. Check the key and try again."

function article(word: string) {
  return /^[aeiou]/iu.test(word) ? "an" : "a"
}

function connectionFieldLabel(connection: SetupConnection) {
  return connection.method === "api_key"
    ? `${connection.providerName} API key`
    : connection.label
}

function connectionSwitchLabel(connection: SetupConnection) {
  if (connection.method === "device_code")
    return `Sign in with ${connection.providerName} instead`
  const name = connectionFieldLabel(connection)
  return `Use ${article(name)} ${name} instead`
}

export function SetupConnectSheet({
  entry,
  pending,
  outcome,
  signIn = IDLE_SIGN_IN,
  signInBaseline,
  onConnect,
  onSignIn = () => {},
  onClose,
}: {
  readonly entry: ProcessorSetupEntry
  readonly pending: boolean
  readonly outcome: SetupConnectOutcome
  readonly signIn?: SetupSignInView
  readonly signInBaseline?: { readonly result: SetupSignIn | undefined }
  readonly onConnect: (command: SetupProcessorsCommand) => void
  readonly onSignIn?: (command: SetupSignInCommand) => void
  readonly onClose: () => void
}) {
  const connections = entry.signIn.connections
  const [selected, setSelected] = useState(0)
  const [secret, setSecret] = useState("")
  const [submitted, setSubmitted] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [baseline, setBaseline] = useState(
    signInBaseline === undefined ? signIn.result : signInBaseline.result,
  )
  const connection = connections[selected] ?? connections[0]
  const connected =
    (submitted && outcome === "connected") || entry.signIn.state === "signed_in"
  const failed = invalid || (submitted && outcome === "failed")
  const busy = pending || (submitted && outcome === "pending")
  const signInStep =
    connection?.method === "device_code" &&
    signIn.result !== baseline &&
    signIn.result?.providerId === connection.providerId
      ? signIn.result.step
      : null
  const cancelSignIn = () => {
    if (connection && signInStep?.state === "authorize")
      onSignIn({
        kind: "cancel_sign_in",
        providerId: connection.providerId,
        loginId: signInStep.loginId,
      })
  }
  const choose = (index: number) => {
    cancelSignIn()
    setSelected(index)
    setSecret("")
    setSubmitted(false)
    setInvalid(false)
  }
  const close = () => {
    cancelSignIn()
    onClose()
  }
  const switches = (
    <Stack gap="tight">
      {connections.map((other, index) =>
        index === selected ? null : (
          <Button
            key={`${other.providerId}:${other.method}`}
            variant="ghost"
            disabled={busy}
            onPress={() => choose(index)}
          >
            {connectionSwitchLabel(other)}
          </Button>
        ),
      )}
    </Stack>
  )
  const submit = () => {
    if (!connection || busy || connection.method === "device_code") return
    const value =
      connection.method === "token"
        ? normalizeProviderAuthToken(secret)
        : secret.trim()
    if (!value) return
    setSecret("")
    if (
      connection.method === "token" &&
      !Schema.is(ProviderAuthTokenSchema)(value)
    ) {
      setSubmitted(false)
      setInvalid(true)
      return
    }
    setInvalid(false)
    setSubmitted(true)
    onConnect(
      connection.method === "token"
        ? {
            kind: "connect_token",
            providerId: connection.providerId,
            token: value,
          }
        : {
            kind: "connect_api_key",
            providerId: connection.providerId,
            apiKey: value,
          },
    )
  }
  return (
    <ProviderConnectionModal
      open
      title={`Connect ${entry.displayName}`}
      description={
        connection?.method === "device_code"
          ? `Sign in with ${connection.providerName}. Outer keeps the sign-in in your account and never shows it again.`
          : "Outer keeps it in your account and never shows it again."
      }
      pending={busy}
      onClose={close}
    >
      {connected ? (
        <Stack gap="relaxed">
          <div role="status">
            <Text tone="positive">{`${entry.displayName} is connected.`}</Text>
          </div>
          <Stack direction="row" justify="end">
            <Button size="settings" variant="solid" onPress={onClose}>
              Done
            </Button>
          </Stack>
        </Stack>
      ) : connection?.method === "device_code" ? (
        <Stack gap="relaxed">
          <DeviceCodeSignIn
            providerName={connection.providerName}
            instructions={connection.instructions}
            step={signInStep}
            pending={signIn.pending}
            error={signIn.error}
            onStart={() => {
              setBaseline(signIn.result)
              onSignIn({
                kind: "start_sign_in",
                providerId: connection.providerId,
              })
            }}
          />
          <Stack direction="row" justify="between" align="center">
            {switches}
            {signInStep?.state === "authorize" ? (
              <Button size="settings" onPress={close}>
                Cancel
              </Button>
            ) : null}
          </Stack>
        </Stack>
      ) : connection ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <Stack gap="relaxed">
            {connection.instructions ? (
              <InstructionText text={connection.instructions} />
            ) : connection.method === "api_key" ? (
              <Text>{`Paste ${article(connection.providerName)} ${connection.providerName} API key.`}</Text>
            ) : null}
            <TextInput
              label={connectionFieldLabel(connection)}
              secret
              value={secret}
              disabled={busy}
              onValueChange={(value) => {
                setSecret(value)
                setInvalid(false)
                setSubmitted(false)
              }}
            />
            {failed ? (
              <div role="alert">
                <Text tone="critical">
                  {connection.method === "token"
                    ? CONNECT_TOKEN_FAILED
                    : CONNECT_API_KEY_FAILED}
                </Text>
              </div>
            ) : null}
            <Stack direction="row" justify="between" align="center">
              {switches}
              <Button
                size="settings"
                type="submit"
                variant="solid"
                disabled={busy || !secret.trim()}
              >
                {busy ? "Connecting…" : "Connect"}
              </Button>
            </Stack>
          </Stack>
        </form>
      ) : null}
    </ProviderConnectionModal>
  )
}

export function SetupAgentOrderStep(
  props: Parameters<typeof useSetupAgentOrderScreen>[0],
) {
  return useSetupAgentOrderScreen(props)
}

function useSetupAgentOrderScreen({
  main,
  processors,
  pending,
  error,
  onBack,
  onContinue,
}: {
  readonly main: SetupMainSpace | undefined
  readonly processors: ReadonlyArray<ProcessorSetupEntry>
  readonly pending: boolean
  readonly error?: string
  readonly onBack: () => void
  readonly onContinue: (order: SetupAgentOrder) => void
}) {
  const [draft, setDraft] = useState<SetupAgentOrder>()
  const saved = draft ?? main?.agentOrder ?? []
  const processorIds = processors.flatMap((entry) => entry.processorId ?? [])
  const order = orderedSetupIds(
    saved.map((entry) => entry.processorId),
    processorIds,
  ).map((processorId) => {
    const processor = main?.execution?.processors.find(
      (entry) => entry.processorId === processorId,
    )
    return {
      processorId,
      providerIds: orderedSetupIds(
        saved.find((entry) => entry.processorId === processorId)?.providerIds ??
          [],
        processor?.providerSelection === "selectable"
          ? processor.providerIds
          : [],
      ),
    }
  })
  const agentLabel = (id: string) =>
    processors.find((entry) => entry.processorId === id)?.displayName ?? id
  const providerLabel = (id: string) =>
    main?.execution?.providers.find((entry) => entry.id === id)?.name ?? id
  const labels = processors.map((entry) => entry.displayName)
  return (
    <SetupScreen
      title="Order your bot’s agents"
      subtitle={`Put your preferred agents first for ${main?.name ?? "your bot"}. You can change this order in its Space settings.`}
      secondaryAction={{ label: "Back", onPress: onBack, disabled: pending }}
      primaryAction={{
        label: "Continue",
        onPress: () => onContinue(order),
        disabled: pending || main === undefined || order.length === 0,
      }}
      error={error}
    >
      <Stack gap="section">
        <SetupSection label="Agent preference">
          <SetupList label="Agent preference order">
            {order.map((entry, index) => (
              <SetupOrderRow
                key={entry.processorId}
                title={agentLabel(entry.processorId)}
                position={index}
                count={order.length}
                disabled={pending}
                mark={
                  <PluginMark
                    size={24}
                    monogram={monogramFor(
                      agentLabel(entry.processorId),
                      labels,
                    )}
                  />
                }
                onMove={(direction) =>
                  setDraft(moveSetupItem(order, index, direction))
                }
              />
            ))}
          </SetupList>
        </SetupSection>
        {order
          .filter((entry) => entry.providerIds.length > 0)
          .map((entry) => (
            <SetupSection
              key={entry.processorId}
              label={`${agentLabel(entry.processorId)} providers`}
            >
              <SetupList
                label={`${agentLabel(entry.processorId)} provider preference order`}
              >
                {entry.providerIds.map((providerId, index) => (
                  <SetupOrderRow
                    key={providerId}
                    title={providerLabel(providerId)}
                    position={index}
                    count={entry.providerIds.length}
                    disabled={pending}
                    onMove={(direction) =>
                      setDraft(
                        order.map((item) =>
                          item.processorId === entry.processorId
                            ? {
                                ...item,
                                providerIds: moveSetupItem(
                                  item.providerIds,
                                  index,
                                  direction,
                                ),
                              }
                            : item,
                        ),
                      )
                    }
                  />
                ))}
              </SetupList>
            </SetupSection>
          ))}
        <SetupListFooter hint="These preferences apply to this bot’s Space" />
      </Stack>
    </SetupScreen>
  )
}

const MAIN_STEP_TITLE = "Let’s set up your bot"
const MAIN_STEP_SUBTITLE = "Give your bot a name, avatar, and color."

export function SetupMainStep(props: Parameters<typeof useSetupMainScreen>[0]) {
  return useSetupMainScreen(props)
}

function useSetupMainScreen({
  main,
  loadFailed,
  pending,
  error,
  onBack,
  onSave,
  onSkipSave,
}: {
  readonly main: SetupMainSpace | undefined
  readonly loadFailed: boolean
  readonly pending: boolean
  readonly error?: string
  readonly onBack: () => void
  readonly onSave: (command: SetupMainCommand) => void
  readonly onSkipSave: () => void
}) {
  const [draft, setDraft] = useState<{
    readonly name: string
    readonly avatar: string | null
    readonly color: string | null
  }>()
  const [imageError, setImageError] = useState<string>()
  const [nameError, setNameError] = useState<string>()
  const [editingName, setEditingName] = useState(false)
  const [reading, setReading] = useState(false)
  if (main === undefined)
    return (
      <SetupScreen
        title={MAIN_STEP_TITLE}
        subtitle={MAIN_STEP_SUBTITLE}
        secondaryAction={{ label: "Back", onPress: onBack }}
        primaryAction={{
          label: "Continue",
          onPress: onSkipSave,
          disabled: !loadFailed,
        }}
      >
        <Text tone={loadFailed ? "critical" : "subtle"}>
          {loadFailed
            ? "The name and look could not be loaded. You can change them later."
            : "Loading"}
        </Text>
      </SetupScreen>
    )
  const value = draft ?? {
    name: main.name,
    avatar: main.avatar,
    color: OUTER_IDENTITY_PALETTE.some((entry) => entry.id === main.color)
      ? main.color
      : null,
  }
  const update = (patch: Partial<typeof value>) =>
    setDraft({ ...value, ...patch })
  const readAvatar = (file: File) => {
    setReading(true)
    setImageError(undefined)
    void Effect.runPromise(
      readSpaceAvatar(file).pipe(
        Effect.match({
          onSuccess: (image) => update({ avatar: image }),
          onFailure: setImageError,
        }),
        Effect.ensuring(Effect.sync(() => setReading(false))),
      ),
    )
  }
  const trimmedName = value.name.trim()
  const patch: {
    -readonly [Key in keyof SpaceIdentityPatch]: SpaceIdentityPatch[Key]
  } = {}
  if (trimmedName !== main.name && trimmedName.length > 0)
    patch.displayName = trimmedName
  if (value.avatar !== main.avatar) patch.spaceAvatar = value.avatar
  if (value.color !== main.color && value.color !== null)
    patch.spaceColor = value.color
  return (
    <SetupScreen
      title={MAIN_STEP_TITLE}
      subtitle={MAIN_STEP_SUBTITLE}
      secondaryAction={{ label: "Back", onPress: onBack, disabled: pending }}
      primaryAction={{
        label: "Continue",
        disabled:
          pending ||
          reading ||
          trimmedName.length === 0 ||
          nameError !== undefined,
        onPress: () => {
          if (Object.keys(patch).length === 0) {
            onSkipSave()
            return
          }
          onSave({ kind: "save_main", slug: main.slug, patch })
        },
      }}
      error={error ?? imageError ?? nameError}
    >
      <SetupProfile
        colors={
          <>
            <Text size="caption" tone="subtle">
              Your message color
            </Text>
            <ColorSwatchPicker
              label="Your message color"
              options={OUTER_IDENTITY_PALETTE}
              value={value.color ?? undefined}
              disabled={pending}
              onChange={(color) => update({ color })}
            />
          </>
        }
      >
        <AvatarInput
          presentation="profile"
          label="Avatar"
          name={trimmedName || MAIN_DEFAULT_NAME}
          src={value.avatar ?? undefined}
          disabled={reading || pending}
          onFileChange={readAvatar}
          onEditName={() => setEditingName(true)}
          onClear={
            value.avatar === null ? undefined : () => update({ avatar: null })
          }
        />
        <ProfileName
          name={value.name}
          editing={editingName}
          onEdit={() => {
            if (!pending) setEditingName(true)
          }}
          onCancel={() => {
            setEditingName(false)
            setNameError(undefined)
          }}
          onSave={(name) => {
            if (name.trim().length === 0) {
              setNameError("Enter a name.")
              return
            }
            update({ name: name.trim() })
            setNameError(undefined)
            setEditingName(false)
          }}
        />
      </SetupProfile>
    </SetupScreen>
  )
}

export function SetupDoneStep(props: Parameters<typeof useSetupDoneScreen>[0]) {
  return useSetupDoneScreen(props)
}

function useSetupDoneScreen({
  main,
  processors,
  defaultProcessorId,
  pending,
  error,
  vmSummary,
  plugins,
  onBack,
  onFinish,
}: {
  readonly main: SetupMainSpace | undefined
  readonly processors: ReadonlyArray<ProcessorSetupEntry>
  readonly defaultProcessorId: string | null
  readonly pending: boolean
  readonly error?: string
  readonly vmSummary?: ReactNode
  readonly plugins?: SetupPlugins
  readonly onBack: () => void
  readonly onFinish: () => void
}) {
  const runtimes = processors
    .map((entry) =>
      entry.processorId === defaultProcessorId
        ? `${entry.displayName} (default)`
        : entry.displayName,
    )
    .join(", ")
  const agentOrder = main?.agentOrder ?? []
  const agentLabel = (id: string) =>
    processors.find((entry) => entry.processorId === id)?.displayName ?? id
  const color = OUTER_IDENTITY_PALETTE.find((entry) => entry.id === main?.color)
  const name = main?.name ?? MAIN_DEFAULT_NAME
  return (
    <SetupScreen
      title={`${name} is ready`}
      subtitle="Here’s how you set things up. You can change any of this in Settings."
      secondaryAction={{ label: "Back", onPress: onBack, disabled: pending }}
      primaryAction={{
        label: `Open ${name}`,
        onPress: onFinish,
        disabled: pending,
      }}
      error={error}
    >
      <SetupSection label="Summary">
        <SetupList label="Summary">
          <SetupSummaryRow label="Agents" value={runtimes || "None yet"} />
          {agentOrder.length > 0 ? (
            <SetupSummaryRow
              label="Agent preference"
              value={agentOrder
                .map((entry) => agentLabel(entry.processorId))
                .join(" → ")}
            />
          ) : null}
          {agentOrder
            .filter((entry) => entry.providerIds.length > 0)
            .map((entry) => (
              <SetupSummaryRow
                key={entry.processorId}
                label={`${agentLabel(entry.processorId)} providers`}
                value={entry.providerIds
                  .map(
                    (id) =>
                      main?.execution?.providers.find(
                        (provider) => provider.id === id,
                      )?.name ?? id,
                  )
                  .join(" → ")}
              />
            ))}
          {main ? (
            <SetupSummaryRow
              label="Name and look"
              value={color ? `${main.name} · ${color.label}` : main.name}
            />
          ) : null}
          {main?.pluginIds !== undefined ? (
            <SetupSummaryRow
              label="Plugins available to your bot"
              value={
                main.pluginIds
                  .map(
                    (id) =>
                      plugins?.catalog.sections
                        .flatMap((section) => section.plugins)
                        .find((plugin) => plugin.id === id)?.name ?? id,
                  )
                  .join(", ") || "None"
              }
            />
          ) : null}
          {vmSummary}
        </SetupList>
      </SetupSection>
    </SetupScreen>
  )
}
